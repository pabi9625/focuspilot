import { z } from 'zod';
import type { Repo } from '../db/repo';
import type { MessageRow } from '../db/schema';
import {
  keyStore as defaultKeyStore,
  safeErrorMessage,
  stream,
  type KeyStore,
  type LanguageModel,
} from '../llm';
import { addLocalDays, DAY, localDateOf, zonedToUtc } from '../time';
import { learnedSummary } from '../learning/learn';
import { readLearning } from '../learning/run';
import { HISTORY_FETCH, selectHistory } from './history';
import { buildSystemPrompt } from './prompt';
import { buildTools, UNCOUNTED_TOOLS, type ChangeItem } from './tools';

/** Saved with assistant messages so the chat can re-render cards and quick replies. */
export const ToolTrace = z.array(
  z.object({
    name: z.string(),
    changes: z
      .array(z.object({ kind: z.enum(['block', 'free', 'busy']), start: z.string(), end: z.string(), title: z.string() }))
      .optional(),
    suggestions: z.array(z.string()).optional(),
    error: z.string().optional(),
  }),
);
export type ToolTrace = z.infer<typeof ToolTrace>;

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-start'; name: string }
  | { type: 'changes'; items: ChangeItem[] }
  | { type: 'suggestions'; options: string[] }
  | { type: 'error'; message: string }
  /** Tokens used by this turn (all steps), reported by the provider. */
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'done'; message: MessageRow | null };

export const NO_MODEL_MESSAGE = 'Add an AI provider and choose an agent model in Settings to start chatting.';

export type RunOptions = {
  repo: Repo;
  userText: string;
  /** Start of the current chat (ms, set by "New chat"); earlier messages aren't sent to the model. */
  chatSince?: number | null;
  now?: () => number;
  abortSignal?: AbortSignal;
  keyStore?: KeyStore;
  /** Test seam. */
  model?: LanguageModel;
};

/** One chat turn: save the user message, stream the agent, save the reply. */
export async function* runAgentTurn(opts: RunOptions): AsyncGenerator<AgentEvent> {
  const { repo } = opts;
  const now = opts.now ?? Date.now;
  const ks = opts.keyStore ?? defaultKeyStore;

  const role = opts.model ? null : await ks.resolveRole('agent');
  if (!role && !opts.model) {
    yield { type: 'error', message: NO_MODEL_MESSAGE };
    yield { type: 'done', message: null };
    return;
  }

  const t = now();
  const history = selectHistory(await repo.listRecentMessages(HISTORY_FETCH), { since: opts.chatSince ?? null, now: t });
  await repo.insertMessage({ role: 'user', content: opts.userText, tool_calls: null });

  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const dayStart = zonedToUtc(localDateOf(t, tz), 0, tz);
  const dayEnd = zonedToUtc(addLocalDays(localDateOf(t, tz), 1), 0, tz);
  const [rules, tasks, todayBlocks, memory, stats] = await Promise.all([
    repo.listRules(),
    repo.listTasks(['open']),
    repo.listBlocks({ from: new Date(dayStart).toISOString(), to: new Date(dayEnd).toISOString() }),
    repo.listMemory(),
    repo.listStats(),
  ]);
  const learned = learnedSummary(readLearning(profile.settings), stats);
  const system = buildSystemPrompt({ now: t, profile, rules, tasks, todayBlocks, memory, learned });

  let turnUsage: { promptTokens: number; completionTokens: number } | null = null;
  const config = role?.config ?? { id: 'test', type: 'custom' as const, displayName: 'Test', apiKey: 'test', createdAt: 0 };
  const s = stream({
    config,
    modelId: role?.modelId ?? 'test',
    system,
    messages: [...history, { role: 'user', content: opts.userText }],
    tools: buildTools({ repo, now }),
    maxToolCalls: 6,
    uncountedTools: UNCOUNTED_TOOLS,
    ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    onUsage: (u) => {
      turnUsage = { promptTokens: u.promptTokens, completionTokens: u.completionTokens };
      return repo.insertUsage({ provider: u.provider, model: u.model, prompt_tokens: u.promptTokens, completion_tokens: u.completionTokens });
    },
  });

  let text = '';
  const trace: ToolTrace = [];
  let failed: string | null = null;

  for await (const part of s.parts) {
    if (part.type === 'text') {
      text += part.text;
      yield { type: 'text', text: part.text };
    } else if (part.type === 'tool-call') {
      if (part.toolName === 'suggest_replies') {
        const parsed = z.object({ options: z.array(z.string()) }).safeParse(part.input);
        if (parsed.success) {
          trace.push({ name: part.toolName, suggestions: parsed.data.options });
          yield { type: 'suggestions', options: parsed.data.options };
        }
      } else {
        yield { type: 'tool-start', name: part.toolName };
      }
    } else if (part.type === 'tool-result') {
      if (part.toolName === 'suggest_replies') continue;
      const out = z
        .object({ changes: z.array(z.any()).optional(), error: z.string().optional() })
        .loose()
        .safeParse(part.output);
      const changes = out.success ? (out.data.changes as ChangeItem[] | undefined) : undefined;
      trace.push({
        name: part.toolName,
        ...(changes?.length ? { changes } : {}),
        ...(out.success && out.data.error ? { error: out.data.error } : {}),
      });
      if (changes?.length) yield { type: 'changes', items: changes };
    } else if (part.type === 'error') {
      failed = part.message;
      yield { type: 'error', message: part.message };
    }
  }

  if (!text.trim() && !failed) {
    text = trace.some((t) => t.changes?.length) ? 'Done — your plan is updated.' : 'Done.';
    yield { type: 'text', text };
  }

  // Set by onUsage, which the stream awaits before it ends (TS can't see the callback assignment).
  const usage = turnUsage as { promptTokens: number; completionTokens: number } | null;
  if (usage) yield { type: 'usage', ...usage };

  let saved: MessageRow | null = null;
  try {
    saved = await repo.insertMessage({
      role: 'assistant',
      content: failed && !text ? `Sorry — ${failed}` : text,
      tool_calls: trace.length ? trace : null,
      ...(usage ? { prompt_tokens: usage.promptTokens, completion_tokens: usage.completionTokens } : {}),
    });
  } catch (e) {
    yield { type: 'error', message: safeErrorMessage(e) };
  }
  yield { type: 'done', message: saved };
}

/** Delete chat messages older than 90 days (free-plan limit, §8). */
export async function trimOldMessages(repo: Repo, now: number): Promise<void> {
  await repo.deleteMessagesBefore(new Date(now - 90 * DAY).toISOString());
}

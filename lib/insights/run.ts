import { periodRange, type Range } from '../dashboard/metrics';
import type { Repo } from '../db/repo';
import type { InsightRow } from '../db/schema';
import { readLearning } from '../learning/run';
import { generate, type LanguageModel, type ModelMessage, type ProviderConfig } from '../llm';
import type { KV } from '../local/kv';
import { parseSettings } from '../planning/settings';
import { DAY, HOUR, localDateKey } from '../time';
import { cleanModelOutput, InsightContent } from './content';
import { factsText, insightWeek, weekFacts } from './facts';
import { INSIGHTS_SYSTEM_PROMPT } from './prompt';

/** Which model writes insights: the insights role, else the agent model (FR-AI3). Never a default ID. */
export type InsightsLlm = { config: ProviderConfig; modelId: string; model?: LanguageModel };

export class InsightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsightError';
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const dateKey = (r: Range) => ({ start: localDateKey(r.days[0]!), end: localDateKey(r.days[r.days.length - 1]!) });

export type GenerateResult = { status: 'created'; row: InsightRow; content: InsightContent } | { status: 'no_data' };

/**
 * Weekly insight for `week` (FR8.4): facts from check-ins (code) → 3–5 bullets + safe suggestions
 * (insights model, plain text JSON so models without tool calling work too) → validated → stored.
 */
export async function generateWeeklyInsight(repo: Repo, now: number, llm: InsightsLlm, week?: Range): Promise<GenerateResult> {
  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const range = week ?? insightWeek(now, tz);
  const from = iso(range.end - 35 * DAY);
  const r = { from, to: iso(range.end) };
  const [blocks, tasks, checkins, protectedRows] = await Promise.all([
    repo.listBlocks(r),
    repo.listTasks(),
    repo.listCheckinsSince(from),
    repo.listProtected(r),
  ]);
  const settings = parseSettings(profile.settings);
  const facts = weekFacts({ blocks, tasks, checkins, protectedRows, learning: readLearning(profile.settings), settings }, range, tz);
  if (facts.blocks.planned === 0) return { status: 'no_data' };

  const categories = [...new Set(tasks.map((t) => t.category.trim()).filter(Boolean))];
  const prompt = `${factsText(facts)}\n\nCategories you may use in suggestions (exact spelling): ${categories.join(', ') || 'none'}`;
  const messages: ModelMessage[] = [{ role: 'user', content: prompt }];
  const onUsage = (u: { provider: string; model: string; promptTokens: number; completionTokens: number }) =>
    repo.insertUsage({ provider: u.provider, model: u.model, prompt_tokens: u.promptTokens, completion_tokens: u.completionTokens });
  const call = (msgs: ModelMessage[]) =>
    generate({
      config: llm.config,
      modelId: llm.modelId,
      system: INSIGHTS_SYSTEM_PROMPT,
      messages: msgs,
      maxSteps: 1,
      onUsage,
      ...(llm.model ? { model: llm.model } : {}),
    });

  let reply = await call(messages);
  let cleaned = cleanModelOutput(reply.text, categories);
  if (!cleaned) {
    // One repair attempt (some models wrap JSON in prose or miss a field).
    reply = await call([
      ...messages,
      { role: 'assistant', content: reply.text },
      { role: 'user', content: 'That was not valid. Reply with ONLY the JSON object in the required format — no prose, no code fences.' },
    ]);
    cleaned = cleanModelOutput(reply.text, categories);
  }
  if (!cleaned) throw new InsightError('The insights model did not return usable insights. Try again, or pick another insights model in Settings.');

  const content: InsightContent = { version: 1, ...cleaned, appliedAt: null };
  const keys = dateKey(range);
  const row = await repo.upsertInsight({ period_start: keys.start, period_end: keys.end, content: JSON.stringify(content) });
  return { status: 'created', row, content };
}

/** Manual "Generate now" on the dashboard: this week so far (replaced by the Sunday-evening run). */
export function currentWeek(now: number, tz: string): Range {
  return periodRange('week', now, tz, 0);
}

// ---------------------------------------------------------------------------
// Background schedule: every Sunday evening, or at the next start if Chrome was closed.
// ---------------------------------------------------------------------------
export const INSIGHT_STATE_KEY = 'insight-state';
const RETRY_AFTER_MS = 3 * HOUR;

/** donePeriod: week already handled. failedPeriod/failedAt: last failure (retry after 3 h, same week only). */
type InsightState = { donePeriod: string | null; failedPeriod: string | null; failedAt: number | null };

async function loadState(kv: KV): Promise<InsightState> {
  const s = (await kv.get<Partial<InsightState>>(INSIGHT_STATE_KEY)) ?? {};
  return {
    donePeriod: typeof s.donePeriod === 'string' ? s.donePeriod : null,
    failedPeriod: typeof s.failedPeriod === 'string' ? s.failedPeriod : null,
    failedAt: typeof s.failedAt === 'number' ? s.failedAt : null,
  };
}

export type WeeklyOutcome = 'created' | 'exists' | 'no_data' | 'no_model' | 'throttled' | 'failed';

/**
 * Idempotent weekly job (called from the 1-minute tick). Generates the insight for the week that just
 * ended once per week; an insight made earlier in the week with "Generate now" is replaced on Sunday
 * evening. Failures retry at most every 3 hours (never spams the provider).
 */
export async function maybeWeeklyInsight(
  deps: { repo: Repo; kv: KV; now: number; timezone?: string; onCreated?: (content: InsightContent) => Promise<void> },
  resolveLlm: () => Promise<InsightsLlm | null>,
): Promise<WeeklyOutcome> {
  const { repo, kv, now } = deps;
  const state = await loadState(kv);
  const tz = deps.timezone ?? (await repo.getProfile()).timezone; // cached tz: no DB call per tick
  const week = insightWeek(now, tz);
  const period = dateKey(week).start;
  if (state.donePeriod === period) return 'exists';
  if (state.failedPeriod === period && state.failedAt !== null && now - state.failedAt < RETRY_AFTER_MS) return 'throttled';
  const done = () => kv.set(INSIGHT_STATE_KEY, { donePeriod: period, failedPeriod: null, failedAt: null });
  const failed = () => kv.set(INSIGHT_STATE_KEY, { ...state, failedPeriod: period, failedAt: now });

  const sundayEvening = week.end - 6 * HOUR;
  const latest = (await repo.listInsights(1))[0];
  if (latest && latest.period_start === period && Date.parse(latest.created_at) >= sundayEvening) {
    await done();
    return 'exists';
  }

  const llm = await resolveLlm();
  if (!llm) {
    await failed();
    return 'no_model';
  }
  try {
    const r = await generateWeeklyInsight(repo, now, llm, week);
    await done();
    if (r.status === 'no_data') return 'no_data';
    await deps.onCreated?.(r.content).catch(() => undefined);
    return 'created';
  } catch {
    await failed();
    return 'failed';
  }
}

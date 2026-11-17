import { createAnthropic } from '@ai-sdk/anthropic';
import { createAzure } from '@ai-sdk/azure';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  APICallError,
  generateText,
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type StopCondition,
  type ToolSet,
} from 'ai';
import { ANTHROPIC_BROWSER_HEADER, baseUrlFor, type FetchFn } from './providers';
import { safeErrorMessage } from './redact';
import type { ProviderConfig, TokenUsage, UsageSink } from './types';

/**
 * The ONLY place that talks to provider SDKs (CLAUDE.md). Everything returns a unified result
 * (text + tool calls + token usage) whatever the provider (FR-AI7).
 */

/** Re-exported so lib/agent defines tools without importing the SDK directly. */
export const defineTool = tool;
export type { ModelMessage, ToolSet };

export function createModel(config: ProviderConfig, modelId: string, fetchFn?: FetchFn): LanguageModel {
  const common = { apiKey: config.apiKey, ...(fetchFn ? { fetch: fetchFn } : {}) };
  switch (config.type) {
    case 'openai':
      return createOpenAI(common)(modelId);
    case 'anthropic':
      return createAnthropic({ ...common, headers: { ...ANTHROPIC_BROWSER_HEADER } })(modelId);
    case 'google':
      return createGoogle(common)(modelId);
    case 'azure':
      if (!config.azureResourceName) throw new Error('Azure resource name is missing.');
      return createAzure({
        ...common,
        resourceName: config.azureResourceName,
        ...(config.azureApiVersion ? { apiVersion: config.azureApiVersion } : {}),
      }).chat(modelId);
    case 'openrouter':
    case 'deepseek':
    case 'custom': {
      const baseURL = baseUrlFor(config);
      if (!baseURL) throw new Error('Base URL is missing.');
      return createOpenAICompatible({
        ...common,
        name: config.type,
        baseURL,
        includeUsage: true,
        ...(config.type === 'openrouter' ? { headers: { 'X-Title': 'FocusPilot' } } : {}),
      }).chatModel(modelId);
    }
  }
}

export type LlmToolCall = { toolCallId: string; toolName: string; input: unknown };

export type LlmResult = {
  text: string;
  toolCalls: LlmToolCall[];
  usage: TokenUsage;
};

export type LlmStreamPart =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-result'; toolCallId: string; toolName: string; output: unknown }
  | { type: 'error'; message: string };

export type CallOptions = {
  config: ProviderConfig;
  modelId: string;
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  toolChoice?: 'auto' | 'required' | 'none';
  /** Hard cap on total tool calls across all steps (REQUIREMENTS.md §7: max 6). */
  maxToolCalls?: number;
  /** Tools that don't count toward maxToolCalls (e.g. UI-only reply suggestions). */
  uncountedTools?: string[];
  maxSteps?: number;
  abortSignal?: AbortSignal;
  onUsage?: UsageSink;
  /** Test seam: a mock LanguageModel instead of a real provider. */
  model?: LanguageModel;
  fetchFn?: FetchFn;
};

type StepLike = { toolCalls: readonly { toolName: string }[] };

function toolCallCount(steps: readonly StepLike[], uncounted: string[] = []): number {
  return steps.reduce((n, s) => n + s.toolCalls.filter((c) => !uncounted.includes(c.toolName)).length, 0);
}

function settings(opts: CallOptions) {
  const maxToolCalls = opts.maxToolCalls ?? 6;
  const maxSteps = opts.maxSteps ?? maxToolCalls + 2;
  const toolLimitReached: StopCondition<ToolSet> = ({ steps }) =>
    toolCallCount(steps, opts.uncountedTools) > maxToolCalls;
  return {
    model: opts.model ?? createModel(opts.config, opts.modelId, opts.fetchFn),
    system: opts.system,
    messages: opts.messages,
    ...(opts.tools ? { tools: opts.tools } : {}),
    ...(opts.toolChoice ? { toolChoice: opts.toolChoice } : {}),
    stopWhen: [stepCountIs(maxSteps), toolLimitReached],
    // Once the tool budget is used, force a plain-text answer.
    prepareStep: ({ steps }: { steps: readonly StepLike[] }) =>
      toolCallCount(steps, opts.uncountedTools) >= maxToolCalls ? { toolChoice: 'none' as const } : undefined,
    maxRetries: 1,
    ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
  };
}

function normalizeUsage(u: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined): TokenUsage {
  return { promptTokens: u?.inputTokens ?? 0, completionTokens: u?.outputTokens ?? 0 };
}

async function report(opts: CallOptions, usage: TokenUsage) {
  try {
    await opts.onUsage?.({ provider: opts.config.type, model: opts.modelId, ...usage });
  } catch {
    // Usage tracking must never break a chat.
  }
}

/** Non-streaming call (check-in parsing, test-on-save, insights). */
export async function generate(opts: CallOptions): Promise<LlmResult> {
  try {
    const result = await generateText(settings(opts));
    const usage = normalizeUsage(result.totalUsage);
    await report(opts, usage);
    return {
      text: result.text,
      toolCalls: result.steps.flatMap((s) =>
        s.toolCalls.map((c) => ({ toolCallId: c.toolCallId, toolName: c.toolName, input: c.input })),
      ),
      usage,
    };
  } catch (err) {
    throw new LlmError(err, opts.config.apiKey);
  }
}

/** Streaming call for the side-panel chat (FR2.6). */
export function stream(opts: CallOptions): { parts: AsyncIterable<LlmStreamPart>; result: Promise<LlmResult> } {
  let resolve!: (r: LlmResult) => void;
  let reject!: (e: unknown) => void;
  const result = new Promise<LlmResult>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  result.catch(() => undefined); // avoid unhandled rejection if only parts are consumed

  async function* parts(): AsyncGenerator<LlmStreamPart> {
    let text = '';
    const toolCalls: LlmToolCall[] = [];
    let usage: TokenUsage = { promptTokens: 0, completionTokens: 0 };
    try {
      const s = streamText({ ...settings(opts), onError: () => undefined });
      for await (const part of s.fullStream) {
        switch (part.type) {
          case 'text-delta':
            text += part.text;
            yield { type: 'text', text: part.text };
            break;
          case 'tool-call':
            toolCalls.push({ toolCallId: part.toolCallId, toolName: part.toolName, input: part.input });
            yield { type: 'tool-call', toolCallId: part.toolCallId, toolName: part.toolName, input: part.input };
            break;
          case 'tool-result':
            yield { type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: part.output };
            break;
          case 'error':
            throw part.error;
          case 'finish':
            usage = normalizeUsage(part.totalUsage);
            break;
          default:
            break;
        }
      }
      await report(opts, usage);
      resolve({ text, toolCalls, usage });
    } catch (err) {
      const e = new LlmError(err, opts.config.apiKey);
      reject(e);
      yield { type: 'error', message: e.message };
    }
  }

  return { parts: parts(), result };
}

/** Provider error with a user-safe message (no key, no stack) and an HTTP status when known. */
export class LlmError extends Error {
  readonly status: number | null;
  /** The model ignored a required/none tool choice (AI SDK ToolChoiceViolationError). */
  readonly toolChoiceViolation: boolean;
  constructor(cause: unknown, apiKey: string) {
    super(safeErrorMessage(describe(cause), [apiKey]));
    this.name = 'LlmError';
    this.status = APICallError.isInstance(cause) ? (cause.statusCode ?? null) : null;
    this.toolChoiceViolation = cause instanceof Error && cause.name === 'AI_ToolChoiceViolationError';
  }
}

/** The provider's own error text from a JSON body like {"error":{"message":"Model Not Exist"}}. */
function providerDetail(body: string | undefined): string | null {
  if (!body) return null;
  try {
    const j = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === 'string' ? j.error : (j.error?.message ?? j.message);
    return typeof m === 'string' && m.trim() ? m.trim().slice(0, 200) : null;
  } catch {
    return body.trim().slice(0, 200) || null;
  }
}

function describe(err: unknown): string {
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (status === 401 || status === 403) return 'The API key was rejected.';
    if (status === 404) return 'Model not found. Check the model ID.';
    if (status === 429) return 'Rate limited or out of credit. Try again later.';
    const detail = providerDetail(err.responseBody);
    const msg = detail && !err.message.includes(detail) ? `${err.message} — ${detail}` : err.message;
    return `Provider error${status ? ` (${status})` : ''}: ${msg}`;
  }
  if (err instanceof TypeError) return "Couldn't reach the provider. Check your connection or base URL.";
  return err instanceof Error ? err.message : String(err);
}

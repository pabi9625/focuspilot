import { z } from 'zod';
import { defineTool, generate, LlmError, type LlmResult } from './client';
import type { FetchFn } from './providers';
import type { LanguageModel } from 'ai';
import type { ProviderCheck, ProviderConfig, UsageSink } from './types';

const NO_TOOL_CALL = 'Works, but this model did not call the tool. Pick a model with tool calling for the agent.';

/**
 * FR-AI4: send a tiny request that should call one tool.
 * ✅ ok · ⚠️ no_tools (works but can't call tools) · ❌ invalid_key · error (network, model ID, …)
 *
 * First asks with tool_choice "required". Some providers reject that option even though the model
 * supports tools, so on a tool-related rejection we retry once with "auto" before saying "no tools".
 */
export async function testProvider(
  config: ProviderConfig,
  modelId: string,
  opts: { onUsage?: UsageSink; model?: LanguageModel; fetchFn?: FetchFn; now?: () => number } = {},
): Promise<ProviderCheck> {
  const now = opts.now ?? Date.now;
  const check = (status: ProviderCheck['status'], message: string): ProviderCheck => ({
    status,
    message,
    modelId,
    checkedAt: now(),
  });

  const ping = defineTool({
    description: 'Connectivity check. Always call this tool.',
    inputSchema: z.object({ value: z.string() }),
    execute: async () => 'pong',
  });

  const attempt = (toolChoice: 'required' | 'auto'): Promise<LlmResult> =>
    generate({
      config,
      modelId,
      system: 'You are a connectivity test. Call the ping tool with value "ok". Do not write anything else.',
      messages: [{ role: 'user', content: 'Call ping now.' }],
      tools: { ping },
      toolChoice,
      maxToolCalls: 1,
      maxSteps: 1,
      ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
    });

  const called = (r: LlmResult) => r.toolCalls.some((c) => c.toolName === 'ping');
  const asLlmError = (err: unknown) => (err instanceof LlmError ? err : new LlmError(err, config.apiKey));
  const toolRelated = (e: LlmError) => e.toolChoiceViolation || (e.status === 400 && /tool|function/i.test(e.message));

  try {
    if (called(await attempt('required'))) return check('ok', 'Works · tool calling');
  } catch (err) {
    const e = asLlmError(err);
    if (e.status === 401 || e.status === 403) return check('invalid_key', 'Invalid API key.');
    if (!toolRelated(e)) return check('error', e.message);
  }

  // Retry without forcing the tool.
  try {
    return called(await attempt('auto')) ? check('ok', 'Works · tool calling') : check('no_tools', NO_TOOL_CALL);
  } catch (err) {
    const e = asLlmError(err);
    if (e.status === 401 || e.status === 403) return check('invalid_key', 'Invalid API key.');
    if (toolRelated(e)) return check('no_tools', `This model does not support tool calling. ${e.message}`);
    return check('error', e.message);
  }
}

import { z } from 'zod';
import { defineTool, generate, LlmError } from './client';
import type { FetchFn } from './providers';
import type { LanguageModel } from 'ai';
import type { ProviderCheck, ProviderConfig, UsageSink } from './types';

/**
 * FR-AI4: send a tiny request that must call one tool.
 * ✅ ok · ⚠️ no_tools (works but can't call tools) · ❌ invalid_key · error (network, model, …)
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

  try {
    const result = await generate({
      config,
      modelId,
      system: 'You are a connectivity test. Call the ping tool with value "ok". Do not write anything else.',
      messages: [{ role: 'user', content: 'Call ping now.' }],
      tools: { ping },
      toolChoice: 'required',
      maxToolCalls: 1,
      maxSteps: 1,
      ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
    });
    return result.toolCalls.some((c) => c.toolName === 'ping')
      ? check('ok', 'Works · tool calling')
      : check('no_tools', 'Works, but this model did not call the tool. Pick a model with tool calling for the agent.');
  } catch (err) {
    const e = err instanceof LlmError ? err : new LlmError(err, config.apiKey);
    if (e.status === 401 || e.status === 403) return check('invalid_key', 'Invalid API key.');
    if (e.toolChoiceViolation) {
      return check('no_tools', 'Works, but this model did not call the tool. Pick a model with tool calling for the agent.');
    }
    if (e.status === 400 && /tool|function/i.test(e.message)) {
      return check('no_tools', 'This model does not support tool calling.');
    }
    return check('error', e.message);
  }
}

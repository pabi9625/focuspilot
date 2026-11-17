import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  defineTool,
  generate,
  KeyStore,
  listModels,
  LLM_KEYS,
  maskKey,
  originPatternFor,
  ProviderHttpError,
  redact,
  stream,
  testProvider,
  type ProviderConfig,
  type StorageArea,
  type UsageRecord,
} from './index';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const KEY = 'sk-test-SECRET-1234567890abcd';

function cfg(over: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: 'p1', type: 'openrouter', displayName: 'OpenRouter', apiKey: KEY, createdAt: 1, ...over };
}

function memoryArea(): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(items) {
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
  };
}

type Captured = { url: string; headers: Record<string, string> };
function jsonFetch(body: unknown, status = 200) {
  const calls: Captured[] = [];
  const fn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const usage = (input = 10, output = 5) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

const textResult = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: usage(),
  warnings: [],
});

let callId = 0;
const toolCallResult = (toolName: string, input: unknown) => ({
  content: [{ type: 'tool-call' as const, toolCallId: `c${++callId}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
  usage: usage(),
  warnings: [],
});

const apiError = (statusCode: number, message: string) =>
  new APICallError({ message, url: 'https://x', requestBodyValues: {}, statusCode, isRetryable: false });

// ---------------------------------------------------------------------------
describe('maskKey / redact', () => {
  it('masks keys keeping a short prefix and the last 4 characters', () => {
    expect(maskKey('sk-or-v1-abcdefgh12348F2a')).toBe('sk-or-••••••••8F2a');
    expect(maskKey('sk-abcdefghijk41c9')).toBe('sk-••••••••41c9');
    expect(maskKey('AIzaSyB0123456789')).toBe('••••••••6789');
    expect(maskKey('short')).toBe('••••••••');
  });

  it('removes keys and token-looking strings from text', () => {
    const msg = `failed with ${KEY} and Bearer abc.def.ghijkl and https://x?key=AIzaSyAAAAAAAAAAAAAAAAAAAAAA&y=1`;
    const out = redact(msg, [KEY]);
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('abc.def');
    expect(out).toContain('key=[redacted]');
    expect(redact('see sk-proj-abcdefghijklmnop')).toBe('see [redacted]');
  });

  it('builds origin patterns for custom base URLs', () => {
    expect(originPatternFor('http://localhost:11434/v1')).toBe('http://localhost/*');
    expect(originPatternFor('https://api.groq.com/openai/v1')).toBe('https://api.groq.com/*');
  });
});

describe('KeyStore (chrome.storage.local only)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('saves, updates, lists and removes providers; removing clears roles and checks', async () => {
    const area = memoryArea();
    const ks = new KeyStore(() => area);
    await ks.saveProvider(cfg());
    await ks.saveProvider(cfg({ id: 'p2', type: 'deepseek', displayName: 'DeepSeek' }));
    await ks.saveProvider(cfg({ displayName: 'OR renamed' }));
    expect((await ks.listProviders()).map((p) => p.displayName)).toEqual(['OR renamed', 'DeepSeek']);

    await ks.setRoles({ agent: { providerId: 'p1', modelId: 'm-a' }, insights: { providerId: 'p2', modelId: 'm-b' } });
    await ks.setCheck('p1', { status: 'ok', modelId: 'm-a', message: 'Works', checkedAt: 1 });
    expect(await ks.resolveRole('agent')).toMatchObject({ modelId: 'm-a', config: { id: 'p1' } });

    await ks.removeProvider('p1');
    expect((await ks.listProviders()).map((p) => p.id)).toEqual(['p2']);
    expect((await ks.getRoles()).agent).toBeNull();
    expect((await ks.getRoles()).insights).toEqual({ providerId: 'p2', modelId: 'm-b' });
    expect(await ks.getChecks()).toEqual({});
    expect(await ks.resolveRole('agent')).toBeNull();

    await ks.clearAll();
    expect(area.data).toEqual({});
  });

  it('rejects invalid configs and ignores corrupted storage', async () => {
    const area = memoryArea();
    const ks = new KeyStore(() => area);
    await expect(ks.saveProvider(cfg({ apiKey: '' }))).rejects.toThrow();
    area.data[LLM_KEYS.providers] = [{ nope: true }];
    area.data[LLM_KEYS.roles] = 'garbage';
    expect(await ks.listProviders()).toEqual([]);
    expect(await ks.getRoles()).toEqual({ agent: null, insights: null });
  });

  it('defaults to chrome.storage.local and never touches chrome.storage.sync', async () => {
    const local = memoryArea();
    const sync = new Proxy({}, { get: () => { throw new Error('storage.sync must never be used'); } });
    vi.stubGlobal('chrome', { storage: { local, sync } });
    const ks = new KeyStore();
    await ks.saveProvider(cfg());
    expect((local.data[LLM_KEYS.providers] as ProviderConfig[])[0]!.apiKey).toBe(KEY);
  });
});

describe('listModels (mocked HTTP)', () => {
  it('OpenRouter: parses names and tool support', async () => {
    const { fn, calls } = jsonFetch({
      data: [
        { id: 'b/model', name: 'B Model', supported_parameters: ['tools', 'temperature'] },
        { id: 'a/model', name: 'A Model', supported_parameters: ['temperature'] },
        { id: 'c/model' },
      ],
    });
    const models = await listModels(cfg(), fn);
    expect(models).toEqual([
      { id: 'a/model', label: 'A Model', supportsTools: false },
      { id: 'b/model', label: 'B Model', supportsTools: true },
      { id: 'c/model', label: 'c/model', supportsTools: null },
    ]);
    expect(calls[0]!.url).toBe('https://openrouter.ai/api/v1/models');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('OpenAI: filters non-chat models', async () => {
    const { fn, calls } = jsonFetch({ data: [{ id: 'chat-x' }, { id: 'text-embedding-y' }, { id: 'whisper-z' }] });
    const models = await listModels(cfg({ type: 'openai' }), fn);
    expect(models.map((m) => m.id)).toEqual(['chat-x']);
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/models');
  });

  it('Anthropic: sends key, version and the direct-browser-access header', async () => {
    const { fn, calls } = jsonFetch({ data: [{ id: 'claude-x', display_name: 'Claude X' }] });
    const models = await listModels(cfg({ type: 'anthropic' }), fn);
    expect(models).toEqual([{ id: 'claude-x', label: 'Claude X', supportsTools: null }]);
    expect(calls[0]!.headers['x-api-key']).toBe(KEY);
    expect(calls[0]!.headers['anthropic-version']).toBeTruthy();
    expect(calls[0]!.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  });

  it('Google: strips "models/" and keeps generateContent models', async () => {
    const { fn, calls } = jsonFetch({
      models: [
        { name: 'models/gem-a', displayName: 'Gem A', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embed-b', supportedGenerationMethods: ['embedContent'] },
      ],
    });
    expect(await listModels(cfg({ type: 'google' }), fn)).toEqual([{ id: 'gem-a', label: 'Gem A', supportsTools: null }]);
    expect(calls[0]!.headers['x-goog-api-key']).toBe(KEY);
  });

  it('DeepSeek and custom base URLs', async () => {
    const ds = jsonFetch({ data: [{ id: 'ds-chat' }] });
    await listModels(cfg({ type: 'deepseek' }), ds.fn);
    expect(ds.calls[0]!.url).toBe('https://api.deepseek.com/models');

    const custom = jsonFetch({ data: [{ id: 'llama' }] });
    await listModels(cfg({ type: 'custom', baseUrl: 'http://localhost:11434/v1/' }), custom.fn);
    expect(custom.calls[0]!.url).toBe('http://localhost:11434/v1/models');

    await expect(listModels(cfg({ type: 'custom' }), custom.fn)).rejects.toThrow(/Base URL/);
  });

  it('Azure has no model list (deployment typed by the user)', async () => {
    const { fn } = jsonFetch({});
    expect(await listModels(cfg({ type: 'azure', azureResourceName: 'res' }), fn)).toEqual([]);
  });

  it('throws ProviderHttpError on HTTP errors', async () => {
    const { fn } = jsonFetch({ error: 'nope' }, 401);
    await expect(listModels(cfg(), fn)).rejects.toBeInstanceOf(ProviderHttpError);
  });
});

describe('provider adapters send the right request', () => {
  async function capture(config: ProviderConfig) {
    const calls: Captured[] = [];
    const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response('{"error":{"message":"stop"}}', { status: 500 });
    }) as typeof fetch;
    await generate({ config, modelId: 'user-chosen-model', system: 's', messages: [{ role: 'user', content: 'hi' }], fetchFn }).catch(
      () => undefined,
    );
    return calls[0]!;
  }

  it('OpenRouter → OpenAI-compatible chat completions', async () => {
    const c = await capture(cfg());
    expect(c.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(c.headers.authorization).toBe(`Bearer ${KEY}`);
  });
  it('DeepSeek → api.deepseek.com', async () => {
    expect((await capture(cfg({ type: 'deepseek' }))).url).toBe('https://api.deepseek.com/chat/completions');
  });
  it('Custom → user base URL', async () => {
    expect((await capture(cfg({ type: 'custom', baseUrl: 'http://localhost:11434/v1' }))).url).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
  });
  it('Anthropic → browser access header', async () => {
    const c = await capture(cfg({ type: 'anthropic' }));
    expect(c.url).toContain('api.anthropic.com');
    expect(c.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(c.headers['x-api-key']).toBe(KEY);
  });
  it('Google → generativelanguage with key header', async () => {
    const c = await capture(cfg({ type: 'google' }));
    expect(c.url).toContain('generativelanguage.googleapis.com');
    expect(c.url).toContain('user-chosen-model');
  });
  it('Azure → resource name + deployment', async () => {
    const c = await capture(cfg({ type: 'azure', azureResourceName: 'myres' }));
    expect(c.url).toContain('myres.openai.azure.com');
    expect(c.headers['api-key']).toBe(KEY);
  });
  it('Azure without a resource name fails clearly', async () => {
    await expect(
      generate({ config: cfg({ type: 'azure' }), modelId: 'd', system: 's', messages: [{ role: 'user', content: 'x' }] }),
    ).rejects.toThrow(/resource name/);
  });
});

describe('generate / stream (mock model)', () => {
  const echo = defineTool({ description: 'echo', inputSchema: z.object({ n: z.number() }), execute: async ({ n }) => n });

  it('returns text, tool calls and usage, and reports usage without prompts or keys', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [toolCallResult('echo', { n: 1 }), textResult('done')] });
    const records: UsageRecord[] = [];
    const r = await generate({
      config: cfg(),
      modelId: 'm',
      system: 's',
      messages: [{ role: 'user', content: 'go' }],
      tools: { echo },
      model,
      onUsage: (u) => void records.push(u),
    });
    expect(r.text).toBe('done');
    expect(r.toolCalls).toEqual([expect.objectContaining({ toolName: 'echo', input: { n: 1 } })]);
    expect(r.usage).toEqual({ promptTokens: 20, completionTokens: 10 });
    expect(records).toEqual([{ provider: 'openrouter', model: 'm', promptTokens: 20, completionTokens: 10 }]);
    expect(JSON.stringify(records)).not.toContain(KEY);
  });

  it('caps tool calls per message and then forces a text answer', async () => {
    const results = [...Array.from({ length: 10 }, (_, i) => toolCallResult('echo', { n: i })), textResult('ok')];
    let i = 0;
    // Like a real provider: a model honours toolChoice "none" by answering in text.
    const model = new MockLanguageModelV4({
      doGenerate: async (call) =>
        call.toolChoice?.type === 'none' ? textResult('ok') : results[Math.min(i++, results.length - 1)]!,
    });
    const r = await generate({
      config: cfg(),
      modelId: 'm',
      system: 's',
      messages: [{ role: 'user', content: 'go' }],
      tools: { echo },
      maxToolCalls: 6,
      model,
    });
    expect(r.toolCalls).toHaveLength(6);
    expect(r.text).toBe('ok');
    const last = model.doGenerateCalls.at(-1)!;
    expect(last.toolChoice).toEqual({ type: 'none' });
  });

  it('usage tracking errors never break a call', async () => {
    const model = new MockLanguageModelV4({ doGenerate: textResult('hi') });
    const r = await generate({
      config: cfg(),
      modelId: 'm',
      system: 's',
      messages: [{ role: 'user', content: 'x' }],
      model,
      onUsage: () => {
        throw new Error('db down');
      },
    });
    expect(r.text).toBe('hi');
  });

  it('streams text deltas and resolves the final result', async () => {
    const { convertArrayToReadableStream } = await import('ai/test');
    const model = new MockLanguageModelV4({
      doStream: {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Hel' },
          { type: 'text-delta', id: 't', delta: 'lo' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: usage(3, 2) },
        ]),
      },
    });
    const s = stream({ config: cfg(), modelId: 'm', system: 's', messages: [{ role: 'user', content: 'x' }], model });
    const texts: string[] = [];
    for await (const p of s.parts) if (p.type === 'text') texts.push(p.text);
    expect(texts.join('')).toBe('Hello');
    expect(await s.result).toEqual({ text: 'Hello', toolCalls: [], usage: { promptTokens: 3, completionTokens: 2 } });
  });

  it('stream errors become a safe error part (no key)', async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error(`boom with ${KEY}`);
      },
    });
    const s = stream({ config: cfg(), modelId: 'm', system: 's', messages: [{ role: 'user', content: 'x' }], model });
    const parts = [];
    for await (const p of s.parts) parts.push(p);
    const err = parts.find((p) => p.type === 'error');
    expect(err).toBeDefined();
    expect(JSON.stringify(err)).not.toContain('SECRET');
    await expect(s.result).rejects.toThrow();
  });
});

describe('testProvider (test on save)', () => {
  it('✅ ok when the model calls the tool', async () => {
    const model = new MockLanguageModelV4({ doGenerate: toolCallResult('ping', { value: 'ok' }) });
    const r = await testProvider(cfg(), 'm', { model, now: () => 42 });
    expect(r).toEqual({ status: 'ok', modelId: 'm', message: 'Works · tool calling', checkedAt: 42 });
  });

  it('⚠️ no_tools when the model only answers in text', async () => {
    const model = new MockLanguageModelV4({ doGenerate: textResult('pong') });
    expect((await testProvider(cfg(), 'm', { model })).status).toBe('no_tools');
  });

  it('⚠️ no_tools when the provider rejects tools', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw apiError(400, 'This model does not support tools');
      },
    });
    expect((await testProvider(cfg(), 'm', { model })).status).toBe('no_tools');
  });

  it('✅ ok when the provider rejects tool_choice "required" but the model calls the tool with "auto"', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async (call) => {
        if (call.toolChoice?.type === 'required') throw apiError(400, 'tool_choice "required" is not supported');
        return toolCallResult('ping', { value: 'ok' });
      },
    });
    const r = await testProvider(cfg({ type: 'deepseek' }), 'm', { model });
    expect(r.status).toBe('ok');
    expect(model.doGenerateCalls.map((c) => c.toolChoice?.type)).toEqual(['required', 'auto']);
  });

  it("shows the provider's own error text (e.g. an unknown model ID)", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          message: 'Bad Request',
          url: 'https://x',
          requestBodyValues: {},
          statusCode: 400,
          responseBody: JSON.stringify({ error: { message: 'Model Not Exist' } }),
          isRetryable: false,
        });
      },
    });
    const r = await testProvider(cfg({ type: 'deepseek' }), 'wrong-id', { model });
    expect(r.status).toBe('error');
    expect(r.message).toContain('Model Not Exist');
  });

  it('❌ invalid_key on 401/403', async () => {
    for (const code of [401, 403]) {
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          throw apiError(code, 'unauthorized');
        },
      });
      expect((await testProvider(cfg(), 'm', { model })).status).toBe('invalid_key');
    }
  });

  it('other errors are reported without the key', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw apiError(404, `no model, key ${KEY}`);
      },
    });
    const r = await testProvider(cfg(), 'm', { model });
    expect(r.status).toBe('error');
    expect(r.message).toMatch(/Model not found/);
    expect(r.message).not.toContain('SECRET');

    const net = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect((await testProvider(cfg(), 'm', { model: net })).message).toMatch(/Couldn't reach/);
  });
});

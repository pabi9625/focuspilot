import { z } from 'zod';
import type { ModelInfo, ProviderConfig, ProviderType } from './types';

export type FetchFn = typeof fetch;

export const ANTHROPIC_VERSION = '2023-06-01';
/** Required by Anthropic for direct browser (extension) calls. */
export const ANTHROPIC_BROWSER_HEADER = { 'anthropic-dangerous-direct-browser-access': 'true' } as const;

export interface ProviderInfo {
  type: ProviderType;
  label: string;
  initials: string;
  /** Where the user creates a key (FR-AI9). */
  keyPageUrl: string | null;
  /** Short "How to get an API key" steps (FR-AI9). */
  keyGuide: string[];
  keyPlaceholder: string;
  needsBaseUrl: boolean;
  needsAzureResource: boolean;
  /** Whether listModels() can work; otherwise the user types the model ID / deployment. */
  canListModels: boolean;
  recommended?: boolean;
}

export const PROVIDERS: Record<ProviderType, ProviderInfo> = {
  openrouter: {
    type: 'openrouter',
    label: 'OpenRouter',
    initials: 'OR',
    keyPageUrl: 'https://openrouter.ai/settings/keys',
    keyGuide: [
      'Sign in at openrouter.ai.',
      'Open Settings → Keys and click "Create key".',
      'Add a few dollars of credit (or use free models), then paste the key here.',
    ],
    keyPlaceholder: 'sk-or-…',
    needsBaseUrl: false,
    needsAzureResource: false,
    canListModels: true,
    recommended: true,
  },
  openai: {
    type: 'openai',
    label: 'OpenAI',
    initials: 'OA',
    keyPageUrl: 'https://platform.openai.com/api-keys',
    keyGuide: [
      'Sign in at platform.openai.com.',
      'Open API keys and click "Create new secret key".',
      'Make sure billing is set up, then paste the key here.',
    ],
    keyPlaceholder: 'sk-…',
    needsBaseUrl: false,
    needsAzureResource: false,
    canListModels: true,
  },
  anthropic: {
    type: 'anthropic',
    label: 'Anthropic (Claude)',
    initials: 'AN',
    keyPageUrl: 'https://console.anthropic.com/settings/keys',
    keyGuide: [
      'Sign in at console.anthropic.com.',
      'Open Settings → API keys and click "Create key".',
      'Add credit under Billing, then paste the key here.',
    ],
    keyPlaceholder: 'sk-ant-…',
    needsBaseUrl: false,
    needsAzureResource: false,
    canListModels: true,
  },
  deepseek: {
    type: 'deepseek',
    label: 'DeepSeek',
    initials: 'DS',
    keyPageUrl: 'https://platform.deepseek.com/api_keys',
    keyGuide: [
      'Sign in at platform.deepseek.com.',
      'Open API keys and click "Create new API key".',
      'Top up your balance, then paste the key here.',
    ],
    keyPlaceholder: 'sk-…',
    needsBaseUrl: false,
    needsAzureResource: false,
    canListModels: true,
  },
  google: {
    type: 'google',
    label: 'Google Gemini',
    initials: 'GG',
    keyPageUrl: 'https://aistudio.google.com/apikey',
    keyGuide: ['Sign in at aistudio.google.com.', 'Click "Get API key" → "Create API key".', 'Paste the key here.'],
    keyPlaceholder: 'AIza…',
    needsBaseUrl: false,
    needsAzureResource: false,
    canListModels: true,
  },
  azure: {
    type: 'azure',
    label: 'Azure OpenAI',
    initials: 'AZ',
    keyPageUrl: null,
    keyGuide: [
      'In the Azure portal, open your Azure OpenAI resource → Keys and Endpoint.',
      'Copy a key and the resource name (the part before .openai.azure.com).',
      'Type your deployment name as the model.',
    ],
    keyPlaceholder: 'Azure key',
    needsBaseUrl: false,
    needsAzureResource: true,
    canListModels: false,
  },
  custom: {
    type: 'custom',
    label: 'Custom OpenAI-compatible',
    initials: 'CU',
    keyPageUrl: null,
    keyGuide: [
      'Enter the base URL of any OpenAI-compatible API (Groq, Together, local Ollama at http://localhost:11434/v1).',
      'Paste its API key (any text works for local servers that need none).',
    ],
    keyPlaceholder: 'API key',
    needsBaseUrl: true,
    needsAzureResource: false,
    canListModels: true,
  },
};

/** Base URL used for OpenAI-compatible providers. */
export function baseUrlFor(config: ProviderConfig): string | null {
  switch (config.type) {
    case 'openrouter':
      return 'https://openrouter.ai/api/v1';
    case 'deepseek':
      return 'https://api.deepseek.com';
    case 'custom':
      return config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// List models (FR-AI2). Responses are validated with Zod.
// ---------------------------------------------------------------------------
const OpenAIList = z.object({ data: z.array(z.object({ id: z.string() }).loose()) });
const OpenRouterList = z.object({
  data: z.array(
    z
      .object({ id: z.string(), name: z.string().optional(), supported_parameters: z.array(z.string()).optional() })
      .loose(),
  ),
});
const AnthropicList = z.object({
  data: z.array(z.object({ id: z.string(), display_name: z.string().optional() }).loose()),
});
const GoogleList = z.object({
  models: z
    .array(
      z
        .object({
          name: z.string(),
          displayName: z.string().optional(),
          supportedGenerationMethods: z.array(z.string()).optional(),
        })
        .loose(),
    )
    .default([]),
});

/** Non-chat model families filtered out of OpenAI-style lists (not model names — capability keywords). */
const NON_CHAT = /(embed|whisper|tts|dall-e|moderation|image|audio|realtime|transcribe|search)/i;

export class ProviderHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson(fetchFn: FetchFn, url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetchFn(url, { headers });
  if (!res.ok) throw new ProviderHttpError(res.status, `HTTP ${res.status}`);
  return res.json();
}

const byId = (a: ModelInfo, b: ModelInfo) => a.label.localeCompare(b.label);

export async function listModels(config: ProviderConfig, fetchFn: FetchFn = fetch): Promise<ModelInfo[]> {
  const bearer = { Authorization: `Bearer ${config.apiKey}` };
  switch (config.type) {
    case 'openrouter': {
      const data = OpenRouterList.parse(await getJson(fetchFn, 'https://openrouter.ai/api/v1/models', bearer));
      return data.data
        .map((m) => ({
          id: m.id,
          label: m.name ?? m.id,
          supportsTools: m.supported_parameters ? m.supported_parameters.includes('tools') : null,
        }))
        .sort(byId);
    }
    case 'openai':
    case 'deepseek':
    case 'custom': {
      const base = config.type === 'openai' ? 'https://api.openai.com/v1' : baseUrlFor(config);
      if (!base) throw new Error('Base URL is missing.');
      const data = OpenAIList.parse(await getJson(fetchFn, `${base}/models`, bearer));
      return data.data
        .filter((m) => config.type !== 'openai' || !NON_CHAT.test(m.id))
        .map((m) => ({ id: m.id, label: m.id, supportsTools: null }))
        .sort(byId);
    }
    case 'anthropic': {
      const data = AnthropicList.parse(
        await getJson(fetchFn, 'https://api.anthropic.com/v1/models?limit=1000', {
          'x-api-key': config.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          ...ANTHROPIC_BROWSER_HEADER,
        }),
      );
      return data.data.map((m) => ({ id: m.id, label: m.display_name ?? m.id, supportsTools: null })).sort(byId);
    }
    case 'google': {
      const data = GoogleList.parse(
        await getJson(fetchFn, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
          'x-goog-api-key': config.apiKey,
        }),
      );
      return data.models
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => {
          const id = m.name.replace(/^models\//, '');
          return { id, label: m.displayName ?? id, supportsTools: null };
        })
        .sort(byId);
    }
    case 'azure':
      return []; // deployments are typed by the user
  }
}

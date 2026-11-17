import { z } from 'zod';

export const PROVIDER_TYPES = ['openrouter', 'openai', 'anthropic', 'deepseek', 'google', 'azure', 'custom'] as const;
export const ProviderType = z.enum(PROVIDER_TYPES);
export type ProviderType = z.infer<typeof ProviderType>;

/** One configured provider. Lives ONLY in chrome.storage.local (FR-AI5). */
export const ProviderConfig = z.object({
  id: z.string().min(1),
  type: ProviderType,
  displayName: z.string().min(1).max(60),
  apiKey: z.string().min(1),
  /** Custom OpenAI-compatible base URL, e.g. http://localhost:11434/v1 */
  baseUrl: z.url().optional(),
  /** Azure OpenAI resource name (https://<resource>.openai.azure.com). */
  azureResourceName: z.string().regex(/^[a-z0-9-]+$/i).optional(),
  azureApiVersion: z.string().optional(),
  createdAt: z.number(),
});
export type ProviderConfig = z.infer<typeof ProviderConfig>;

export const ModelRef = z.object({
  providerId: z.string().min(1),
  /** Model ID (or Azure deployment name) chosen by the user — never a default shipped in code. */
  modelId: z.string().min(1),
});
export type ModelRef = z.infer<typeof ModelRef>;

export const ModelRoles = z.object({
  agent: ModelRef.nullable(),
  insights: ModelRef.nullable(),
});
export type ModelRoles = z.infer<typeof ModelRoles>;

export const TestStatus = z.enum(['ok', 'no_tools', 'invalid_key', 'error']);
export type TestStatus = z.infer<typeof TestStatus>;

export const ProviderCheck = z.object({
  status: TestStatus,
  modelId: z.string(),
  message: z.string(),
  checkedAt: z.number(),
});
export type ProviderCheck = z.infer<typeof ProviderCheck>;

export type ModelInfo = {
  id: string;
  label: string;
  /** true/false when the provider tells us; null when unknown. */
  supportsTools: boolean | null;
};

export type TokenUsage = { promptTokens: number; completionTokens: number };

/** Reported after every AI call so the caller can store it in llm_usage (no prompts, no keys). */
export type UsageRecord = { provider: ProviderType; model: string } & TokenUsage;
export type UsageSink = (usage: UsageRecord) => void | Promise<void>;

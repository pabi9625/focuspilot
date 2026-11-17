import { z } from 'zod';
import { ModelRoles, ProviderCheck, ProviderConfig, type ModelRef } from './types';

/**
 * Provider configs (with API keys), model roles and test results.
 * Stored ONLY in chrome.storage.local — never chrome.storage.sync, never Supabase (FR-AI5).
 */
export interface StorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export const LLM_KEYS = {
  providers: 'focuspilot.llm.providers',
  roles: 'focuspilot.llm.roles',
  checks: 'focuspilot.llm.checks',
} as const;

const localArea = (): StorageArea => chrome.storage.local;

const Checks = z.record(z.string(), ProviderCheck);
type Checks = z.infer<typeof Checks>;

export class KeyStore {
  constructor(private readonly area: () => StorageArea = localArea) {}

  async listProviders(): Promise<ProviderConfig[]> {
    const raw = (await this.area().get(LLM_KEYS.providers))[LLM_KEYS.providers];
    const parsed = z.array(ProviderConfig).safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
  }

  async getProvider(id: string): Promise<ProviderConfig | null> {
    return (await this.listProviders()).find((p) => p.id === id) ?? null;
  }

  async saveProvider(config: ProviderConfig): Promise<void> {
    const valid = ProviderConfig.parse(config);
    const list = await this.listProviders();
    const next = list.some((p) => p.id === valid.id) ? list.map((p) => (p.id === valid.id ? valid : p)) : [...list, valid];
    await this.area().set({ [LLM_KEYS.providers]: next });
  }

  async removeProvider(id: string): Promise<void> {
    const list = (await this.listProviders()).filter((p) => p.id !== id);
    await this.area().set({ [LLM_KEYS.providers]: list });
    const roles = await this.getRoles();
    const clear = (r: ModelRef | null) => (r?.providerId === id ? null : r);
    await this.setRoles({ agent: clear(roles.agent), insights: clear(roles.insights) });
    const checks = await this.getChecks();
    delete checks[id];
    await this.area().set({ [LLM_KEYS.checks]: checks });
  }

  async getRoles(): Promise<ModelRoles> {
    const raw = (await this.area().get(LLM_KEYS.roles))[LLM_KEYS.roles];
    const parsed = ModelRoles.safeParse(raw);
    return parsed.success ? parsed.data : { agent: null, insights: null };
  }

  async setRoles(roles: ModelRoles): Promise<void> {
    await this.area().set({ [LLM_KEYS.roles]: ModelRoles.parse(roles) });
  }

  async getChecks(): Promise<Checks> {
    const raw = (await this.area().get(LLM_KEYS.checks))[LLM_KEYS.checks];
    const parsed = Checks.safeParse(raw ?? {});
    return parsed.success ? parsed.data : {};
  }

  async setCheck(providerId: string, check: ProviderCheck): Promise<void> {
    const checks = await this.getChecks();
    checks[providerId] = ProviderCheck.parse(check);
    await this.area().set({ [LLM_KEYS.checks]: checks });
  }

  /** Resolve a role to its provider config, or null if unset / provider removed. */
  async resolveRole(role: keyof ModelRoles): Promise<{ config: ProviderConfig; modelId: string } | null> {
    const ref = (await this.getRoles())[role];
    if (!ref) return null;
    const config = await this.getProvider(ref.providerId);
    return config ? { config, modelId: ref.modelId } : null;
  }

  async clearAll(): Promise<void> {
    await this.area().remove([LLM_KEYS.providers, LLM_KEYS.roles, LLM_KEYS.checks]);
  }
}

export const keyStore = new KeyStore();

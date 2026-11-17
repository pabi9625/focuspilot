import { useCallback, useEffect, useState } from 'react';
import { keyStore, LLM_KEYS, type ModelRoles, type ProviderCheck, type ProviderConfig } from '../../llm';

export function useProviders() {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [roles, setRoles] = useState<ModelRoles>({ agent: null, insights: null });
  const [checks, setChecks] = useState<Record<string, ProviderCheck>>({});
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const [p, r, c] = await Promise.all([keyStore.listProviders(), keyStore.getRoles(), keyStore.getChecks()]);
    setProviders(p);
    setRoles(r);
    setChecks(c);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    const keys: string[] = Object.values(LLM_KEYS);
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && Object.keys(changes).some((k) => keys.includes(k))) void reload();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [reload]);

  return { providers, roles, checks, loading, reload };
}

export function checkLabel(check: ProviderCheck | undefined): { text: string; tone: 'ok' | 'warn' | 'none' } {
  if (!check) return { text: 'Not tested', tone: 'none' };
  switch (check.status) {
    case 'ok':
      return { text: '✓ Works · tool calling', tone: 'ok' };
    case 'no_tools':
      return { text: '⚠ Works · no tool calling', tone: 'warn' };
    case 'invalid_key':
      return { text: '✕ Invalid key', tone: 'warn' };
    case 'error':
      return { text: '⚠ Error', tone: 'warn' };
  }
}

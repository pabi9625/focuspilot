import type { SupportedStorage } from '@supabase/supabase-js';

/**
 * Supabase session storage backed by chrome.storage.local, so the session is shared by
 * every extension page and the service worker (localStorage doesn't exist in MV3 workers).
 * Never chrome.storage.sync.
 */
export const chromeLocalStorage: SupportedStorage = {
  async getItem(key) {
    const result = await chrome.storage.local.get(key);
    const value: unknown = result[key];
    return typeof value === 'string' ? value : null;
  },
  async setItem(key, value) {
    await chrome.storage.local.set({ [key]: value });
  },
  async removeItem(key) {
    await chrome.storage.local.remove(key);
  },
};

export const AUTH_STORAGE_KEY = 'focuspilot.auth';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readEnv } from '../env';
import { AUTH_STORAGE_KEY, chromeLocalStorage } from './storage';

let client: SupabaseClient | null = null;

export class ConfigError extends Error {}

/** The single Supabase client for this extension context. It only knows the URL + anon key. */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  const env = readEnv();
  if (!env.ok) throw new ConfigError(env.error);
  client = createClient(env.env.VITE_SUPABASE_URL, env.env.VITE_SUPABASE_ANON_KEY, {
    auth: {
      storage: chromeLocalStorage,
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
  return client;
}

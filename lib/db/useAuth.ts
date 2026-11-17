import { useEffect, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { ConfigError, getSupabase } from './client';
import { AUTH_STORAGE_KEY } from './storage';

export type AuthState =
  | { status: 'loading' }
  | { status: 'config-error'; message: string }
  | { status: 'signed-out' }
  | { status: 'signed-in'; session: Session };

/** Current auth session. Stays in sync when another extension page signs in or out. */
export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    let client: SupabaseClient;
    try {
      client = getSupabase();
    } catch (e) {
      setState({ status: 'config-error', message: e instanceof ConfigError ? e.message : 'Configuration error.' });
      return;
    }
    let active = true;

    const apply = (session: Session | null) => {
      if (!active) return;
      setState(session ? { status: 'signed-in', session } : { status: 'signed-out' });
    };
    const reload = () => void client.auth.getSession().then(({ data }) => apply(data.session));

    reload();
    const { data: sub } = client.auth.onAuthStateChange((_event, session) => apply(session));

    // Another page (e.g. onboarding) changed the stored session.
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && AUTH_STORAGE_KEY in changes) reload();
    };
    chrome.storage.onChanged.addListener(onStorage);

    return () => {
      active = false;
      sub.subscription.unsubscribe();
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, []);

  return state;
}

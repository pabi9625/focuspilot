import { execSync } from 'node:child_process';

export type LocalSupabase = { url: string; anonKey: string; serviceKey: string; mailpitUrl: string | undefined };

/**
 * Stand-in used while the stack is down. Vitest still runs a skipped `describe` body to collect its tests,
 * so the body needs a non-null object to build clients from. No request is ever sent with it.
 */
export const OFFLINE: LocalSupabase = { url: 'http://127.0.0.1:1', anonKey: 'offline', serviceKey: 'offline', mailpitUrl: undefined };

/** Credentials of the local Supabase stack (`npx supabase start`), or null when it isn't running. */
export function loadLocalSupabase(): LocalSupabase | null {
  try {
    const out = execSync('npx supabase status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const vars: Record<string, string> = {};
    for (const line of out.split(/\r?\n/)) {
      const m = /^([A-Z_0-9]+)="?([^"]*)"?$/.exec(line.trim());
      if (m?.[1] && m[2] !== undefined) vars[m[1]] = m[2];
    }
    const url = vars.API_URL;
    const anonKey = vars.ANON_KEY ?? vars.PUBLISHABLE_KEY;
    const serviceKey = vars.SERVICE_ROLE_KEY ?? vars.SECRET_KEY;
    const mailpitUrl = vars.MAILPIT_URL ?? vars.INBUCKET_URL;
    return url && anonKey && serviceKey ? { url, anonKey, serviceKey, mailpitUrl } : null;
  } catch {
    return null;
  }
}

/** Throws when RLS_REQUIRED=1 and the stack is down; otherwise warns so the suite can be skipped. */
export function requireOrWarn(env: LocalSupabase | null, suite: string): void {
  if (env) return;
  if (process.env.RLS_REQUIRED === '1') throw new Error('Local Supabase is not running. Start it with `npx supabase start`.');
  console.warn(`[${suite}] Skipped: local Supabase not running (\`npx supabase start\`).`);
}

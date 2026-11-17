import { z } from 'zod';
import type { FetchFn } from './google-api';

/**
 * Outlook / Microsoft 365 sign-in for an extension without a server (FR1.6):
 * authorization code flow + PKCE, Entra app registered as a Single-page application (SPA) with the
 * redirect https://<extension-id>.chromiumapp.org/. No client secret (public client).
 *
 * Microsoft docs (v2-oauth2-auth-code-flow):
 * - SPA token redemption must be a cross-origin request (Origin header) — a plain fetch from the
 *   extension does this. login.microsoftonline.com is deliberately NOT in host_permissions.
 * - SPA refresh tokens expire 24 h after sign-in, and refreshed ones keep that expiry, so once a day
 *   we re-run the authorize step silently (prompt=none) and only ask to reconnect if that fails.
 * Tokens are stored only in chrome.storage.local (never Supabase, never logs).
 */

export const MS_AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';

/** Read-only in v1 (§14 decision): Calendars.Read; User.Read for the account email. */
export const MS_SCOPES = ['openid', 'offline_access', 'User.Read', 'Calendars.Read'];
const GRAPH_SCOPES = ['https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/Calendars.Read'];

/** SPA refresh-token lifetime (fixed by Microsoft). Renewed a little early. */
export const MS_REFRESH_LIFETIME_MS = 24 * 3_600_000;

function base64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7636: a 43–128 char verifier and its S256 challenge. */
export async function createPkce(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const verifier = base64Url(random(32));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64Url(digest) };
}

export type MsAuthUrlOptions = {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  loginHint?: string;
  prompt?: 'none' | 'select_account' | 'consent';
};

export function buildMicrosoftAuthUrl(o: MsAuthUrlOptions): string {
  const p = new URLSearchParams({
    client_id: o.clientId,
    response_type: 'code',
    redirect_uri: o.redirectUri,
    response_mode: 'query',
    scope: MS_SCOPES.join(' '),
    state: o.state,
    code_challenge: o.codeChallenge,
    code_challenge_method: 'S256',
  });
  if (o.loginHint) p.set('login_hint', o.loginHint);
  if (o.prompt) p.set('prompt', o.prompt);
  return `${MS_AUTHORITY}/authorize?${p.toString()}`;
}

export type MsCodeResult = { ok: true; code: string } | { ok: false; error: string };

/** Parse the redirect URL returned by launchWebAuthFlow (?code=…&state=… or ?error=…). */
export function parseMicrosoftRedirect(redirectUrl: string, expectedState: string): MsCodeResult {
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    return { ok: false, error: 'bad_redirect' };
  }
  const p = new URLSearchParams(url.search || url.hash.slice(1));
  const error = p.get('error');
  if (error) return { ok: false, error };
  if (p.get('state') !== expectedState) return { ok: false, error: 'state_mismatch' };
  const code = p.get('code');
  return code ? { ok: true, code } : { ok: false, error: 'no_code' };
}

const TokenResponse = z
  .object({
    access_token: z.string(),
    expires_in: z.coerce.number().default(3600),
    refresh_token: z.string().optional(),
    scope: z.string().default(''),
  })
  .loose();

export type MsTokens = { accessToken: string; expiresAt: number; refreshToken: string | null; scope: string };

export class MicrosoftTokenError extends Error {
  constructor(
    /** OAuth error code, e.g. invalid_grant / interaction_required. Never contains tokens. */
    public readonly code: string,
  ) {
    super(`Microsoft sign-in failed (${code})`);
    this.name = 'MicrosoftTokenError';
  }
}

async function tokenRequest(fetchFn: FetchFn, body: Record<string, string>, now: number): Promise<MsTokens> {
  let res: Response;
  try {
    res = await fetchFn(`${MS_AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
    });
  } catch {
    throw new MicrosoftTokenError('network_error');
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new MicrosoftTokenError(typeof json.error === 'string' ? json.error : `http_${res.status}`);
  const t = TokenResponse.safeParse(json);
  if (!t.success) throw new MicrosoftTokenError('bad_token_response');
  return {
    accessToken: t.data.access_token,
    expiresAt: now + t.data.expires_in * 1000,
    refreshToken: t.data.refresh_token ?? null,
    scope: t.data.scope,
  };
}

export function redeemCode(
  fetchFn: FetchFn,
  o: { clientId: string; redirectUri: string; code: string; verifier: string },
  now: number,
): Promise<MsTokens> {
  return tokenRequest(
    fetchFn,
    {
      client_id: o.clientId,
      grant_type: 'authorization_code',
      code: o.code,
      redirect_uri: o.redirectUri,
      code_verifier: o.verifier,
      scope: MS_SCOPES.join(' '),
    },
    now,
  );
}

export function refreshMicrosoftToken(fetchFn: FetchFn, o: { clientId: string; refreshToken: string }, now: number): Promise<MsTokens> {
  return tokenRequest(
    fetchFn,
    { client_id: o.clientId, grant_type: 'refresh_token', refresh_token: o.refreshToken, scope: MS_SCOPES.join(' ') },
    now,
  );
}

/** Did the user grant calendar read access? (Graph scopes come back fully qualified.) */
export function missingMicrosoftScopes(granted: string): string[] {
  const have = new Set(granted.toLowerCase().split(/\s+/));
  return GRAPH_SCOPES.filter((s) => !have.has(s.toLowerCase()) && !have.has(s.split('/').pop()!.toLowerCase()));
}

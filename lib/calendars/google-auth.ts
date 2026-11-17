/**
 * Google OAuth for an extension without a server (FR1.1): chrome.identity.launchWebAuthFlow with the
 * token response type, redirect https://<extension-id>.chromiumapp.org/.
 * Silent renewal (FR1.2): same URL with prompt=none + login_hint, interactive: false.
 * Tokens are stored only in chrome.storage.local (never Supabase, never logs).
 */

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

/**
 * - calendar.readonly: read events on all calendars (busy time, FR1.5)
 * - calendar.app.created: create the dedicated "FocusPilot" calendar and manage events on it (FR1.4)
 * - openid email: which account was connected
 */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.app.created',
];

export type AuthUrlOptions = {
  clientId: string;
  redirectUri: string;
  state: string;
  loginHint?: string;
  /** "select_account" to add another account, "none" for silent renewal. */
  prompt?: 'none' | 'select_account' | 'consent';
};

export function buildGoogleAuthUrl(o: AuthUrlOptions): string {
  const p = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: 'token',
    scope: GOOGLE_SCOPES.join(' '),
    state: o.state,
    include_granted_scopes: 'true',
  });
  if (o.loginHint) p.set('login_hint', o.loginHint);
  if (o.prompt) p.set('prompt', o.prompt);
  return `${GOOGLE_AUTH_ENDPOINT}?${p.toString()}`;
}

export type AuthResult =
  | { ok: true; accessToken: string; expiresAt: number; scope: string }
  | { ok: false; error: string };

/** Parse the redirect URL fragment returned by launchWebAuthFlow. */
export function parseGoogleRedirect(redirectUrl: string, expectedState: string, now: number): AuthResult {
  const hash = redirectUrl.includes('#') ? redirectUrl.slice(redirectUrl.indexOf('#') + 1) : '';
  const query = redirectUrl.includes('?') ? redirectUrl.slice(redirectUrl.indexOf('?') + 1).split('#')[0] ?? '' : '';
  const p = new URLSearchParams(hash || query);
  const error = p.get('error');
  if (error) return { ok: false, error };
  if (p.get('state') !== expectedState) return { ok: false, error: 'state_mismatch' };
  const token = p.get('access_token');
  if (!token) return { ok: false, error: 'no_token' };
  const expiresIn = Number(p.get('expires_in') ?? '3600');
  return { ok: true, accessToken: token, expiresAt: now + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000, scope: p.get('scope') ?? '' };
}

/** Did the user grant everything we need (they can untick scopes on the consent screen)? */
export function missingScopes(granted: string): string[] {
  const have = new Set(granted.split(/\s+/));
  return GOOGLE_SCOPES.filter((s) => s.startsWith('https://') && !have.has(s));
}

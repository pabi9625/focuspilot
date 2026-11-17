import { z } from 'zod';
import type { Repo } from '../db/repo';
import type { CalendarAccountRow } from '../db/schema';
import type { StorageArea } from '../llm';
import { buildGoogleAuthUrl, missingScopes, parseGoogleRedirect } from './google-auth';
import { GoogleCalendarApi, type FetchFn } from './google-api';

/** Calendar tokens: chrome.storage.local ONLY (FR1.2, CLAUDE.md). Keyed by account email. */
export const CALENDAR_TOKENS_KEY = 'focuspilot.calendar.tokens';
const Tokens = z.record(z.string(), z.object({ accessToken: z.string(), expiresAt: z.number() }));

export class NeedsReconnectError extends Error {
  constructor(public readonly email: string) {
    super(`Reconnect ${email}`);
    this.name = 'NeedsReconnectError';
  }
}

/** Opens Google's consent page; real impl = chrome.identity.launchWebAuthFlow. */
export type AuthLauncher = (url: string, interactive: boolean) => Promise<string | undefined>;

export type GoogleDeps = {
  clientId: string;
  redirectUri: string;
  launch: AuthLauncher;
  storage: () => StorageArea;
  fetchFn?: FetchFn;
  now?: () => number;
  randomState?: () => string;
};

export function chromeGoogleDeps(clientId: string): GoogleDeps {
  return {
    clientId,
    redirectUri: chrome.identity.getRedirectURL(),
    launch: (url, interactive) => chrome.identity.launchWebAuthFlow({ url, interactive }),
    storage: () => chrome.storage.local,
  };
}

export function googleClientId(): string | null {
  const id = import.meta.env.GOOGLE_CLIENT_ID as string | undefined;
  return id && id.trim() ? id.trim() : null;
}

async function readTokens(deps: GoogleDeps) {
  const parsed = Tokens.safeParse((await deps.storage().get(CALENDAR_TOKENS_KEY))[CALENDAR_TOKENS_KEY] ?? {});
  return parsed.success ? parsed.data : {};
}

async function writeToken(deps: GoogleDeps, email: string, token: { accessToken: string; expiresAt: number } | null) {
  const all = await readTokens(deps);
  if (token) all[email] = token;
  else delete all[email];
  await deps.storage().set({ [CALENDAR_TOKENS_KEY]: all });
}

async function authorize(deps: GoogleDeps, interactive: boolean, loginHint?: string) {
  const state = deps.randomState?.() ?? crypto.randomUUID();
  const url = buildGoogleAuthUrl({
    clientId: deps.clientId,
    redirectUri: deps.redirectUri,
    state,
    ...(loginHint ? { loginHint } : {}),
    prompt: interactive ? (loginHint ? 'consent' : 'select_account') : 'none',
  });
  let redirect: string | undefined;
  try {
    redirect = await deps.launch(url, interactive);
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : 'auth_failed' };
  }
  if (!redirect) return { ok: false as const, error: 'cancelled' };
  return parseGoogleRedirect(redirect, state, (deps.now ?? Date.now)());
}

/** A valid access token for the account: cached → silent renewal → NeedsReconnectError. */
export async function getAccessToken(deps: GoogleDeps, email: string): Promise<string> {
  const now = (deps.now ?? Date.now)();
  const cached = (await readTokens(deps))[email];
  if (cached && cached.expiresAt - 60_000 > now) return cached.accessToken;
  const r = await authorize(deps, false, email);
  if (!r.ok) throw new NeedsReconnectError(email);
  await writeToken(deps, email, { accessToken: r.accessToken, expiresAt: r.expiresAt });
  return r.accessToken;
}

export function apiFor(deps: GoogleDeps, email: string): GoogleCalendarApi {
  return new GoogleCalendarApi(() => getAccessToken(deps, email), deps.fetchFn);
}

/** Interactive "Connect Google account" (FR1.1). First account becomes primary. */
export async function connectGoogleAccount(repo: Repo, deps: GoogleDeps, reconnectEmail?: string): Promise<CalendarAccountRow> {
  const r = await authorize(deps, true, reconnectEmail);
  if (!r.ok) throw new Error(r.error === 'cancelled' ? 'Google sign-in was cancelled.' : `Google sign-in failed (${r.error}).`);
  const missing = missingScopes(r.scope);
  if (missing.length) throw new Error('Please allow calendar access on the Google consent screen (both calendar checkboxes).');
  const token = r.accessToken;
  const api = new GoogleCalendarApi(async () => token, deps.fetchFn);
  const email = await api.userEmail();
  await writeToken(deps, email, { accessToken: r.accessToken, expiresAt: r.expiresAt });
  const accounts = await repo.listCalendarAccounts();
  const existing = accounts.find((a) => a.provider === 'google' && a.email === email);
  return repo.upsertCalendarAccount({
    provider: 'google',
    email,
    is_primary: existing ? existing.is_primary : !accounts.some((a) => a.is_primary),
  });
}

export async function disconnectAccount(repo: Repo, deps: GoogleDeps, account: CalendarAccountRow): Promise<void> {
  await writeToken(deps, account.email, null);
  await repo.deleteCalendarAccount(account.id);
  if (account.is_primary) {
    const next = (await repo.listCalendarAccounts()).find((a) => a.provider === 'google');
    if (next) await repo.updateCalendarAccount(next.id, { is_primary: true });
  }
}

export async function makePrimary(repo: Repo, account: CalendarAccountRow): Promise<void> {
  for (const a of await repo.listCalendarAccounts()) {
    if (a.is_primary && a.id !== account.id) await repo.updateCalendarAccount(a.id, { is_primary: false });
  }
  await repo.updateCalendarAccount(account.id, { is_primary: true });
}

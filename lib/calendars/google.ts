import { z } from 'zod';
import type { Repo } from '../db/repo';
import type { CalendarAccountRow } from '../db/schema';
import type { StorageArea } from '../llm';
import { replan } from '../planning/replan';
import { buildGoogleAuthUrl, missingScopes, parseGoogleRedirect } from './google-auth';
import { FocusPilotCalendar, GoogleApiError, GoogleCalendarApi, type FetchFn } from './google-api';
import { ensureFocusPilotCalendar, syncGoogleAccount, writeBackBlocks } from './sync';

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

export type SyncReport = {
  synced: string[];
  reconnect: string[];
  errors: { email: string; message: string }[];
  replanned: boolean;
  writeBack: { inserted: number; updated: number; deleted: number } | null;
};

/**
 * Sync all Google accounts (every 15 min + on demand), re-plan if busy time changed,
 * then write AI blocks to the FocusPilot calendar in the primary account.
 */
export async function syncAllGoogle(repo: Repo, deps: GoogleDeps, now: number, opts: { writeBackOnly?: boolean } = {}): Promise<SyncReport> {
  const report: SyncReport = { synced: [], reconnect: [], errors: [], replanned: false, writeBack: null };
  const accounts = (await repo.listCalendarAccounts()).filter((a) => a.provider === 'google');
  let busyChanged = false;
  if (!opts.writeBackOnly) {
    for (const account of accounts) {
      try {
        const r = await syncGoogleAccount(repo, apiFor(deps, account.email), account, accounts, now);
        busyChanged ||= r.busyChanged;
        report.synced.push(account.email);
      } catch (e) {
        if (e instanceof NeedsReconnectError || (e instanceof GoogleApiError && e.status === 401)) report.reconnect.push(account.email);
        else report.errors.push({ email: account.email, message: e instanceof Error ? e.message : String(e) });
      }
    }
    if (busyChanged) {
      await replan(repo, now, { taskIds: [] }); // FR3.3: calendar change → move clashing work
      report.replanned = true;
    }
  }
  const primary = accounts.find((a) => a.is_primary);
  if (primary && !report.reconnect.includes(primary.email)) {
    try {
      const api = apiFor(deps, primary.email);
      const calendarId = await ensureFocusPilotCalendar(repo, api, (await repo.listCalendarAccounts()).find((a) => a.id === primary.id) ?? primary);
      report.writeBack = await writeBackBlocks(repo, new FocusPilotCalendar(api, calendarId), now);
    } catch (e) {
      if (e instanceof NeedsReconnectError || (e instanceof GoogleApiError && e.status === 401)) report.reconnect.push(primary.email);
      else report.errors.push({ email: primary.email, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}

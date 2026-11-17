import { z } from 'zod';
import type { NewExternalEvent, Repo } from '../db/repo';
import type { CalendarAccountRow } from '../db/schema';
import type { StorageArea } from '../llm';
import { parseSettings } from '../planning/settings';
import { DAY, parseDateTime } from '../time';
import type { FetchFn } from './google-api';
import { NeedsReconnectError, type AuthLauncher } from './google';
import { GraphCalendarApi, type GraphEvent } from './microsoft-api';
import {
  buildMicrosoftAuthUrl,
  createPkce,
  MicrosoftTokenError,
  missingMicrosoftScopes,
  MS_REFRESH_LIFETIME_MS,
  parseMicrosoftRedirect,
  redeemCode,
  refreshMicrosoftToken,
  type MsTokens,
} from './microsoft-auth';
import { storeAccountEvents, syncWindow } from './sync';

/** Outlook tokens: chrome.storage.local ONLY (FR1.2, CLAUDE.md). Keyed by account email. */
export const MS_TOKENS_KEY = 'focuspilot.calendar.ms-tokens';
const Stored = z.object({
  accessToken: z.string(),
  expiresAt: z.number(),
  refreshToken: z.string().nullable(),
  /** SPA refresh tokens die 24 h after the interactive/silent sign-in; refreshing doesn't extend it. */
  refreshExpiresAt: z.number(),
});
type Stored = z.infer<typeof Stored>;
const StoredMap = z.record(z.string(), Stored);

export type MicrosoftDeps = {
  clientId: string;
  redirectUri: string;
  launch: AuthLauncher;
  storage: () => StorageArea;
  fetchFn?: FetchFn;
  now?: () => number;
  randomState?: () => string;
};

export function chromeMicrosoftDeps(clientId: string): MicrosoftDeps {
  return {
    clientId,
    redirectUri: chrome.identity.getRedirectURL(),
    launch: (url, interactive) => chrome.identity.launchWebAuthFlow({ url, interactive }),
    storage: () => chrome.storage.local,
  };
}

export function microsoftClientId(): string | null {
  const id = import.meta.env.MS_CLIENT_ID as string | undefined;
  return id && id.trim() ? id.trim() : null;
}

const fetchOf = (deps: MicrosoftDeps): FetchFn => deps.fetchFn ?? ((...a) => fetch(...a));
const nowOf = (deps: MicrosoftDeps) => (deps.now ?? Date.now)();

async function readTokens(deps: MicrosoftDeps): Promise<Record<string, Stored>> {
  const parsed = StoredMap.safeParse((await deps.storage().get(MS_TOKENS_KEY))[MS_TOKENS_KEY] ?? {});
  return parsed.success ? parsed.data : {};
}

async function writeToken(deps: MicrosoftDeps, email: string, token: Stored | null) {
  const all = await readTokens(deps);
  if (token) all[email] = token;
  else delete all[email];
  await deps.storage().set({ [MS_TOKENS_KEY]: all });
}

/** Authorize step (interactive or silent) + code redemption. Fresh 24 h refresh window. */
async function signIn(deps: MicrosoftDeps, interactive: boolean, loginHint?: string): Promise<MsTokens & { refreshExpiresAt: number }> {
  const pkce = await createPkce();
  const state = deps.randomState?.() ?? crypto.randomUUID();
  const url = buildMicrosoftAuthUrl({
    clientId: deps.clientId,
    redirectUri: deps.redirectUri,
    state,
    codeChallenge: pkce.challenge,
    ...(loginHint ? { loginHint } : {}),
    prompt: interactive ? 'select_account' : 'none',
  });
  let redirect: string | undefined;
  try {
    redirect = await deps.launch(url, interactive);
  } catch (e) {
    throw new MicrosoftTokenError(interactive ? (e instanceof Error && /cancel|closed/i.test(e.message) ? 'cancelled' : 'auth_failed') : 'interaction_required');
  }
  if (!redirect) throw new MicrosoftTokenError('cancelled');
  const r = parseMicrosoftRedirect(redirect, state);
  if (!r.ok) throw new MicrosoftTokenError(r.error);
  const now = nowOf(deps);
  const tokens = await redeemCode(fetchOf(deps), { clientId: deps.clientId, redirectUri: deps.redirectUri, code: r.code, verifier: pkce.verifier }, now);
  return { ...tokens, refreshExpiresAt: now + MS_REFRESH_LIFETIME_MS };
}

/** A valid Graph access token: cached → refresh token → silent sign-in → NeedsReconnectError (FR1.6). */
export async function getMicrosoftAccessToken(deps: MicrosoftDeps, email: string): Promise<string> {
  const now = nowOf(deps);
  const cached = (await readTokens(deps))[email];
  if (cached && cached.expiresAt - 60_000 > now) return cached.accessToken;

  if (cached?.refreshToken && cached.refreshExpiresAt - 5 * 60_000 > now) {
    try {
      const t = await refreshMicrosoftToken(fetchOf(deps), { clientId: deps.clientId, refreshToken: cached.refreshToken }, now);
      await writeToken(deps, email, {
        accessToken: t.accessToken,
        expiresAt: t.expiresAt,
        refreshToken: t.refreshToken ?? cached.refreshToken,
        refreshExpiresAt: cached.refreshExpiresAt,
      });
      return t.accessToken;
    } catch {
      // fall through to a silent sign-in
    }
  }
  try {
    const t = await signIn(deps, false, email);
    await writeToken(deps, email, { accessToken: t.accessToken, expiresAt: t.expiresAt, refreshToken: t.refreshToken, refreshExpiresAt: t.refreshExpiresAt });
    return t.accessToken;
  } catch {
    throw new NeedsReconnectError(email);
  }
}

export function graphApiFor(deps: MicrosoftDeps, email: string): GraphCalendarApi {
  return new GraphCalendarApi(() => getMicrosoftAccessToken(deps, email), deps.fetchFn);
}

const FRIENDLY: Record<string, string> = {
  cancelled: 'Microsoft sign-in was cancelled.',
  access_denied: 'Calendar access was not allowed on the Microsoft consent screen.',
  consent_required: 'Your organization requires an admin to approve FocusPilot before you can connect this account.',
  invalid_request: 'Microsoft rejected the sign-in request. Check that the app registration uses the "Single-page application" platform with the right redirect URI (see SETUP.md).',
  unauthorized_client: 'This Microsoft app registration does not allow this account type. See SETUP.md (supported account types).',
};

/** Interactive "Connect Outlook" (FR1.6). Outlook accounts are read-only: never primary. */
export async function connectMicrosoftAccount(repo: Repo, deps: MicrosoftDeps, reconnectEmail?: string): Promise<CalendarAccountRow> {
  let t: MsTokens & { refreshExpiresAt: number };
  try {
    t = await signIn(deps, true, reconnectEmail);
  } catch (e) {
    const code = e instanceof MicrosoftTokenError ? e.code : 'auth_failed';
    throw new Error(FRIENDLY[code] ?? `Microsoft sign-in failed (${code}).`);
  }
  if (missingMicrosoftScopes(t.scope).length) throw new Error('Please allow FocusPilot to read your calendars on the Microsoft consent screen.');
  const token = t.accessToken;
  const email = await new GraphCalendarApi(async () => token, deps.fetchFn).userEmail();
  await writeToken(deps, email, { accessToken: t.accessToken, expiresAt: t.expiresAt, refreshToken: t.refreshToken, refreshExpiresAt: t.refreshExpiresAt });
  return repo.upsertCalendarAccount({ provider: 'microsoft', email, is_primary: false });
}

export async function disconnectMicrosoftAccount(repo: Repo, deps: Pick<MicrosoftDeps, 'storage'>, account: CalendarAccountRow): Promise<void> {
  await writeToken(deps as MicrosoftDeps, account.email, null);
  await repo.deleteCalendarAccount(account.id);
}

const BUSY_SHOW_AS = new Set(['busy', 'oof', 'tentative']);

/** Graph returns "2026-11-17T09:00:00.0000000" in UTC (Prefer: outlook.timezone="UTC"). */
function graphUtc(dateTime: string): number {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(dateTime.trim());
  if (!m) return NaN;
  const frac = m[2] ? m[2].slice(0, 4) : '';
  return Date.parse(`${m[1]}${frac}${m[3] ?? 'Z'}`);
}

/** Graph event → external_events row. null = ignore (cancelled, declined). */
export function mapGraphEvent(e: GraphEvent, calendarId: string, accountId: string, tz: string, storeTitles: boolean): NewExternalEvent | null {
  if (e.isCancelled) return null;
  if (e.responseStatus?.response === 'declined') return null;
  if (!e.start?.dateTime || !e.end?.dateTime) return null;
  const allDay = !!e.isAllDay;
  let start: number;
  let end: number;
  if (allDay) {
    // All-day items are dates, not instants: use local midnights (like Google). They never block time.
    start = parseDateTime(e.start.dateTime.slice(0, 10), tz).ms;
    end = parseDateTime(e.end.dateTime.slice(0, 10), tz).ms;
    if (!(end > start)) end = start + DAY;
  } else {
    start = graphUtc(e.start.dateTime);
    end = graphUtc(e.end.dateTime);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return {
    account_id: accountId,
    provider_event_id: `${calendarId}::${e.id}`,
    title: storeTitles ? (e.subject?.slice(0, 200) ?? null) : null, // FR9.2
    start_at: new Date(start).toISOString(),
    end_at: new Date(Math.max(end, start)).toISOString(),
    is_all_day: allDay,
    is_busy: !allDay && BUSY_SHOW_AS.has(e.showAs ?? 'busy'),
  };
}

/** Read every calendar of one Outlook account into external_events (read-only). */
export async function syncMicrosoftAccount(
  repo: Repo,
  api: GraphCalendarApi,
  account: CalendarAccountRow,
  now: number,
): Promise<{ busyChanged: boolean; events: number }> {
  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const settings = parseSettings(profile.settings);
  const window = syncWindow(now, tz);
  const range = { from: new Date(window.start).toISOString(), to: new Date(window.end).toISOString() };
  const rows: NewExternalEvent[] = [];
  for (const cal of await api.listCalendars()) {
    for (const e of await api.listEvents(cal.id, range.from, range.to)) {
      const row = mapGraphEvent(e, cal.id, account.id, tz, settings.sendEventTitles);
      if (row) rows.push(row);
    }
  }
  return storeAccountEvents(repo, account, rows, range, now);
}

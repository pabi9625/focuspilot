import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import type { StorageArea } from '../llm';
import { replan } from '../planning/replan';
import { addLocalDays, parseHHMM, zonedToUtc } from '../time';
import {
  buildMicrosoftAuthUrl,
  connectMicrosoftAccount,
  createPkce,
  disconnectMicrosoftAccount,
  getMicrosoftAccessToken,
  mapGraphEvent,
  missingMicrosoftScopes,
  MS_SCOPES,
  MS_TOKENS_KEY,
  NeedsReconnectError,
  parseMicrosoftRedirect,
  syncAllCalendars,
  type GraphEvent,
  type MicrosoftDeps,
} from './index';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (hhmm: string, d = 0) => zonedToUtc(addLocalDays(MON, d), parseHHMM(hhmm), TZ);
/** Graph returns UTC wall time without an offset, with 7 fractional digits. */
const graphTime = (ms: number) => ({ dateTime: new Date(ms).toISOString().replace('Z', '').replace(/\.(\d{3})$/, '.$10000'), timeZone: 'UTC' });
const REDIRECT = 'https://jnmpcjgandcdbjbeoflimgeiblcmpehb.chromiumapp.org/';
const FULL_SCOPE = 'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.Read openid profile email';

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

type FakeAccount = { calendars: { id: string; name: string; events: GraphEvent[] }[] };

/** Fake Microsoft identity platform + Graph: PKCE, refresh tokens, silent sign-in, paging. */
class FakeMicrosoft {
  accounts = new Map<string, FakeAccount>();
  nextLogin = 'me@company.com';
  silentWorks = true;
  refreshWorks = true;
  grantedScope = FULL_SCOPE;
  counter = 0;
  clock = () => 0;
  requests: { method: string; url: string; origin?: string }[] = [];
  private codes = new Map<string, { email: string; challenge: string; redirect: string }>();
  private refresh = new Map<string, string>();
  private access = new Map<string, { email: string; exp: number }>();

  launch = async (url: string, interactive: boolean): Promise<string | undefined> => {
    const u = new URL(url);
    const p = u.searchParams;
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('scope')).toBe(MS_SCOPES.join(' '));
    expect(p.get('prompt')).toBe(interactive ? 'select_account' : 'none');
    const state = p.get('state')!;
    const redirect = p.get('redirect_uri')!;
    if (!interactive && !this.silentWorks) return `${redirect}?error=interaction_required&state=${state}`;
    const email = interactive ? this.nextLogin : p.get('login_hint')!;
    const code = `code-${++this.counter}`;
    this.codes.set(code, { email, challenge: p.get('code_challenge')!, redirect });
    return `${redirect}?code=${code}&state=${state}`;
  };

  private issue(email: string) {
    const access = `at-${++this.counter}`;
    const refresh = `rt-${this.counter}`;
    this.access.set(access, { email, exp: this.clock() + 3600_000 });
    this.refresh.set(refresh, email);
    return json({ access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh, scope: this.grantedScope });
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    this.requests.push({ method, url });
    if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
      expect(init?.body).not.toContain('client_secret');
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'authorization_code') {
        const c = this.codes.get(body.get('code')!);
        this.codes.delete(body.get('code')!);
        if (!c || c.redirect !== body.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400);
        if (b64url(createHash('sha256').update(body.get('code_verifier')!).digest()) !== c.challenge) return json({ error: 'invalid_grant' }, 400);
        return this.issue(c.email);
      }
      const email = this.refresh.get(body.get('refresh_token') ?? '');
      if (!this.refreshWorks || !email) return json({ error: 'invalid_grant' }, 400);
      return this.issue(email);
    }
    // Graph (read-only): only GET is allowed.
    if (method !== 'GET') return json({ error: { message: 'write attempted' } }, 405);
    const auth = (init?.headers as Record<string, string>)?.Authorization?.replace('Bearer ', '') ?? '';
    const tok = this.access.get(auth);
    if (!tok || tok.exp <= this.clock()) return json({ error: { message: 'InvalidAuthenticationToken' } }, 401);
    const acct = this.accounts.get(tok.email)!;
    const u = new URL(url);
    if (u.pathname === '/v1.0/me') return json({ mail: tok.email.toUpperCase(), userPrincipalName: tok.email });
    if (u.pathname === '/v1.0/me/calendars') {
      // Two pages to exercise @odata.nextLink.
      const page = u.searchParams.get('page');
      const list = acct.calendars.map((c) => ({ id: c.id, name: c.name }));
      if (!page && list.length > 1) return json({ value: list.slice(0, 1), '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/calendars?page=2` });
      return json({ value: page ? list.slice(1) : list });
    }
    const m = /^\/v1\.0\/me\/calendars\/([^/]+)\/calendarView$/.exec(u.pathname);
    if (m) {
      const cal = acct.calendars.find((c) => c.id === decodeURIComponent(m[1]!))!;
      const from = Date.parse(u.searchParams.get('startDateTime')!);
      const to = Date.parse(u.searchParams.get('endDateTime')!);
      const toMs = (t?: { dateTime: string }) => Date.parse(`${t!.dateTime.slice(0, 23)}Z`);
      return json({ value: cal.events.filter((e) => toMs(e.start) < to && toMs(e.end) > from) });
    }
    return json({ error: { message: `not found ${url}` } }, 404);
  }) as typeof fetch;
}

function memoryStorage(): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (k) => {
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, structuredClone(data[x])]));
    },
    set: async (items) => void Object.assign(data, structuredClone(items)),
    remove: async (k) => {
      for (const x of Array.isArray(k) ? k : [k]) delete data[x];
    },
  };
}

function setup(now = at('08:00')) {
  let clock = now;
  const ms = new FakeMicrosoft();
  ms.clock = () => clock;
  ms.accounts.set('me@company.com', { calendars: [{ id: 'cal-main', name: 'Calendar', events: [] }, { id: 'cal-team', name: 'Team', events: [] }] });
  const storage = memoryStorage();
  const deps: MicrosoftDeps = {
    clientId: '00001111-aaaa-2222-bbbb-3333cccc4444',
    redirectUri: REDIRECT,
    launch: ms.launch,
    storage: () => storage,
    fetchFn: ms.fetch,
    now: () => clock,
    randomState: () => `state-${ms.counter}`,
  };
  const repo = new MemoryRepo(() => clock);
  return { ms, storage, deps, repo, setNow: (t: number) => (clock = t) };
}

const ev = (id: string, start: number, end: number, extra: Partial<GraphEvent> = {}): GraphEvent => ({
  id,
  subject: id,
  start: graphTime(start),
  end: graphTime(end),
  showAs: 'busy',
  ...extra,
});

describe('Microsoft OAuth (PKCE, SPA)', () => {
  it('builds an authorize URL with PKCE S256, read-only scopes and no secret', async () => {
    const pkce = await createPkce(() => new Uint8Array(32).fill(7));
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkce.challenge).toBe(b64url(createHash('sha256').update(pkce.verifier).digest()));
    const url = new URL(buildMicrosoftAuthUrl({ clientId: 'cid', redirectUri: REDIRECT, state: 's', codeChallenge: pkce.challenge, loginHint: 'a@b.com', prompt: 'none' }));
    expect(url.searchParams.get('scope')).toBe('openid offline_access User.Read Calendars.Read');
    expect(url.searchParams.get('login_hint')).toBe('a@b.com');
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.toString()).not.toMatch(/secret|ReadWrite/i);
  });

  it('parses redirects: code, provider error, state mismatch', () => {
    expect(parseMicrosoftRedirect(`${REDIRECT}?code=abc&state=s`, 's')).toEqual({ ok: true, code: 'abc' });
    expect(parseMicrosoftRedirect(`${REDIRECT}?error=access_denied&state=s`, 's')).toEqual({ ok: false, error: 'access_denied' });
    expect(parseMicrosoftRedirect(`${REDIRECT}?code=abc&state=x`, 's')).toEqual({ ok: false, error: 'state_mismatch' });
    expect(parseMicrosoftRedirect(`${REDIRECT}?state=s`, 's')).toEqual({ ok: false, error: 'no_code' });
    expect(parseMicrosoftRedirect('not a url', 's')).toEqual({ ok: false, error: 'bad_redirect' });
  });

  it('detects missing calendar consent', () => {
    expect(missingMicrosoftScopes(FULL_SCOPE)).toEqual([]);
    expect(missingMicrosoftScopes('User.Read Calendars.Read')).toEqual([]);
    expect(missingMicrosoftScopes('https://graph.microsoft.com/User.Read openid')).toEqual(['https://graph.microsoft.com/Calendars.Read']);
  });

  it('connects an Outlook account: read-only, never primary, tokens only on the device', async () => {
    const { ms, deps, repo, storage } = setup();
    const account = await connectMicrosoftAccount(repo, deps);
    expect(account).toMatchObject({ provider: 'microsoft', email: 'me@company.com', is_primary: false });
    const stored = (storage.data[MS_TOKENS_KEY] as Record<string, { accessToken: string; refreshToken: string }>)['me@company.com']!;
    expect(stored.accessToken).toMatch(/^at-/);
    expect(stored.refreshToken).toMatch(/^rt-/);
    expect(JSON.stringify(repo)).not.toMatch(/at-\d|rt-\d/); // never in Supabase
    expect(ms.requests.every((r) => r.method === 'GET' || r.url.endsWith('/oauth2/v2.0/token'))).toBe(true);
  });

  it('refuses when the user did not grant calendar access, and explains admin consent', async () => {
    const { ms, deps, repo } = setup();
    ms.grantedScope = 'https://graph.microsoft.com/User.Read openid';
    await expect(connectMicrosoftAccount(repo, deps)).rejects.toThrow(/allow FocusPilot to read your calendars/);
    ms.grantedScope = FULL_SCOPE;
    const failing: MicrosoftDeps = { ...deps, launch: async (url) => `${REDIRECT}?error=consent_required&state=${new URL(url).searchParams.get('state')}` };
    await expect(connectMicrosoftAccount(repo, failing)).rejects.toThrow(/admin to approve/);
    const cancelled: MicrosoftDeps = { ...deps, launch: async () => undefined };
    await expect(connectMicrosoftAccount(repo, cancelled)).rejects.toThrow(/cancelled/);
    expect(repo.accounts).toHaveLength(0);
  });

  it('token lifecycle: cached → refresh token → silent sign-in after 24 h → reconnect', async () => {
    const { ms, deps, repo, setNow, storage } = setup();
    await connectMicrosoftAccount(repo, deps);
    const first = await getMicrosoftAccessToken(deps, 'me@company.com');
    expect(await getMicrosoftAccessToken(deps, 'me@company.com')).toBe(first); // cached

    setNow(at('09:30')); // access token expired → refresh grant
    const launches = ms.counter;
    const second = await getMicrosoftAccessToken(deps, 'me@company.com');
    expect(second).not.toBe(first);
    const s1 = (storage.data[MS_TOKENS_KEY] as Record<string, { refreshExpiresAt: number }>)['me@company.com']!;
    expect(s1.refreshExpiresAt).toBe(at('08:00') + 24 * 3600_000); // refreshing doesn't extend the 24 h

    setNow(at('08:30', 1)); // past the 24 h SPA refresh lifetime → silent sign-in (prompt=none)
    const third = await getMicrosoftAccessToken(deps, 'me@company.com');
    expect(third).not.toBe(second);
    expect(ms.counter).toBeGreaterThan(launches);
    const s2 = (storage.data[MS_TOKENS_KEY] as Record<string, { refreshExpiresAt: number }>)['me@company.com']!;
    expect(s2.refreshExpiresAt).toBe(at('08:30', 1) + 24 * 3600_000);

    setNow(at('10:00', 1)); // refresh fails, silent fails → reconnect
    ms.refreshWorks = false;
    ms.silentWorks = false;
    await expect(getMicrosoftAccessToken(deps, 'me@company.com')).rejects.toBeInstanceOf(NeedsReconnectError);
  });

  it('disconnect removes the account, its events and its tokens', async () => {
    const { deps, repo, storage } = setup();
    const a = await connectMicrosoftAccount(repo, deps);
    await disconnectMicrosoftAccount(repo, deps, a);
    expect(repo.accounts).toHaveLength(0);
    expect(storage.data[MS_TOKENS_KEY]).toEqual({});
  });
});

describe('mapGraphEvent', () => {
  const map = (e: GraphEvent, titles = true) => mapGraphEvent(e, 'cal', 'acct', TZ, titles);

  it('parses Graph UTC times (7 fractional digits, no offset)', () => {
    const r = map(ev('m', at('10:00'), at('11:00')))!;
    expect(r.start_at).toBe(new Date(at('10:00')).toISOString());
    expect(r.end_at).toBe(new Date(at('11:00')).toISOString());
    expect(r).toMatchObject({ provider_event_id: 'cal::m', title: 'm', is_busy: true, is_all_day: false });
  });

  it('busy = busy / tentative / out of office; free and working elsewhere do not block', () => {
    expect(map(ev('a', at('10:00'), at('11:00'), { showAs: 'tentative' }))!.is_busy).toBe(true);
    expect(map(ev('b', at('10:00'), at('11:00'), { showAs: 'oof' }))!.is_busy).toBe(true);
    expect(map(ev('c', at('10:00'), at('11:00'), { showAs: 'free' }))!.is_busy).toBe(false);
    expect(map(ev('d', at('10:00'), at('11:00'), { showAs: 'workingElsewhere' }))!.is_busy).toBe(false);
  });

  it('skips cancelled and declined events, and stores no titles when the privacy switch is off', () => {
    expect(map(ev('x', at('10:00'), at('11:00'), { isCancelled: true }))).toBeNull();
    expect(map(ev('y', at('10:00'), at('11:00'), { responseStatus: { response: 'declined' } }))).toBeNull();
    expect(map(ev('z', at('10:00'), at('11:00')), false)!.title).toBeNull();
    expect(map({ id: 'broken' })).toBeNull();
  });

  it('all-day events are local dates that never block time', () => {
    const r = map({ id: 'hol', subject: 'Poya day', isAllDay: true, showAs: 'busy', start: { dateTime: '2026-11-17T00:00:00.0000000' }, end: { dateTime: '2026-11-18T00:00:00.0000000' } })!;
    expect(r).toMatchObject({ is_all_day: true, is_busy: false });
    expect(r.start_at).toBe(new Date(at('00:00', 1)).toISOString());
    expect(r.end_at).toBe(new Date(at('00:00', 2)).toISOString());
  });
});

describe('Outlook sync (read-only)', () => {
  it('events from every Outlook calendar block time; a new meeting moves clashing work', async () => {
    const { ms, deps, repo, setNow } = setup();
    await connectMicrosoftAccount(repo, deps);
    const acct = ms.accounts.get('me@company.com')!;
    acct.calendars[0]!.events.push(ev('standup', at('09:00'), at('09:30')));
    acct.calendars[1]!.events.push(ev('review', at('14:00'), at('15:00'), { showAs: 'tentative' }));

    const r1 = await syncAllCalendars(repo, { microsoft: deps }, at('08:00'));
    expect(r1.synced).toEqual([{ provider: 'microsoft', email: 'me@company.com' }]);
    expect(r1.writeBack).toBeNull(); // nothing is ever written to Outlook
    expect(repo.events.map((e) => e.provider_event_id).sort()).toEqual(['cal-main::standup', 'cal-team::review']);
    expect(repo.accounts[0]!.last_synced_at).toBe(new Date(at('08:00')).toISOString());

    // Plan a 2h task, then a meeting appears on top of it in Outlook → the block moves.
    await repo.updateProfile({ settings: {} });
    await repo.insertTask({ title: 'Report', category: 'work', est_minutes: 120, remaining_minutes: 120, deadline_at: null, priority: 2, preferred_time: null, splittable: false, min_chunk_minutes: 120 });
    await replan(repo, at('08:00'));
    const before = repo.blocks.find((b) => b.status === 'planned')!;
    acct.calendars[0]!.events.push(ev('client', Date.parse(before.start_at), Date.parse(before.end_at)));
    setNow(at('08:15'));
    const r2 = await syncAllCalendars(repo, { microsoft: deps }, at('08:15'));
    expect(r2.replanned).toBe(true);
    const after = repo.blocks.filter((b) => b.status === 'planned');
    expect(after.every((b) => Date.parse(b.end_at) <= Date.parse(before.start_at) || Date.parse(b.start_at) >= Date.parse(before.end_at))).toBe(true);
    expect(ms.requests.some((r) => r.method !== 'GET' && !r.url.endsWith('/token'))).toBe(false);
  });

  it('removed events are deleted; titles respect the privacy switch', async () => {
    const { ms, deps, repo } = setup();
    await connectMicrosoftAccount(repo, deps);
    const cal = ms.accounts.get('me@company.com')!.calendars[0]!;
    cal.events.push(ev('a', at('10:00'), at('11:00')));
    await repo.updateProfile({ settings: { sendEventTitles: false } });
    await syncAllCalendars(repo, { microsoft: deps }, at('08:00'));
    expect(repo.events[0]!.title).toBeNull();
    cal.events = [];
    await syncAllCalendars(repo, { microsoft: deps }, at('08:05'));
    expect(repo.events).toHaveLength(0);
  });

  it('reports an Outlook account that needs reconnecting; skips providers that are not configured', async () => {
    const { ms, deps, repo, setNow } = setup();
    await connectMicrosoftAccount(repo, deps);
    setNow(at('10:00', 2));
    ms.refreshWorks = false;
    ms.silentWorks = false;
    const r = await syncAllCalendars(repo, { microsoft: deps }, at('10:00', 2));
    expect(r.reconnect).toEqual([{ provider: 'microsoft', email: 'me@company.com' }]);
    const none = await syncAllCalendars(repo, { microsoft: null }, at('10:00', 2));
    expect(none.synced).toEqual([]);
    expect(none.reconnect).toEqual([]);
  });
});

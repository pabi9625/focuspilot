import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import type { StorageArea } from '../llm';
import { replan } from '../planning/replan';
import { addLocalDays, parseHHMM, zonedToUtc } from '../time';
import {
  buildGoogleAuthUrl,
  calendarsToRead,
  CALENDAR_TOKENS_KEY,
  connectGoogleAccount,
  disconnectAccount,
  getAccessToken,
  GOOGLE_SCOPES,
  makePrimary,
  mapGoogleEvent,
  missingScopes,
  NeedsReconnectError,
  parseGoogleRedirect,
  syncAllGoogle,
  type GoogleDeps,
  type GoogleEvent,
} from './index';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (hhmm: string, d = 0) => zonedToUtc(addLocalDays(MON, d), parseHHMM(hhmm), TZ);
const iso = (ms: number) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Fake Google: OAuth launcher + Calendar REST API, multi-account.
// ---------------------------------------------------------------------------
type Cal = { id: string; summary: string; description?: string; selected?: boolean; events: GoogleEvent[] };

class FakeGoogle {
  accounts = new Map<string, { calendars: Cal[] }>();
  /** token → email */
  tokens = new Map<string, string>();
  writes: { method: string; calendarId: string }[] = [];
  nextAccount = 'me@gmail.com';
  grantScopes = GOOGLE_SCOPES.join(' ');
  silentWorks = true;
  launches: { url: string; interactive: boolean }[] = [];
  counter = 0;

  addAccount(email: string, calendars: Cal[]) {
    this.accounts.set(email, { calendars });
  }

  launch = async (url: string, interactive: boolean) => {
    this.launches.push({ url, interactive });
    const u = new URL(url);
    const hint = u.searchParams.get('login_hint');
    if (!interactive && (!this.silentWorks || !hint)) throw new Error('interaction_required');
    const email = hint ?? this.nextAccount;
    const token = `tok-${++this.counter}`;
    this.tokens.set(token, email);
    const state = u.searchParams.get('state')!;
    return `${u.searchParams.get('redirect_uri')}#access_token=${token}&expires_in=3600&state=${state}&scope=${encodeURIComponent(this.grantScopes)}`;
  };

  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    const email = this.tokens.get(auth);
    const json = (body: unknown, status = 200) =>
      new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (!email) return json({ error: { message: 'invalid token' } }, 401);
    const acct = this.accounts.get(email)!;
    if (url.pathname === '/oauth2/v3/userinfo') return json({ email });
    if (url.pathname === '/calendar/v3/users/me/calendarList') {
      return json({ items: acct.calendars.map(({ events: _e, ...c }) => ({ ...c, accessRole: 'owner' })) });
    }
    if (url.pathname === '/calendar/v3/calendars' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { summary: string; description: string };
      const cal: Cal = { id: `fp-${++this.counter}@group.calendar.google.com`, summary: body.summary, description: body.description, events: [] };
      acct.calendars.push(cal);
      this.writes.push({ method: 'CREATE_CALENDAR', calendarId: cal.id });
      return json(cal);
    }
    const m = /^\/calendar\/v3\/calendars\/([^/]+)(?:\/events(?:\/([^/]+))?)?$/.exec(url.pathname);
    if (!m) return json({ error: { message: 'not found' } }, 404);
    const calId = decodeURIComponent(m[1]!);
    const cal = acct.calendars.find((c) => c.id === calId);
    if (!cal) return json({ error: { message: 'calendar not found' } }, 404);
    if (!url.pathname.includes('/events')) return json({ id: cal.id, summary: cal.summary, description: cal.description });
    const eventId = m[2] ? decodeURIComponent(m[2]) : null;
    if (method === 'GET') {
      const min = Date.parse(url.searchParams.get('timeMin')!);
      const max = Date.parse(url.searchParams.get('timeMax')!);
      const inRange = cal.events.filter((e) => {
        const s = Date.parse(e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`);
        const en = Date.parse(e.end?.dateTime ?? `${e.end?.date}T00:00:00Z`);
        return s < max && en > min;
      });
      return json({ items: inRange });
    }
    this.writes.push({ method, calendarId: calId });
    if (method === 'POST') {
      const ev = { ...(JSON.parse(String(init?.body)) as object), id: `ev-${++this.counter}` } as GoogleEvent;
      cal.events.push(ev);
      return json(ev);
    }
    const idx = cal.events.findIndex((e) => e.id === eventId);
    if (idx < 0) return json({ error: { message: 'gone' } }, 404);
    if (method === 'PATCH') {
      cal.events[idx] = { ...cal.events[idx]!, ...(JSON.parse(String(init?.body)) as object) } as GoogleEvent;
      return json(cal.events[idx]);
    }
    cal.events.splice(idx, 1);
    return json(null, 204);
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
  const google = new FakeGoogle();
  const storage = memoryStorage();
  const deps: GoogleDeps = {
    clientId: 'client-123.apps.googleusercontent.com',
    redirectUri: 'https://jnmpcjgandcdbjbeoflimgeiblcmpehb.chromiumapp.org/',
    launch: google.launch,
    storage: () => storage,
    fetchFn: google.fetch,
    now: () => clock,
    randomState: () => `state-${google.counter}`,
  };
  const repo = new MemoryRepo(() => clock);
  return { google, storage, deps, repo, setNow: (ms: number) => (clock = ms) };
}

const timed = (id: string, start: number, end: number, extra: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id,
  summary: `Event ${id}`,
  start: { dateTime: iso(start) },
  end: { dateTime: iso(end) },
  ...extra,
});

// ---------------------------------------------------------------------------
describe('Google OAuth helpers', () => {
  it('builds the token-flow URL with the chromiumapp.org redirect and needed scopes', () => {
    const url = new URL(
      buildGoogleAuthUrl({ clientId: 'c', redirectUri: 'https://x.chromiumapp.org/', state: 's', loginHint: 'a@b.c', prompt: 'none' }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('scope')).toContain('calendar.app.created');
    expect(url.searchParams.get('scope')).toContain('calendar.readonly');
    expect(url.searchParams.get('login_hint')).toBe('a@b.c');
    expect(url.searchParams.get('prompt')).toBe('none');
  });

  it('parses the redirect and rejects errors / wrong state', () => {
    const ok = parseGoogleRedirect('https://x.chromiumapp.org/#access_token=T&expires_in=100&state=s&scope=a%20b', 's', 1000);
    expect(ok).toEqual({ ok: true, accessToken: 'T', expiresAt: 101_000, scope: 'a b' });
    expect(parseGoogleRedirect('https://x/#error=access_denied&state=s', 's', 0)).toEqual({ ok: false, error: 'access_denied' });
    expect(parseGoogleRedirect('https://x/#access_token=T&state=evil', 's', 0)).toEqual({ ok: false, error: 'state_mismatch' });
    expect(parseGoogleRedirect('https://x/?state=s', 's', 0)).toEqual({ ok: false, error: 'no_token' });
    expect(missingScopes('openid email https://www.googleapis.com/auth/calendar.readonly')).toEqual([
      'https://www.googleapis.com/auth/calendar.app.created',
    ]);
  });
});

describe('mapping Google events', () => {
  it('maps timed, free, all-day, cancelled, declined and working-location events', () => {
    const m = (e: GoogleEvent, titles = true) => mapGoogleEvent(e, 'cal', 'acc', TZ, titles);
    expect(m(timed('a', at('09:00'), at('10:00')))).toMatchObject({ provider_event_id: 'cal::a', is_busy: true, is_all_day: false, title: 'Event a' });
    expect(m(timed('b', at('09:00'), at('10:00'), { transparency: 'transparent' }))?.is_busy).toBe(false);
    const allDay = m({ id: 'c', summary: 'Birthday', start: { date: '2026-11-16' }, end: { date: '2026-11-17' } });
    expect(allDay).toMatchObject({ is_all_day: true, is_busy: false, start_at: iso(at('00:00')), end_at: iso(at('00:00', 1)) });
    expect(m(timed('d', 0, 1, { status: 'cancelled' }))).toBeNull();
    expect(m(timed('e', 0, 1, { attendees: [{ self: true, responseStatus: 'declined' }] }))).toBeNull();
    expect(m(timed('f', 0, 1, { eventType: 'workingLocation' }))).toBeNull();
    expect(m({ id: 'g' })).toBeNull();
    expect(m(timed('h', at('09:00'), at('10:00')), false)?.title).toBeNull(); // FR9.2
  });

  it('never reads the FocusPilot calendar or hidden calendars as busy time', () => {
    const list = [
      { id: 'primary@x', selected: true },
      { id: 'fp-1', description: 'Created by FocusPilot. AI-planned work blocks.' },
      { id: 'fp-old' },
      { id: 'hidden', selected: false },
    ];
    expect(calendarsToRead(list, ['fp-old']).map((c) => c.id)).toEqual(['primary@x']);
  });
});

describe('connecting accounts and tokens', () => {
  it('connects multiple accounts; first is primary; tokens only in chrome.storage.local', async () => {
    const { google, storage, deps, repo } = setup();
    google.addAccount('me@gmail.com', [{ id: 'me@gmail.com', summary: 'Me', events: [] }]);
    google.addAccount('uni@school.edu', [{ id: 'uni@school.edu', summary: 'Uni', events: [] }]);

    const a = await connectGoogleAccount(repo, deps);
    google.nextAccount = 'uni@school.edu';
    const b = await connectGoogleAccount(repo, deps);
    expect(a).toMatchObject({ email: 'me@gmail.com', is_primary: true, provider: 'google' });
    expect(b).toMatchObject({ email: 'uni@school.edu', is_primary: false });
    expect(google.launches[0]!.interactive).toBe(true);
    expect(new URL(google.launches[0]!.url).searchParams.get('prompt')).toBe('select_account');

    const stored = storage.data[CALENDAR_TOKENS_KEY] as Record<string, { accessToken: string }>;
    expect(Object.keys(stored).sort()).toEqual(['me@gmail.com', 'uni@school.edu']);
    // No token anywhere in the DB rows.
    expect(JSON.stringify(repo.accounts)).not.toMatch(/tok-/);

    await makePrimary(repo, b);
    expect(repo.accounts.find((x) => x.email === 'uni@school.edu')?.is_primary).toBe(true);
    expect(repo.accounts.find((x) => x.email === 'me@gmail.com')?.is_primary).toBe(false);

    await disconnectAccount(repo, deps, repo.accounts.find((x) => x.email === 'uni@school.edu')!);
    expect(repo.accounts.map((x) => [x.email, x.is_primary])).toEqual([['me@gmail.com', true]]);
    expect(Object.keys(storage.data[CALENDAR_TOKENS_KEY] as object)).toEqual(['me@gmail.com']);
  });

  it('rejects a consent without calendar scopes, and a cancelled sign-in', async () => {
    const { google, deps, repo } = setup();
    google.addAccount('me@gmail.com', [{ id: 'me@gmail.com', summary: 'Me', events: [] }]);
    google.grantScopes = 'openid email';
    await expect(connectGoogleAccount(repo, deps)).rejects.toThrow(/allow calendar access/);
    await expect(connectGoogleAccount(repo, { ...deps, launch: async () => undefined })).rejects.toThrow(/cancelled/);
  });

  it('reuses a valid token, renews silently when expired, asks to reconnect when that fails', async () => {
    const { google, deps, repo, setNow } = setup();
    google.addAccount('me@gmail.com', [{ id: 'me@gmail.com', summary: 'Me', events: [] }]);
    await connectGoogleAccount(repo, deps);
    const first = await getAccessToken(deps, 'me@gmail.com');
    expect(await getAccessToken(deps, 'me@gmail.com')).toBe(first);

    setNow(at('10:00'));
    const renewed = await getAccessToken(deps, 'me@gmail.com');
    expect(renewed).not.toBe(first);
    const silent = google.launches.at(-1)!;
    expect(silent.interactive).toBe(false);
    expect(new URL(silent.url).searchParams.get('prompt')).toBe('none');
    expect(new URL(silent.url).searchParams.get('login_hint')).toBe('me@gmail.com');

    setNow(at('12:00'));
    google.silentWorks = false;
    await expect(getAccessToken(deps, 'me@gmail.com')).rejects.toBeInstanceOf(NeedsReconnectError);
  });
});

describe('sync and write-back', () => {
  async function connected() {
    const ctx = setup();
    const { google, deps, repo } = ctx;
    google.addAccount('me@gmail.com', [
      { id: 'me@gmail.com', summary: 'Me', events: [timed('standup', at('08:00'), at('09:00'))] },
    ]);
    google.addAccount('uni@school.edu', [
      { id: 'uni@school.edu', summary: 'Uni', events: [timed('lecture', at('10:00'), at('12:00'))] },
      { id: 'holidays', summary: 'Holidays', events: [{ id: 'h', summary: 'Holiday', start: { date: '2026-11-17' }, end: { date: '2026-11-18' } }] },
    ]);
    await connectGoogleAccount(repo, deps);
    google.nextAccount = 'uni@school.edu';
    await connectGoogleAccount(repo, deps);
    await repo.replaceRules(['off'], [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })));
    await repo.insertTask({
      title: 'AWS course',
      category: 'learning',
      est_minutes: 120,
      remaining_minutes: 120,
      deadline_at: null,
      priority: 3,
      preferred_time: null,
      splittable: false,
      min_chunk_minutes: 30,
    });
    return ctx;
  }

  it('events from 2 accounts block time; AI blocks go only to the FocusPilot calendar', async () => {
    const { google, deps, repo } = await connected();
    const report = await syncAllGoogle(repo, deps, at('08:00'));
    expect(report.synced.map((x) => x.email).sort()).toEqual(['me@gmail.com', 'uni@school.edu']);
    expect(repo.events.filter((e) => e.is_busy)).toHaveLength(2);
    expect(repo.events.find((e) => e.is_all_day)?.is_busy).toBe(false);
    expect(repo.accounts.every((a) => a.last_synced_at)).toBe(true);

    // Plan around both accounts' events.
    await replan(repo, at('08:00'));
    const block = repo.blocks[0]!;
    expect(Date.parse(block.start_at)).toBeGreaterThanOrEqual(at('12:10')); // 2h non-splittable after the lecture

    const r2 = await syncAllGoogle(repo, deps, at('08:01'));
    expect(r2.writeBack).toEqual({ inserted: 1, updated: 0, deleted: 0 });
    const primary = repo.accounts.find((a) => a.is_primary)!;
    expect(primary.focuspilot_calendar_id).toMatch(/^fp-/);
    const fpCal = google.accounts.get('me@gmail.com')!.calendars.find((c) => c.id === primary.focuspilot_calendar_id)!;
    expect(fpCal.events).toHaveLength(1);
    expect(fpCal.events[0]).toMatchObject({ summary: 'AWS course', extendedProperties: { private: { focuspilotBlockId: block.id } } });
    expect(repo.blocks[0]!.google_event_id).toBe(fpCal.events[0]!.id);
    // Every write went to the FocusPilot calendar (or created it) — never another calendar.
    expect(google.writes.every((w) => w.calendarId === primary.focuspilot_calendar_id)).toBe(true);
    // Our own events are never read back as busy time.
    expect(repo.events.some((e) => e.provider_event_id.startsWith('fp-'))).toBe(false);

    // Idempotent.
    expect((await syncAllGoogle(repo, deps, at('08:02'))).writeBack).toEqual({ inserted: 0, updated: 0, deleted: 0 });

    // Done → patched with ✓; skipped → removed from Google.
    await repo.updateBlock(block.id, { status: 'done' });
    expect((await syncAllGoogle(repo, deps, at('08:03'))).writeBack).toEqual({ inserted: 0, updated: 1, deleted: 0 });
    expect(fpCal.events[0]!.summary).toBe('✓ AWS course');
    await repo.updateBlock(block.id, { status: 'skipped' });
    expect((await syncAllGoogle(repo, deps, at('08:04'))).writeBack).toEqual({ inserted: 0, updated: 0, deleted: 1 });
    expect(fpCal.events).toHaveLength(0);
  });

  it('a new meeting over an AI block triggers a re-plan; removed events are deleted', async () => {
    const { google, deps, repo } = await connected();
    await syncAllGoogle(repo, deps, at('08:00'));
    await replan(repo, at('08:00'));
    const block = repo.blocks[0]!;
    // Add a meeting right on top of the planned block in the second account.
    google.accounts.get('uni@school.edu')!.calendars[0]!.events.push(timed('clash', Date.parse(block.start_at), Date.parse(block.end_at)));
    const r = await syncAllGoogle(repo, deps, at('08:10'));
    expect(r.replanned).toBe(true);
    expect(repo.blocks.find((b) => b.id === block.id)).toBeUndefined();
    expect(Date.parse(repo.blocks[0]!.start_at)).toBeGreaterThanOrEqual(Date.parse(block.end_at));

    google.accounts.get('me@gmail.com')!.calendars[0]!.events = [];
    await syncAllGoogle(repo, deps, at('08:20'));
    expect(repo.events.some((e) => e.provider_event_id.endsWith('::standup'))).toBe(false);
  });

  it('reports accounts that need reconnecting instead of failing the whole sync', async () => {
    const { google, deps, repo, setNow } = await connected();
    setNow(at('11:00'));
    google.silentWorks = false;
    const r = await syncAllGoogle(repo, deps, at('11:00'));
    expect(r.reconnect.map((x) => x.email).sort()).toEqual(['me@gmail.com', 'uni@school.edu']);
    expect(r.writeBack).toBeNull();
  });

  it('recreates the FocusPilot calendar if the user deleted it', async () => {
    const { google, deps, repo } = await connected();
    await syncAllGoogle(repo, deps, at('08:00'));
    const firstId = repo.accounts.find((a) => a.is_primary)!.focuspilot_calendar_id;
    const me = google.accounts.get('me@gmail.com')!;
    me.calendars = me.calendars.filter((c) => c.id !== firstId);
    await syncAllGoogle(repo, deps, at('08:05'));
    const secondId = repo.accounts.find((a) => a.is_primary)!.focuspilot_calendar_id;
    expect(secondId).not.toBe(firstId);
    expect(me.calendars.some((c) => c.id === secondId)).toBe(true);
  });
});

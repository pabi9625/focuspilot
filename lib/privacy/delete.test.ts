import { describe, expect, it } from 'vitest';
import { CALENDAR_TOKENS_KEY, type GoogleDeps } from '../calendars/google';
import { FOCUSPILOT_CALENDAR_MARKER } from '../calendars/google-api';
import { MemoryRepo } from '../db/memory-repo';
import type { StorageArea } from '../llm';
import { deleteAllMyData } from './delete';

const NOW = Date.parse('2026-11-16T03:00:00Z');

function storage(): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in data).map((x) => [x, data[x]])),
    set: async (items) => void Object.assign(data, items),
    remove: async () => undefined,
  };
}

async function setup(description: string, calendarExists = true) {
  const repo = new MemoryRepo(() => NOW);
  const acct = await repo.upsertCalendarAccount({ provider: 'google', email: 'me@gmail.com', is_primary: true });
  await repo.updateCalendarAccount(acct.id, { focuspilot_calendar_id: 'fp-cal' });
  await repo.insertMemory({ category: 'focus', fact: 'Mornings' });
  const store = storage();
  store.data[CALENDAR_TOKENS_KEY] = { 'me@gmail.com': { accessToken: 'tok', expiresAt: NOW + 3_600_000 } };
  const calls: string[] = [];
  const google: GoogleDeps = {
    clientId: 'cid',
    redirectUri: 'https://x.chromiumapp.org/',
    launch: async () => undefined,
    storage: () => store,
    now: () => NOW,
    fetchFn: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${String(url).replace('https://www.googleapis.com/calendar/v3', '')}`);
      if (!calendarExists) return new Response(JSON.stringify({ error: { message: 'gone' } }), { status: 404 });
      if (method === 'GET') return new Response(JSON.stringify({ id: 'fp-cal', description }), { status: 200 });
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  };
  const order: string[] = [];
  const deps = {
    repo,
    google,
    clearStorage: async () => void order.push('storage'),
    clearKV: async () => void order.push('kv'),
    signOut: async () => void order.push('signout'),
  };
  return { repo, deps, calls, order };
}

describe('Delete all my data (FR9.4)', () => {
  it('removes the FocusPilot calendar, deletes the account, then wipes the device', async () => {
    const { repo, deps, calls, order } = await setup(`${FOCUSPILOT_CALENDAR_MARKER}. AI-planned work blocks.`);
    const r = await deleteAllMyData(deps);
    expect(r).toEqual({ calendarRemoved: true, calendarNote: null });
    expect(calls).toEqual(['GET /calendars/fp-cal', 'DELETE /calendars/fp-cal']);
    expect(repo.deleted).toBe(true);
    expect(repo.memory).toEqual([]);
    expect(order).toEqual(['signout', 'kv', 'storage']);
  });

  it('never deletes a calendar FocusPilot did not create — but still deletes the data', async () => {
    const { repo, deps, calls } = await setup('My personal calendar');
    const r = await deleteAllMyData(deps);
    expect(calls).toEqual(['GET /calendars/fp-cal']);
    expect(r.calendarRemoved).toBe(false);
    expect(r.calendarNote).toMatch(/could not be removed/);
    expect(repo.deleted).toBe(true);
  });

  it('works when the calendar is already gone or Google is not configured', async () => {
    const gone = await setup('', false);
    expect((await deleteAllMyData(gone.deps)).calendarNote).toBeNull();
    const noGoogle = await setup('');
    expect(await deleteAllMyData({ ...noGoogle.deps, google: null })).toEqual({ calendarRemoved: false, calendarNote: null });
    expect(noGoogle.calls).toEqual([]);
  });

  it('keeps local data if the server delete fails (so nothing is half-deleted silently)', async () => {
    const { repo, deps, order } = await setup(FOCUSPILOT_CALENDAR_MARKER);
    repo.deleteMyAccount = async () => {
      throw new Error('Could not delete your data: network');
    };
    await expect(deleteAllMyData(deps)).rejects.toThrow(/network/);
    expect(order).toEqual([]);
  });
});

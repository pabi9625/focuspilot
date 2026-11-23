import type { NewExternalEvent, Repo } from '../db/repo';
import type { CalendarAccountRow, ScheduleBlockRow } from '../db/schema';
import { withLock } from '../planning/lock';
import { parseSettings } from '../planning/settings';
import { DAY, parseDateTime, startOfLocalDay } from '../time';
import {
  FOCUSPILOT_CALENDAR_MARKER,
  FocusPilotCalendar,
  type EventInput,
  type GoogleCalendarApi,
  type GoogleCalendarEntry,
  type GoogleEvent,
} from './google-api';

/** Sync window: from yesterday to two weeks ahead (scheduler horizon + calendar view). */
export function syncWindow(now: number, tz: string): { start: number; end: number } {
  return { start: startOfLocalDay(now, tz) - DAY, end: now + 15 * DAY };
}

/** Calendars whose events count as busy: shown in Google, and never our own FocusPilot calendar. */
export function calendarsToRead(list: GoogleCalendarEntry[], focuspilotIds: string[]): GoogleCalendarEntry[] {
  return list.filter(
    (c) =>
      c.selected !== false &&
      !focuspilotIds.includes(c.id) &&
      !(c.description ?? '').includes(FOCUSPILOT_CALENDAR_MARKER) &&
      c.accessRole !== 'none',
  );
}

/** Google event → external_events row (FR1.3). null = ignore (cancelled, declined, working location). */
export function mapGoogleEvent(
  e: GoogleEvent,
  calendarId: string,
  accountId: string,
  tz: string,
  storeTitles: boolean,
): NewExternalEvent | null {
  if (e.status === 'cancelled' || e.eventType === 'workingLocation') return null;
  if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return null;
  const allDay = !!e.start?.date && !e.start.dateTime;
  let start: number;
  let end: number;
  if (allDay) {
    start = parseDateTime(e.start!.date!, tz).ms;
    end = e.end?.date ? parseDateTime(e.end.date, tz).ms : start + DAY;
  } else if (e.start?.dateTime && e.end?.dateTime) {
    start = Date.parse(e.start.dateTime);
    end = Date.parse(e.end.dateTime);
  } else return null;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return {
    account_id: accountId,
    provider_event_id: `${calendarId}::${e.id}`,
    // FR9.2: store no titles when the user turned "Send event titles to AI" off.
    title: storeTitles ? (e.summary?.slice(0, 200) ?? null) : null,
    start_at: new Date(start).toISOString(),
    end_at: new Date(Math.max(end, start)).toISOString(),
    is_all_day: allDay,
    // All-day items (birthdays, holidays) and "free" events don't block time.
    is_busy: !allDay && e.transparency !== 'transparent',
  };
}

const busyKey = (rows: { start_at: string; end_at: string; is_busy: boolean }[]) =>
  rows
    .filter((r) => r.is_busy)
    .map((r) => `${Date.parse(r.start_at)}-${Date.parse(r.end_at)}`)
    .sort()
    .join('|');

/**
 * Read one account's calendars into external_events: upsert what's there, delete what's gone.
 * Returns whether busy time changed (→ re-plan, FR3.3).
 */
export async function syncGoogleAccount(
  repo: Repo,
  api: GoogleCalendarApi,
  account: CalendarAccountRow,
  allAccounts: CalendarAccountRow[],
  now: number,
): Promise<{ busyChanged: boolean; events: number }> {
  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const settings = parseSettings(profile.settings);
  const window = syncWindow(now, tz);
  const range = { from: new Date(window.start).toISOString(), to: new Date(window.end).toISOString() };

  const focuspilotIds = allAccounts.map((a) => a.focuspilot_calendar_id).filter((x): x is string => !!x);
  const calendars = calendarsToRead(await api.listCalendars(), focuspilotIds);
  const rows: NewExternalEvent[] = [];
  for (const cal of calendars) {
    for (const e of await api.listEvents(cal.id, range.from, range.to)) {
      const row = mapGoogleEvent(e, cal.id, account.id, tz, settings.sendEventTitles);
      if (row) rows.push(row);
    }
  }

  return storeAccountEvents(repo, account, rows, range, now);
}

/**
 * Replace one account's synced events in the window (any provider): upsert what's there, delete what's
 * gone, stamp last_synced_at. Returns whether busy time changed (→ re-plan, FR3.3).
 */
export async function storeAccountEvents(
  repo: Repo,
  account: CalendarAccountRow,
  rows: NewExternalEvent[],
  range: { from: string; to: string },
  now: number,
): Promise<{ busyChanged: boolean; events: number }> {
  const existing = (await repo.listExternalEvents(range)).filter((e) => e.account_id === account.id);
  const before = busyKey(existing);
  await repo.upsertExternalEvents(rows);
  const keep = new Set(rows.map((r) => r.provider_event_id));
  await repo.deleteExternalEvents(existing.filter((e) => !keep.has(e.provider_event_id)).map((e) => e.id));
  await repo.updateCalendarAccount(account.id, { last_synced_at: new Date(now).toISOString() });
  return { busyChanged: before !== busyKey(rows), events: rows.length };
}

// ---------------------------------------------------------------------------
// Write-back: AI blocks → the dedicated FocusPilot calendar (FR1.4)
// ---------------------------------------------------------------------------
export const BLOCK_ID_PROP = 'focuspilotBlockId';
const PREFIX: Partial<Record<ScheduleBlockRow['status'], string>> = { done: '✓ ', partial: '◐ ', active: '● ' };
/** Skipped / missed / moved blocks are removed from Google (the work was re-planned elsewhere). */
const MIRRORED = new Set<ScheduleBlockRow['status']>(['planned', 'active', 'done', 'partial']);

export function eventForBlock(block: ScheduleBlockRow, title: string): EventInput {
  return {
    summary: `${PREFIX[block.status] ?? ''}${title}`,
    description: [...block.reasons.map((r) => `• ${r}`), '', 'Planned by FocusPilot'].join('\n').trim(),
    start: { dateTime: new Date(Date.parse(block.start_at)).toISOString() },
    end: { dateTime: new Date(Date.parse(block.end_at)).toISOString() },
    transparency: 'opaque',
    extendedProperties: { private: { [BLOCK_ID_PROP]: block.id } },
  };
}

function differs(e: GoogleEvent, want: EventInput): boolean {
  const same = (a?: string, b?: string) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);
  return (
    e.summary !== want.summary ||
    (e.description ?? '') !== want.description ||
    !same(e.start?.dateTime, want.start.dateTime) ||
    !same(e.end?.dateTime, want.end.dateTime)
  );
}

/** Create the FocusPilot calendar in the primary account if needed; returns its id. */
export async function ensureFocusPilotCalendar(repo: Repo, api: GoogleCalendarApi, account: CalendarAccountRow): Promise<string> {
  if (account.focuspilot_calendar_id && (await api.getCalendar(account.focuspilot_calendar_id))) {
    return account.focuspilot_calendar_id;
  }
  const tz = (await repo.getProfile()).timezone;
  const created = await api.createCalendar('FocusPilot', `${FOCUSPILOT_CALENDAR_MARKER}. AI-planned work blocks.`, tz);
  await repo.updateCalendarAccount(account.id, { focuspilot_calendar_id: created.id });
  return created.id;
}

/**
 * Reconcile blocks in the sync window with events in the FocusPilot calendar (idempotent):
 * insert missing, patch changed, delete events whose block is gone or no longer shown.
 */
export async function writeBackBlocks(
  repo: Repo,
  calendar: FocusPilotCalendar,
  now: number,
): Promise<{ inserted: number; updated: number; deleted: number }> {
  // Serialized so two syncs can't both insert an event for the same block.
  return withLock('writeback', () => writeBackUnlocked(repo, calendar, now));
}

async function writeBackUnlocked(
  repo: Repo,
  calendar: FocusPilotCalendar,
  now: number,
): Promise<{ inserted: number; updated: number; deleted: number }> {
  const tz = (await repo.getProfile()).timezone;
  const window = syncWindow(now, tz);
  const range = { from: new Date(window.start).toISOString(), to: new Date(window.end).toISOString() };
  const [blocks, tasks, events] = await Promise.all([repo.listBlocks(range), repo.listTasks(), calendar.list(range.from, range.to)]);
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const wanted = new Map(blocks.filter((b) => MIRRORED.has(b.status)).map((b) => [b.id, b]));

  let inserted = 0;
  let updated = 0;
  let deleted = 0;
  const seen = new Set<string>();
  for (const e of events) {
    const blockId = e.extendedProperties?.private?.[BLOCK_ID_PROP];
    const block = blockId ? wanted.get(blockId) : undefined;
    if (!block || seen.has(block.id)) {
      await calendar.delete(e.id);
      deleted++;
      continue;
    }
    seen.add(block.id);
    const want = eventForBlock(block, titles.get(block.task_id) ?? 'Focus block');
    if (differs(e, want)) {
      await calendar.patch(e.id, want);
      updated++;
    }
    if (block.google_event_id !== e.id) await repo.updateBlock(block.id, { google_event_id: e.id });
  }
  for (const block of wanted.values()) {
    if (seen.has(block.id)) continue;
    const created = await calendar.insert(eventForBlock(block, titles.get(block.task_id) ?? 'Focus block'));
    await repo.updateBlock(block.id, { google_event_id: created.id });
    inserted++;
  }
  return { inserted, updated, deleted };
}

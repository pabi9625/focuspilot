import type { BlockStatus } from '../scheduler';
import { localDateKey, localDateOf, localParts, MINUTE, type Interval } from '../time';

/**
 * Pure check-in engine (FR4, FR6.3). Called by the 1-minute alarm with a snapshot of local state;
 * returns the actions that are due. No I/O, so it is safe to run again after the worker is killed:
 * the executor records every action before acting, and slots are unique per (block, slotAt).
 */

export type EngineBlock = {
  id: string;
  title: string;
  start: number;
  end: number;
  status: BlockStatus;
};

export type SlotRecord = {
  blockId: string;
  slotAt: number;
  askedAt: number | null;
  answeredAt: number | null;
  followupAt: number | null;
};

export type EngineState = {
  now: number;
  timezone: string;
  blocks: EngineBlock[];
  slots: SlotRecord[];
  intervalMinutes: number;
  noResponseMinutes: number;
  /** Sleep / `off` rule intervals around now. */
  offTime: Interval[];
  /** Protected free time around now. */
  protectedTime: Interval[];
  mode: 'on' | 'off';
  offUntil: number | null;
  lastTickAt: number | null;
  lastActivityAt: number | null;
  /** Local date key of the last "going offline?" prompt, and when it was snoozed until. */
  offlinePromptDay: string | null;
  offlineSnoozedUntil: number | null;
  /** Last catch-up shown (so only one per browser restart, FR4.8). */
  catchupShownAt: number | null;
  /** Local date key of the last start-of-day re-plan. */
  lastStartOfDay: string | null;
};

export type Slot = { blockId: string; slotAt: number; final: boolean };

export type EngineAction =
  | ({ type: 'ask' } & Slot)
  | ({ type: 'followup' } & Slot)
  /** Final slot ignored twice → mark the block missed and re-plan its work. */
  | { type: 'missed_block'; blockId: string; slotAt: number }
  | { type: 'catchup'; missed: Slot[] }
  | { type: 'ask_offline'; reason: 'bedtime' | 'idle' }
  | { type: 'mode_on' }
  | { type: 'start_of_day' };

/** Browser closed / worker asleep for longer than this → catch-up instead of a burst (FR4.8). */
export const GAP_MS = 5 * MINUTE;
const BEDTIME_LEAD_MS = 30 * MINUTE;
const IDLE_MS = 60 * MINUTE;
const EVENING_HOUR = 20;

const OPEN: BlockStatus[] = ['planned', 'active'];

/** Check-in times for a block: every `interval` after the start, plus a final one at the end (FR4.4). */
export function slotsFor(block: Pick<EngineBlock, 'id' | 'start' | 'end'>, intervalMinutes: number): Slot[] {
  const out: Slot[] = [];
  const step = intervalMinutes * MINUTE;
  for (let t = block.start + step; t < block.end; t += step) out.push({ blockId: block.id, slotAt: t, final: false });
  out.push({ blockId: block.id, slotAt: block.end, final: true });
  return out;
}

const within = (t: number, list: Interval[]) => list.some((i) => t >= i.start && t < i.end);

export function isQuiet(state: Pick<EngineState, 'offTime' | 'protectedTime'>, t: number): boolean {
  return within(t, state.offTime) || within(t, state.protectedTime);
}

export function dueActions(state: EngineState): EngineAction[] {
  const { now } = state;
  const actions: EngineAction[] = [];
  const window = state.noResponseMinutes * MINUTE;

  // ---- On/off mode (FR6) -------------------------------------------------
  let mode = state.mode;
  if (mode === 'off' && state.offUntil !== null && state.offUntil <= now) {
    actions.push({ type: 'mode_on' });
    mode = 'on';
  }
  if (mode === 'off') return actions; // never ping during off time

  const quietNow = isQuiet(state, now);
  const todayKey = localDateKey(localDateOf(now, state.timezone));

  // ---- Start of day: first tick after waking on a new local day (FR3.3) ---
  if (!quietNow && state.lastStartOfDay !== todayKey && localParts(now, state.timezone).hour >= 4) {
    actions.push({ type: 'start_of_day' });
  }

  // ---- Catch-up after the browser was closed (FR4.8) ----------------------
  const gap = state.lastTickAt !== null && now - state.lastTickAt > GAP_MS;
  const recordFor = (s: Slot) => state.slots.find((r) => r.blockId === s.blockId && r.slotAt === s.slotAt);
  const missed: Slot[] = [];

  for (const block of state.blocks) {
    if (!OPEN.includes(block.status)) continue;
    const slots = slotsFor(block, state.intervalMinutes);

    // Asked but unanswered → one follow-up, then (final slot) mark missed.
    for (const s of slots) {
      const r = recordFor(s);
      if (!r || r.askedAt === null || r.answeredAt !== null) continue;
      if (r.followupAt === null && now >= r.askedAt + window) {
        if (!quietNow) actions.push({ type: 'followup', ...s });
      } else if (s.final && r.followupAt !== null && now >= r.followupAt + window) {
        actions.push({ type: 'missed_block', blockId: block.id, slotAt: s.slotAt });
      }
    }

    // Never-asked slots that are due.
    const unasked = slots.filter((s) => s.slotAt <= now && !recordFor(s) && !isQuiet(state, s.slotAt));
    if (!unasked.length) continue;
    const fresh = unasked.filter((s) => now - s.slotAt < window);
    const stale = unasked.filter((s) => now - s.slotAt >= window);
    if (gap) missed.push(...stale.filter((s) => s.slotAt > (state.lastTickAt ?? 0)));
    const latest = fresh.at(-1);
    if (latest && !quietNow) actions.push({ type: 'ask', ...latest });
  }

  if (missed.length && (state.catchupShownAt === null || state.catchupShownAt < (state.lastTickAt ?? 0))) {
    actions.push({ type: 'catchup', missed });
  }

  // ---- "Are you going offline for the night?" (FR6.3) ---------------------
  const busyNow = state.blocks.some((b) => OPEN.includes(b.status) && now >= b.start && now < b.end);
  const promptAllowed =
    !quietNow &&
    !busyNow &&
    state.offlinePromptDay !== todayKey &&
    (state.offlineSnoozedUntil === null || state.offlineSnoozedUntil <= now);
  if (promptAllowed) {
    const sleepStart = state.offTime
      .filter((i) => i.start > now && i.start - now <= BEDTIME_LEAD_MS)
      .sort((a, b) => a.start - b.start)[0];
    const evening = localParts(now, state.timezone).hour >= EVENING_HOUR;
    if (sleepStart) actions.push({ type: 'ask_offline', reason: 'bedtime' });
    else if (evening && state.lastActivityAt !== null && now - state.lastActivityAt >= IDLE_MS) {
      actions.push({ type: 'ask_offline', reason: 'idle' });
    }
  }

  return actions;
}

/** Next wake-up: end of the off interval containing `t`, or of the next one. */
export function nextWake(offTime: Interval[], t: number): number | null {
  const sorted = [...offTime].sort((a, b) => a.start - b.start);
  const current = sorted.find((i) => t >= i.start && t < i.end);
  if (current) return current.end;
  return sorted.find((i) => i.start > t)?.end ?? null;
}

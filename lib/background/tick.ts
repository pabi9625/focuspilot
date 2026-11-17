import { trimOldMessages } from '../agent/run';
import { recordCheckin, type CheckinAnswer, type CheckinOutcome } from '../checkins/answer';
import { dueActions, nextWake, type EngineAction, type EngineState } from '../checkins/engine';
import type { Repo } from '../db/repo';
import type { KV } from '../local/kv';
import { replan } from '../planning/replan';
import { computeStats } from '../planning/stats';
import { runLearning } from '../learning/run';
import { addLocalDays, formatDuration, formatTime, localDateKey, localDateOf, localParts, zonedToUtc } from '../time';
import { CACHE_MAX_AGE_MS, loadCache, refreshCache, type ScheduleCache } from './cache';
import {
  catchupContent,
  checkinContent,
  goodnightContent,
  reconnectContent,
  movedContent,
  notificationId,
  offlineContent,
  type Notifier,
  type ParsedNotificationId,
} from './notify';
import { enqueueAnswer, KV_KEYS, loadEngine, loadOutbox, saveEngine, upsertSlot, type EngineLocal } from './state';

export type BackgroundDeps = {
  repo: Repo;
  kv: KV;
  notifier: Notifier;
  now: number;
  /** Tell open pages the plan changed. */
  broadcast?: () => void;
};

const iso = (ms: number) => new Date(ms).toISOString();

async function getCache(deps: BackgroundDeps, force = false): Promise<ScheduleCache | null> {
  const cached = await loadCache(deps.kv);
  if (!force && cached && deps.now - cached.fetchedAt < CACHE_MAX_AGE_MS) return cached;
  try {
    return await refreshCache(deps.repo, deps.kv, deps.now);
  } catch {
    return cached; // offline: keep using the last known schedule
  }
}

/** Record an answer online, or queue it for later when offline. */
export async function submitAnswer(deps: BackgroundDeps, answer: CheckinAnswer): Promise<CheckinOutcome | null> {
  try {
    return await recordCheckin(deps.repo, deps.now, answer);
  } catch (e) {
    if (e instanceof Error && /no longer exists/.test(e.message)) return null;
    await enqueueAnswer(deps.kv, deps.now, answer);
    return null;
  }
}

/** Replay answers recorded while offline, oldest first. Stops at the first failure. */
export async function flushOutbox(deps: BackgroundDeps): Promise<number> {
  const items = await loadOutbox(deps.kv);
  let done = 0;
  for (const item of items) {
    try {
      await recordCheckin(deps.repo, item.at, item.answer);
      done++;
    } catch (e) {
      if (e instanceof Error && /no longer exists/.test(e.message)) {
        done++; // block was deleted meanwhile — drop the answer
        continue;
      }
      break;
    }
  }
  if (done) await deps.kv.set(KV_KEYS.outbox, items.slice(done));
  return done;
}

/** Tell the user where skipped work went (FR4.7): notification + a chat message. */
export async function announceMove(deps: BackgroundDeps, outcome: CheckinOutcome | null, tz: string): Promise<void> {
  const first = outcome?.replanned?.placed[0];
  if (!outcome || !first) return;
  const content = movedContent(first.title, first.start, tz, deps.now);
  await deps.notifier.show(notificationId.info(deps.now), content);
  try {
    await deps.repo.insertMessage({ role: 'assistant', content: content.message, tool_calls: null });
  } catch {
    // chat history is best-effort
  }
}

export async function daySummary(deps: BackgroundDeps, cache: ScheduleCache): Promise<string> {
  const tz = cache.timezone;
  const start = zonedToUtc(localDateOf(deps.now, tz), 0, tz);
  const end = zonedToUtc(addLocalDays(localDateOf(deps.now, tz), 1), 0, tz);
  let line = '';
  try {
    const range = { from: iso(start), to: iso(end) };
    const [blocks, prot] = await Promise.all([deps.repo.listBlocks(range), deps.repo.listProtected(range)]);
    const checkins = await deps.repo.listCheckins(blocks.map((b) => b.id));
    const s = computeStats(blocks, checkins, prot, { start, end }, tz);
    line = `Today: ${s.blocksDone}/${s.blocksPlanned} blocks done · ${formatDuration(s.focusMinutesDone)} focused.`;
  } catch {
    line = 'Day saved.';
  }
  const next = cache.blocks
    .filter((b) => b.start >= end && b.status === 'planned')
    .sort((a, b) => a.start - b.start)[0];
  return next ? `${line} Tomorrow: ${next.title} at ${formatTime(next.start, tz)}.` : line;
}

/** One alarm tick (every minute). Idempotent: state is saved before any notification is shown. */
export async function runTick(deps: BackgroundDeps): Promise<EngineAction[]> {
  await flushOutbox(deps).catch(() => 0);
  let cache = await getCache(deps);
  if (!cache) return [];
  const engine = await loadEngine(deps.kv);
  const tz = cache.timezone;
  const todayKey = localDateKey(localDateOf(deps.now, tz));

  const state: EngineState = {
    now: deps.now,
    timezone: tz,
    blocks: cache.blocks,
    slots: engine.slots,
    intervalMinutes: cache.intervalMinutes,
    noResponseMinutes: cache.noResponseMinutes,
    offTime: cache.offTime,
    protectedTime: cache.protectedTime,
    mode: cache.mode,
    offUntil: cache.offUntil,
    lastTickAt: engine.lastTickAt,
    lastActivityAt: engine.lastActivityAt,
    offlinePromptDay: engine.offlinePromptDay,
    offlineSnoozedUntil: engine.offlineSnoozedUntil,
    catchupShownAt: engine.catchupShownAt,
    lastStartOfDay: engine.lastStartOfDay,
  };
  const actions = dueActions(state);
  let planChanged = false;
  const blockById = new Map(cache.blocks.map((b) => [b.id, b]));
  const save = (e: EngineLocal) => saveEngine(deps.kv, e, deps.now);

  for (const action of actions) {
    switch (action.type) {
      case 'ask':
      case 'followup': {
        const block = blockById.get(action.blockId);
        if (!block) break;
        const followup = action.type === 'followup';
        const prior = engine.slots.find((s) => s.blockId === action.blockId && s.slotAt === action.slotAt);
        upsertSlot(engine, {
          blockId: action.blockId,
          slotAt: action.slotAt,
          askedAt: prior?.askedAt ?? deps.now,
          answeredAt: null,
          followupAt: followup ? deps.now : null,
        });
        await save(engine);
        await deps.notifier.show(
          notificationId.checkin(action.blockId, action.slotAt, action.final),
          checkinContent(block, action.slotAt, action.final, followup, tz, deps.now),
        );
        await deps.repo
          .upsertCheckin({
            block_id: action.blockId,
            slot_at: iso(action.slotAt),
            asked_at: iso(prior?.askedAt ?? deps.now),
            answered_at: null,
            status: followup ? 'no_response' : null,
            note: null,
            actual_minutes: null,
            followup_at: followup ? iso(deps.now) : null,
          })
          .catch(() => undefined);
        break;
      }
      case 'missed_block': {
        for (const s of engine.slots) if (s.blockId === action.blockId && s.answeredAt === null) s.answeredAt = deps.now;
        await save(engine);
        await deps.notifier.clear(notificationId.checkin(action.blockId, action.slotAt, true));
        const out = await submitAnswer(deps, { blockId: action.blockId, status: 'no_response', slotAt: iso(action.slotAt) });
        await announceMove(deps, out, tz);
        planChanged = true;
        break;
      }
      case 'catchup': {
        engine.catchupShownAt = deps.now;
        for (const m of action.missed) {
          upsertSlot(engine, { blockId: m.blockId, slotAt: m.slotAt, askedAt: null, answeredAt: null, followupAt: null });
        }
        await save(engine);
        const blocks = new Set(action.missed.map((m) => m.blockId)).size;
        await deps.notifier.show(notificationId.catchup(deps.now), catchupContent(action.missed.length || blocks));
        break;
      }
      case 'ask_offline': {
        engine.offlinePromptDay = todayKey;
        await save(engine);
        await deps.notifier.show(notificationId.offline(todayKey), offlineContent(nextWake(cache.offTime, deps.now), tz, deps.now));
        break;
      }
      case 'mode_on': {
        await deps.repo.updateProfile({ mode: 'on', off_until: null }).catch(() => undefined);
        planChanged = true;
        break;
      }
      case 'start_of_day': {
        engine.lastStartOfDay = todayKey;
        await save(engine);
        try {
          await replan(deps.repo, deps.now);
          await trimOldMessages(deps.repo, deps.now);
          planChanged = true;
        } catch {
          engine.lastStartOfDay = null; // retry on the next tick when back online
        }
        break;
      }
    }
  }

  // Nightly learning (FR7.2): once per local day after 3 AM — or at the next start if Chrome was closed.
  if (engine.lastLearningDay !== todayKey && localParts(deps.now, tz).hour >= 3) {
    try {
      await runLearning(deps.repo, deps.now);
      engine.lastLearningDay = todayKey;
    } catch {
      // offline — retry next tick
    }
  }

  engine.lastTickAt = deps.now;
  await save(engine);
  if (planChanged) {
    cache = await getCache(deps, true);
    deps.broadcast?.();
  }
  return actions;
}

/** Notification button pressed (FR4.2, FR6.3). */
export async function handleButton(deps: BackgroundDeps, parsed: ParsedNotificationId | null, button: number, id: string) {
  if (!parsed) return;
  const cache = await getCache(deps);
  const tz = cache?.timezone ?? 'Asia/Colombo';
  await deps.notifier.clear(id);

  if (parsed.kind === 'checkin') {
    const engine = await loadEngine(deps.kv);
    for (const s of engine.slots) if (s.blockId === parsed.blockId && s.answeredAt === null) s.answeredAt = deps.now;
    engine.lastActivityAt = deps.now;
    await saveEngine(deps.kv, engine, deps.now);
    const status = button === 0 ? (parsed.final ? 'done' : 'on_it') : 'not_doing';
    const out = await submitAnswer(deps, { blockId: parsed.blockId, status, slotAt: iso(parsed.slotAt) });
    await announceMove(deps, out, tz);
    await getCache(deps, true);
    deps.broadcast?.();
    return;
  }

  if (parsed.kind === 'offline') {
    if (button === 0) {
      const wake = cache ? nextWake(cache.offTime, deps.now) : null;
      await deps.repo.updateProfile({ mode: 'off', off_until: wake ? iso(wake) : null });
      await replan(deps.repo, deps.now, { taskIds: [] }).catch(() => undefined);
      const fresh = await getCache(deps, true);
      if (fresh) await deps.notifier.show(notificationId.info(deps.now), goodnightContent(await daySummary(deps, fresh)));
      deps.broadcast?.();
    } else {
      const engine = await loadEngine(deps.kv);
      engine.offlineSnoozedUntil = deps.now + 60 * 60_000;
      engine.offlinePromptDay = null;
      await saveEngine(deps.kv, engine, deps.now);
    }
  }
}

/** Notification body clicked: remember which check-in so the side panel shows all options. */
export async function handleClick(deps: BackgroundDeps, parsed: ParsedNotificationId | null, id: string) {
  await deps.notifier.clear(id);
  if (parsed?.kind === 'checkin') {
    await deps.kv.set(KV_KEYS.pending, { blockId: parsed.blockId, slotAt: parsed.slotAt, final: parsed.final, at: deps.now });
  }
}



/** Show one "Reconnect <account>" notification per broken account (FR1.2); forget fixed ones. */
export async function notifyReconnect(deps: BackgroundDeps, broken: { provider: 'google' | 'microsoft'; email: string }[]): Promise<void> {
  const engine = await loadEngine(deps.kv);
  const keys = broken.map((b) => `${b.provider}:${b.email}`);
  for (const b of broken) {
    if (!engine.reconnectShown.includes(`${b.provider}:${b.email}`)) {
      await deps.notifier.show(notificationId.reconnect(b.provider, b.email), reconnectContent(b.provider, b.email));
    }
  }
  engine.reconnectShown = keys;
  await saveEngine(deps.kv, engine, deps.now);
}

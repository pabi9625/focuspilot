import { z } from 'zod';
import type { CheckinAnswer } from '../checkins/answer';
import type { SlotRecord } from '../checkins/engine';
import type { KV } from '../local/kv';

export const KV_KEYS = {
  engine: 'engine',
  cache: 'schedule-cache',
  outbox: 'outbox',
  pending: 'pending-checkin',
  /** Start of the current chat (ms) — set by "New chat". */
  chatSince: 'chat-since',
} as const;

const Slot = z.object({
  blockId: z.string(),
  slotAt: z.number(),
  askedAt: z.number().nullable(),
  answeredAt: z.number().nullable(),
  followupAt: z.number().nullable(),
});

export const EngineLocal = z.object({
  lastTickAt: z.number().nullable().default(null),
  lastActivityAt: z.number().nullable().default(null),
  offlinePromptDay: z.string().nullable().default(null),
  offlineSnoozedUntil: z.number().nullable().default(null),
  catchupShownAt: z.number().nullable().default(null),
  lastStartOfDay: z.string().nullable().default(null),
  /** Local date of the last nightly learning run (FR7.2). */
  lastLearningDay: z.string().nullable().default(null),
  /** Accounts we already told to reconnect (one notification each until fixed). */
  reconnectShown: z.array(z.string()).default([]),
  slots: z.array(Slot).default([]),
});
export type EngineLocal = z.infer<typeof EngineLocal>;

const KEEP_SLOTS_MS = 3 * 24 * 3_600_000;

export async function loadEngine(kv: KV): Promise<EngineLocal> {
  const parsed = EngineLocal.safeParse((await kv.get(KV_KEYS.engine)) ?? {});
  return parsed.success ? parsed.data : EngineLocal.parse({});
}

export async function saveEngine(kv: KV, state: EngineLocal, now: number): Promise<void> {
  const slots = state.slots.filter((s) => now - s.slotAt < KEEP_SLOTS_MS);
  await kv.set(KV_KEYS.engine, { ...state, slots });
}

export async function updateEngine(kv: KV, now: number, fn: (s: EngineLocal) => EngineLocal | void): Promise<EngineLocal> {
  const s = await loadEngine(kv);
  const next = fn(s) ?? s;
  await saveEngine(kv, next, now);
  return next;
}

export function upsertSlot(state: EngineLocal, slot: SlotRecord): void {
  const i = state.slots.findIndex((s) => s.blockId === slot.blockId && s.slotAt === slot.slotAt);
  if (i >= 0) state.slots[i] = slot;
  else state.slots.push(slot);
}

/** Called by any page when the user answers a check-in or chats — stops follow-ups (FR4.5, FR6.3). */
export async function markAnswered(kv: KV, blockId: string, now: number): Promise<void> {
  await updateEngine(kv, now, (s) => {
    for (const slot of s.slots) if (slot.blockId === blockId && slot.answeredAt === null) slot.answeredAt = now;
    s.lastActivityAt = now;
  });
}

export async function markActivity(kv: KV, now: number): Promise<void> {
  await updateEngine(kv, now, (s) => {
    s.lastActivityAt = now;
  });
}

// ---- Offline outbox: answers recorded while offline are replayed in order ----
export const OutboxItem = z.object({
  kind: z.literal('answer'),
  at: z.number(),
  answer: z.object({
    blockId: z.string(),
    status: z.enum(['on_it', 'done', 'partial', 'not_doing', 'something_else', 'no_response']),
    note: z.string().nullable().optional(),
    actualMinutes: z.number().nullable().optional(),
    slotAt: z.string().optional(),
  }),
  attempts: z.number().default(0),
});
export type OutboxItem = z.infer<typeof OutboxItem>;

export async function loadOutbox(kv: KV): Promise<OutboxItem[]> {
  const parsed = z.array(OutboxItem).safeParse((await kv.get(KV_KEYS.outbox)) ?? []);
  return parsed.success ? parsed.data : [];
}

export async function enqueueAnswer(kv: KV, at: number, answer: CheckinAnswer): Promise<void> {
  const items = await loadOutbox(kv);
  items.push({ kind: 'answer', at, answer, attempts: 0 });
  await kv.set(KV_KEYS.outbox, items);
}

/** The check-in the user clicked in a notification — the side panel shows it with all options (FR4.2). */
export const PendingCheckin = z.object({ blockId: z.string(), slotAt: z.number(), final: z.boolean(), at: z.number() });
export type PendingCheckin = z.infer<typeof PendingCheckin>;

import type { MessageRow } from '../db/schema';
import type { ModelMessage } from '../llm';

/**
 * Which past chat messages get sent to the model. Everything that matters long-term (tasks, blocks,
 * hours, memory, learned stats) is already in the system prompt, so the model only needs the
 * current conversation — not the whole history. Keeping this small is the main API-cost lever.
 */
export const HISTORY = {
  /** Max past messages sent (≈ 4 back-and-forths). */
  maxMessages: 8,
  /** A gap this long starts a new conversation automatically. */
  idleGapMs: 3 * 60 * 60_000,
  /** Long replies are cut to this many characters. */
  maxCharsPerMessage: 600,
  /** Total characters across all history (≈ 1000 tokens). */
  maxTotalChars: 4000,
} as const;

/** Rows to fetch from the DB before filtering (a little more than maxMessages). */
export const HISTORY_FETCH = 12;

export type HistoryOptions = {
  /** Messages before this time (ms) are ignored — set by "New chat". */
  since?: number | null;
  /** Time of the new user message (ms). */
  now: number;
};

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** Pure: pick the recent, relevant slice of chat history (rows oldest → newest). */
export function selectHistory(rows: MessageRow[], opts: HistoryOptions): ModelMessage[] {
  const usable = rows
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
    .filter((m) => opts.since == null || Date.parse(m.created_at) >= opts.since);

  // Walk back from the newest message; stop at an idle gap (a new conversation started).
  const picked: MessageRow[] = [];
  let next = opts.now;
  for (let i = usable.length - 1; i >= 0 && picked.length < HISTORY.maxMessages; i--) {
    const at = Date.parse(usable[i]!.created_at);
    if (next - at > HISTORY.idleGapMs) break;
    picked.unshift(usable[i]!);
    next = at;
  }

  // Keep the newest messages within the character budget.
  const out: ModelMessage[] = [];
  let used = 0;
  for (let i = picked.length - 1; i >= 0; i--) {
    const m = picked[i]!;
    const content = clip(m.content, HISTORY.maxCharsPerMessage);
    if (used + content.length > HISTORY.maxTotalChars) break;
    used += content.length;
    out.unshift({ role: m.role as 'user' | 'assistant', content });
  }

  // Providers expect the conversation to start with a user turn.
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}

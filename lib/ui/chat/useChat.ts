import { useCallback, useEffect, useRef, useState } from 'react';
import { runAgentTurn, ToolTrace, NO_MODEL_MESSAGE } from '../../agent/run';
import type { ChangeItem } from '../../agent/tools';
import { KV_KEYS } from '../../background/state';
import { idbKV, type KV } from '../../local/kv';
import type { Repo } from '../../db/repo';
import type { MessageRow } from '../../db/schema';
import { noteActivity } from '../actions';
import { notifyPlanChanged, onPlanChanged } from '../bus';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  changes: ChangeItem[];
  suggestions: string[];
  error: string | null;
  pending: boolean;
  createdAt: number;
  /** Tokens this AI reply used (input / output); null for user messages and older replies. */
  usage: TokenCount | null;
};

export type TokenCount = { in: number; out: number };

/** Pure: total tokens across the messages shown (the current chat). */
export function chatTokenTotal(messages: ChatMessage[]): TokenCount {
  return messages.reduce((t, m) => (m.usage ? { in: t.in + m.usage.in, out: t.out + m.usage.out } : t), { in: 0, out: 0 });
}

/** Context prefix for check-in replies typed in chat ("Something else…"), hidden when displayed. */
const CHECKIN_PREFIX = /^\[Check-in[^\]]*\]\s*/;
export const displayText = (text: string) => text.replace(CHECKIN_PREFIX, '');

export function toChatMessage(row: MessageRow): ChatMessage | null {
  if (row.role !== 'user' && row.role !== 'assistant') return null;
  const trace = ToolTrace.safeParse(row.tool_calls ?? []);
  const items = trace.success ? trace.data : [];
  return {
    id: row.id,
    role: row.role,
    text: row.content,
    changes: items.flatMap((t) => t.changes ?? []),
    suggestions: [...items].reverse().find((t) => t.suggestions?.length)?.suggestions ?? [],
    error: null,
    pending: false,
    createdAt: Date.parse(row.created_at),
    usage:
      row.prompt_tokens != null || row.completion_tokens != null
        ? { in: row.prompt_tokens ?? 0, out: row.completion_tokens ?? 0 }
        : null,
  };
}

/** Start of the current chat (ms), or null when the user never pressed "New chat". */
async function readChatSince(kv: KV): Promise<number | null> {
  try {
    const v = await kv.get<unknown>(KV_KEYS.chatSince);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function useChat(repo: Repo, enabled: boolean, kv: KV = idbKV) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [needsModel, setNeedsModel] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const [rows, since] = await Promise.all([repo.listRecentMessages(60), readChatSince(kv)]);
      setMessages(
        rows
          .filter((r) => since == null || Date.parse(r.created_at) >= since)
          .map(toChatMessage)
          .filter((m): m is ChatMessage => m !== null),
      );
    } catch {
      // keep what we have (offline)
    }
  }, [repo, enabled, kv]);

  useEffect(() => {
    void reload();
    return onPlanChanged(() => void reload());
  }, [reload]);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || sending) return { changed: false, noModel: false };
      setSending(true);
      void noteActivity();
      const now = Date.now();
      const userMsg: ChatMessage = { id: `u-${now}`, role: 'user', text: trimmed, changes: [], suggestions: [], error: null, pending: false, createdAt: now, usage: null };
      const asstId = `a-${now}`;
      const asst: ChatMessage = { id: asstId, role: 'assistant', text: '', changes: [], suggestions: [], error: null, pending: true, createdAt: now, usage: null };
      setMessages((m) => [...m, userMsg, asst]);
      const update = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((list) => list.map((m) => (m.id === asstId ? fn(m) : m)));

      const controller = new AbortController();
      abortRef.current = controller;
      let changed = false;
      let noModel = false;
      try {
        for await (const e of runAgentTurn({
          repo,
          userText: trimmed,
          chatSince: await readChatSince(kv),
          abortSignal: controller.signal,
        })) {
          if (e.type === 'text') update((m) => ({ ...m, text: m.text + e.text }));
          else if (e.type === 'changes') {
            changed = true;
            update((m) => ({ ...m, changes: [...m.changes, ...e.items] }));
          } else if (e.type === 'suggestions') update((m) => ({ ...m, suggestions: e.options }));
          else if (e.type === 'error') {
            if (e.message === NO_MODEL_MESSAGE) {
              noModel = true;
              setNeedsModel(true);
            }
            update((m) => ({ ...m, error: e.message }));
          }
        }
      } catch (e) {
        update((m) => ({ ...m, error: e instanceof Error ? e.message : String(e) }));
      } finally {
        update((m) => ({ ...m, pending: false }));
        setSending(false);
        abortRef.current = null;
        if (changed) notifyPlanChanged();
      }
      // Nothing was saved when no model is configured — keep the local error bubble visible.
      if (!noModel) void reload();
      return { changed, noModel };
    },
    [repo, sending, reload, kv],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Start a fresh conversation: older messages stay saved but are hidden and no longer sent to the AI. */
  const newChat = useCallback(async () => {
    if (sending) return;
    try {
      await kv.set(KV_KEYS.chatSince, Date.now());
    } catch {
      // storage unavailable — still clear the view
    }
    setMessages([]);
  }, [kv, sending]);

  return { messages, sending, send, stop, reload, needsModel, newChat };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { runAgentTurn, ToolTrace, NO_MODEL_MESSAGE } from '../../agent/run';
import type { ChangeItem } from '../../agent/tools';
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
};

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
  };
}

export function useChat(repo: Repo, enabled: boolean) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [needsModel, setNeedsModel] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const rows = await repo.listRecentMessages(60);
      setMessages(rows.map(toChatMessage).filter((m): m is ChatMessage => m !== null));
    } catch {
      // keep what we have (offline)
    }
  }, [repo, enabled]);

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
      const userMsg: ChatMessage = { id: `u-${now}`, role: 'user', text: trimmed, changes: [], suggestions: [], error: null, pending: false, createdAt: now };
      const asstId = `a-${now}`;
      const asst: ChatMessage = { id: asstId, role: 'assistant', text: '', changes: [], suggestions: [], error: null, pending: true, createdAt: now };
      setMessages((m) => [...m, userMsg, asst]);
      const update = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((list) => list.map((m) => (m.id === asstId ? fn(m) : m)));

      const controller = new AbortController();
      abortRef.current = controller;
      let changed = false;
      let noModel = false;
      try {
        for await (const e of runAgentTurn({ repo, userText: trimmed, abortSignal: controller.signal })) {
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
    [repo, sending, reload],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  return { messages, sending, send, stop, reload, needsModel };
}

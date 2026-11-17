import { useEffect, useRef } from 'react';
import type { ChangeItem } from '../../agent/tools';
import { formatDay, formatDuration, formatTime, formatTimeRange, parseDateTime } from '../../time';
import { openTab, urls } from '../extension';
import { Dot } from '../PlanBits';
import { displayText, type ChatMessage } from './useChat';

/** One planned change: dot · fixed time column · title (wraps to 2 lines) · duration. */
function ChangeRow({ item, tz }: { item: ChangeItem; tz: string }) {
  const start = parseDateTime(item.start, tz).ms;
  const end = parseDateTime(item.end, tz).ms;
  return (
    <li className="grid grid-cols-[8px_68px_minmax(0,1fr)_auto] items-start gap-x-2.5 py-1.5" title={`${formatTimeRange(start, end, tz)} · ${item.title}`}>
      <span className="flex pt-[6px]">
        <Dot kind={item.kind} />
      </span>
      <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-ink">{formatTime(start, tz)}</span>
      <span className="line-clamp-2 break-words text-[13px] leading-snug text-ink-2">{item.title}</span>
      <span className="whitespace-nowrap pt-px text-xs tabular-nums text-subtle">{formatDuration((end - start) / 60_000)}</span>
    </li>
  );
}

/** Full-width plan card under the reply, grouped by day ("Today", "Tomorrow", "Thu 19 Nov"). */
function ChangeList({ items, tz, now }: { items: ChangeItem[]; tz: string; now: number }) {
  const groups: { day: string; items: ChangeItem[] }[] = [];
  for (const item of items) {
    const day = formatDay(parseDateTime(item.start, tz).ms, tz, now);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  const total = items.reduce((m, c) => m + (parseDateTime(c.end, tz).ms - parseDateTime(c.start, tz).ms) / 60_000, 0);
  return (
    <section aria-label="Plan changes" className="flex flex-col self-stretch overflow-hidden rounded-btn border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-divider bg-fill px-3.5 py-2">
        <span className="text-xs font-semibold text-ink-3">
          {items.length} block{items.length === 1 ? '' : 's'} planned
        </span>
        <span className="text-xs tabular-nums text-subtle">{formatDuration(total)} total</span>
      </div>
      {groups.map((g, gi) => (
        <div key={`${g.day}-${gi}`} className="border-b border-divider px-3.5 pb-1.5 pt-2.5 last:border-b-0">
          <span className="text-[11px] font-semibold uppercase tracking-caps text-subtle">{g.day}</span>
          <ul className="m-0 list-none p-0">
            {g.items.map((c, i) => (
              <ChangeRow key={`${c.start}-${i}`} item={c} tz={tz} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function dayLabel(ms: number, tz: string, now: number) {
  return formatDay(ms, tz, now).toUpperCase();
}

type Props = {
  messages: ChatMessage[];
  timezone: string;
  now: number;
  onQuickReply: (text: string) => void;
  sending: boolean;
  needsModel: boolean;
};

/** Chat thread (sidepanel.dc.html): day labels, user/assistant bubbles, change cards, quick replies. */
export function ChatThread({ messages, timezone, now, onQuickReply, sending, needsModel }: Props) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  if (!messages.length) {
    return (
      <div className="flex flex-col gap-2 text-sm text-ink-2">
        <span className="self-center text-[11px] font-semibold uppercase tracking-caps text-subtle">Today</span>
        <div className="max-w-[88%] self-start rounded-[14px_14px_14px_4px] border border-line bg-surface px-3.5 py-3 leading-[1.45]">
          Tell me what you need to get done this week — e.g. “AWS course (5h), CA exam study (8h), fix the login bug (2h) before
          Thursday.” I’ll plan it around your day and check in while you work.
        </div>
      </div>
    );
  }

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  let lastDay = '';

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {messages.map((m) => {
        const day = dayLabel(m.createdAt, timezone, now);
        const showDay = day !== lastDay;
        lastDay = day;
        return (
          <div key={m.id} className="contents">
            {showDay && <span className="self-center text-[11px] font-semibold uppercase tracking-caps text-subtle">{day}</span>}
            {m.role === 'user' ? (
              <div className="max-w-[80%] self-end whitespace-pre-wrap rounded-[14px_14px_4px_14px] bg-primary px-3.5 py-2.5 text-sm leading-[1.45] text-surface">
                {displayText(m.text)}
              </div>
            ) : (
              <div className="flex min-w-0 max-w-[88%] flex-col gap-2.5 self-start rounded-[14px_14px_14px_4px] border border-line bg-surface px-3.5 py-3 text-sm leading-[1.45]">
                {m.text && <span className="whitespace-pre-wrap">{m.text}</span>}
                {m.pending && !m.text && <span className="text-subtle">Thinking…</span>}
                {m.error && (
                  <span role="alert" className="text-warn-ink">
                    {m.error}
                    {needsModel && (
                      <>
                        {' '}
                        <button type="button" className="font-semibold text-primary underline" onClick={() => void openTab(urls.options())}>
                          Open Settings
                        </button>
                      </>
                    )}
                  </span>
                )}
              </div>
            )}
            {m.role === 'assistant' && m.changes.length > 0 && <ChangeList items={m.changes} tz={timezone} now={now} />}
            {m.id === lastAssistant?.id && !m.pending && m.suggestions.length > 0 && (
              <div className="flex flex-wrap gap-2 self-start">
                {m.suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={sending}
                    onClick={() => onQuickReply(s)}
                    className="h-8 rounded-full border border-line-2 bg-surface px-3 text-[13px] text-ink hover:bg-fill disabled:opacity-60"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

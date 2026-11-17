import { useEffect, useRef } from 'react';
import type { ChangeItem } from '../../agent/tools';
import { formatDay, formatDuration, formatTime, formatTimeRange, localDateKey, localDateOf, parseDateTime } from '../../time';
import { openTab, urls } from '../extension';
import { Dot } from '../PlanBits';
import { displayText, type ChatMessage } from './useChat';

function ChangeRow({ item, tz, now }: { item: ChangeItem; tz: string; now: number }) {
  const start = parseDateTime(item.start, tz).ms;
  const end = parseDateTime(item.end, tz).ms;
  const sameDay = localDateKey(localDateOf(start, tz)) === localDateKey(localDateOf(now, tz));
  const when = sameDay ? formatTimeRange(start, end, tz) : `${formatDay(start, tz, now)} ${formatTime(start, tz)}`;
  const title = sameDay || item.kind === 'free' ? item.title : `${item.title} (${formatDuration((end - start) / 60_000)})`;
  return (
    <li className="flex items-center gap-2 text-[13px]">
      <Dot kind={item.kind} />
      <span className="font-semibold">{when}</span>
      <span className="truncate text-muted">{title}</span>
    </li>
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
              <div className="flex max-w-[88%] flex-col gap-2.5 self-start rounded-[14px_14px_14px_4px] border border-line bg-surface px-3.5 py-3 text-sm leading-[1.45]">
                {m.text && <span className="whitespace-pre-wrap">{m.text}</span>}
                {m.pending && !m.text && <span className="text-subtle">Thinking…</span>}
                {m.changes.length > 0 && (
                  <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                    {m.changes.map((c, i) => (
                      <ChangeRow key={`${c.start}-${i}`} item={c} tz={timezone} now={now} />
                    ))}
                  </ul>
                )}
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

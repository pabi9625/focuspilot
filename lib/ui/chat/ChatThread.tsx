import { useEffect, useRef } from 'react';
import type { ChangeItem } from '../../agent/tools';
import { formatDay, formatDuration, formatTime, formatTimeRange, parseDateTime } from '../../time';
import { openTab, urls } from '../extension';
import { Clock } from '../Strip';
import { displayText, type ChatMessage, type TokenCount } from './useChat';

const KIND_EDGE: Record<ChangeItem['kind'], string> = { block: 'bg-planned-line', free: 'bg-free-ink', busy: 'bg-event-line' };

/** One planned change as a mini strip: state edge, time column, title (wraps to 2 lines), duration. */
function ChangeRow({ item, tz }: { item: ChangeItem; tz: string }) {
  const start = parseDateTime(item.start, tz).ms;
  const end = parseDateTime(item.end, tz).ms;
  return (
    <li className="grid grid-cols-[3px_64px_minmax(0,1fr)_auto] items-stretch gap-x-2.5 py-1" title={`${formatTimeRange(start, end, tz)}: ${item.title}`}>
      <span aria-hidden="true" className={`rounded-full ${KIND_EDGE[item.kind]}`} />
      <Clock value={formatTime(start, tz)} className="text-sm text-ink" />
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
      <div className="flex items-center justify-between border-b border-divider bg-primary-soft px-3.5 py-2">
        <span className="text-xs font-semibold text-primary-ink">
          {items.length} block{items.length === 1 ? '' : 's'} planned
        </span>
        <span className="figure text-[13px] text-primary-ink">{formatDuration(total)} total</span>
      </div>
      {groups.map((g, gi) => (
        <div key={`${g.day}-${gi}`} className="border-b border-divider px-3.5 pb-1.5 pt-2.5 last:border-b-0">
          <span className="label text-subtle">{g.day}</span>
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

const fmt = new Intl.NumberFormat();

/** Compact count for tight spaces: 950, 1.4k, 12k, 1.2M. */
export function compactTokens(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

function UsageLine({ usage }: { usage: TokenCount }) {
  return (
    <span className="text-xs tabular-nums text-subtle" aria-label={`Tokens used: ${fmt.format(usage.in)} input, ${fmt.format(usage.out)} output`}>
      {fmt.format(usage.in)} in · {fmt.format(usage.out)} out tokens
    </span>
  );
}

function dayLabel(ms: number, tz: string, now: number) {
  return formatDay(ms, tz, now);
}

function DayLabel({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-2.5 text-subtle" role="separator" aria-label={children}>
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
      <span className="label">{children}</span>
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
    </div>
  );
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
        <DayLabel>Today</DayLabel>
        <div className="max-w-[92%] self-start border-l-2 border-primary pl-3 text-[15px] leading-normal">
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
            {showDay && <DayLabel>{day}</DayLabel>}
            {m.role === 'user' ? (
              <div className="max-w-[82%] self-end whitespace-pre-wrap rounded-[12px_12px_3px_12px] bg-primary px-3.5 py-2.5 text-[15px] leading-normal text-surface">
                {displayText(m.text)}
              </div>
            ) : (
              <div className="flex min-w-0 max-w-[92%] flex-col gap-2.5 self-start border-l-2 border-primary pl-3 text-[15px] leading-normal text-ink-2">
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
                {!m.pending && m.usage && <UsageLine usage={m.usage} />}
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
                    className="h-8 rounded-full border border-line-2 bg-surface px-3 text-sm font-medium text-ink hover:border-primary hover:text-primary disabled:opacity-60"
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

import type { ReactNode } from 'react';

/** Visual state of a time block — matches the calendar block states. */
export type StripState = 'now' | 'planned' | 'done' | 'partly' | 'skipped' | 'free' | 'event' | 'off';

/** Left state edge for each state. `now` is the only one that uses `beacon` (and pulses). */
export const EDGE_CLASS: Record<StripState, string> = {
  now: 'bg-beacon animate-beacon',
  planned: 'bg-planned-line',
  done: 'bg-primary',
  partly: 'bg-partly-line',
  skipped: 'border-l-[3px] border-dashed border-warn',
  free: 'bg-free-ink',
  event: 'bg-event-line',
  off: 'bg-off-stripes-sm',
};

type StripProps = {
  state: StripState;
  /** Two short time labels stacked in the time column (e.g. "09:00", "10:30"). */
  times: [string, string?];
  title: ReactNode;
  /** Progress, reason or other detail under the title. */
  children?: ReactNode;
  /** Right-hand column: category, status pill, duration. */
  aside?: ReactNode;
  size?: 'lg' | 'sm';
  /** Corner radius class; the popup uses the softer `rounded-soft`. */
  rounded?: string;
  className?: string;
  'aria-label'?: string;
};

/**
 * A flight-progress strip: one time block, a coloured state edge on the left, a condensed
 * time column, the title in the middle and an optional aside on the right.
 */
export function Strip({ state, times, title, children, aside, size = 'sm', rounded = 'rounded-strip', className = '', ...rest }: StripProps) {
  const lg = size === 'lg';
  return (
    <section
      aria-label={rest['aria-label']}
      className={`relative flex items-stretch overflow-hidden ${rounded} border bg-surface ${
        state === 'now' ? 'border-beacon-line' : state === 'skipped' ? 'border-warn-line' : 'border-line'
      } ${className}`}
    >
      <span aria-hidden="true" className={`shrink-0 ${state === 'skipped' ? 'ml-1' : 'w-1'} ${EDGE_CLASS[state]}`} />
      <div
        className={`flex shrink-0 flex-col justify-center border-r border-divider ${lg ? 'w-[88px] px-3 py-3' : 'w-[74px] px-2.5 py-2'}`}
      >
        <Clock value={times[0]} className={`text-ink ${lg ? 'text-[20px]' : 'text-[15px]'}`} />
        {times[1] && <Clock value={times[1]} className={`text-subtle ${lg ? 'text-[15px]' : 'text-[13px]'}`} />}
      </div>
      <div className={`flex min-w-0 flex-1 flex-col justify-center gap-1 ${lg ? 'px-3.5 py-3' : 'px-3 py-2'}`}>
        <span
          className={`break-words ${
            lg ? 'font-display text-[20px] font-semibold leading-tight text-ink' : 'line-clamp-2 text-sm font-semibold leading-snug text-ink'
          } ${state === 'skipped' ? 'text-warn-ink line-through decoration-warn/60' : ''}`}
        >
          {title}
        </span>
        {children}
      </div>
      {aside && <div className={`flex shrink-0 flex-col items-end justify-center gap-1 text-right ${lg ? 'py-3 pr-3.5' : 'py-2 pr-3'}`}>{aside}</div>}
    </section>
  );
}

/** "9:30 AM" on one line, with the AM/PM marker set smaller so the clock figure leads. */
export function Clock({ value, className = '' }: { value: string; className?: string }) {
  const m = /^(.*?)\s?(AM|PM)$/.exec(value);
  return (
    <span className={`figure whitespace-nowrap leading-tight ${className}`}>
      {m ? (
        <>
          {m[1]}
          <span className="ml-0.5 text-[0.7em] font-semibold">{m[2]}</span>
        </>
      ) : (
        value
      )}
    </span>
  );
}

/** Small category / status tag used in a strip's aside. */
export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'now' | 'warn' | 'free' | 'done' }) {
  const cls = {
    neutral: 'bg-fill text-muted',
    now: 'bg-beacon-soft text-beacon-ink',
    warn: 'bg-warn-soft text-warn-ink',
    free: 'bg-free-soft text-free-ink',
    done: 'bg-primary-soft text-primary-ink',
  }[tone];
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>;
}

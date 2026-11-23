import type { LaterItem } from './usePlan';
import { formatTime } from '../time';

/** Coloured dot for plan items (blocks = primary, free time = free-ink, offline/busy = subtle). */
export function Dot({ kind }: { kind: LaterItem['kind'] | 'busy' }) {
  const color = kind === 'free' ? 'bg-free-ink' : kind === 'offline' || kind === 'busy' ? 'bg-subtle' : 'bg-primary';
  return <span className={`h-2 w-2 shrink-0 rounded-full ${color}`} aria-hidden="true" />;
}

export function ProgressBar({ value, track = 'bg-line' }: { value: number; track?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div
      className={`h-1.5 overflow-hidden rounded-full ${track}`}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="h-1.5 rounded-full bg-primary" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function LaterList({ items, timezone }: { items: LaterItem[]; timezone: string }) {
  if (!items.length) return <span className="text-sm text-subtle">Nothing else today.</span>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {items.map((b) => (
        <li key={b.key} className="flex items-center gap-2.5 border-b border-line py-2 last:border-b-0">
          <span className="w-16 shrink-0 text-[13px] font-semibold text-ink">{formatTime(b.start, timezone)}</span>
          <Dot kind={b.kind} />
          <span className="flex-1 truncate text-[13px] text-ink-3">{b.title}</span>
        </li>
      ))}
    </ul>
  );
}

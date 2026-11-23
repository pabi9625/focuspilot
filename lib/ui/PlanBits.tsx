import type { LaterItem } from './usePlan';
import { formatTime } from '../time';
import { Clock } from './Strip';

/** Coloured edge/dot for plan items (blocks = primary, free time = free-ink, offline/busy = subtle). */
export function Dot({ kind }: { kind: LaterItem['kind'] | 'busy' }) {
  const color = kind === 'free' ? 'bg-free-ink' : kind === 'offline' || kind === 'busy' ? 'bg-subtle' : 'bg-primary';
  return <span className={`h-2 w-2 shrink-0 rounded-full ${color}`} aria-hidden="true" />;
}

/** Thin progress track. `live` uses the beacon colour (the block running now). */
export function ProgressBar({ value, track = 'bg-track', live = false }: { value: number; track?: string; live?: boolean }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div
      className={`h-1.5 overflow-hidden rounded-full ${track}`}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className={`h-1.5 rounded-full ${live ? 'bg-beacon' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

const EDGE: Record<LaterItem['kind'], string> = {
  block: 'bg-planned-line',
  free: 'bg-free-ink',
  offline: 'bg-off-stripes-sm',
};

/** "Later today" rack: compact strips with a state edge, the start time and the title. */
export function LaterList({ items, timezone }: { items: LaterItem[]; timezone: string }) {
  if (!items.length) return <span className="text-sm text-subtle">Nothing else today.</span>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((b) => (
        <li key={b.key} className="flex items-stretch overflow-hidden rounded-strip border border-line bg-surface">
          <span aria-hidden="true" className={`w-1 shrink-0 ${EDGE[b.kind]}`} />
          <span className="w-[74px] shrink-0 border-r border-divider px-2.5 py-1.5">
            <Clock value={formatTime(b.start, timezone)} className="text-sm text-ink" />
          </span>
          <span className="flex-1 truncate px-3 py-1.5 text-sm text-ink-2">{b.title}</span>
        </li>
      ))}
    </ul>
  );
}

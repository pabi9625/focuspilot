import { useMemo, useState } from 'react';
import {
  collectItems,
  GRID_PX,
  hourLabels,
  labelFor,
  layoutDay,
  nowLineTop,
  offBands,
  rulesUsed,
  weekWork,
  type CalItem,
  type CalState,
} from '../../dashboard/calendar-layout';
import { mondayOf, rangeFromDays } from '../../dashboard/metrics';
import { keepBlock, moveBlock, replanUntil } from '../../planning/actions';
import { parseSettings } from '../../planning/settings';
import { expandWeeklyRules } from '../../scheduler';
import {
  addLocalDays,
  compareLocalDates,
  formatDuration,
  formatTimeRange,
  localDateOf,
  parseDateTime,
  toLocalIso,
  weekdayOf,
  type LocalDate,
} from '../../time';
import { notifyPlanChanged } from '../bus';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Block states → design tokens (docs/ui/README.md "Calendar block states"). */
const STATE_CLASS: Record<CalState, string> = {
  event: 'bg-event text-ink-2 border border-event-line border-l-[3px] border-l-line-2',
  planned: 'bg-planned text-primary-ink border border-planned-line border-l-[3px] border-l-primary',
  now: 'bg-primary text-surface border border-primary border-l-[3px] border-l-beacon',
  done: 'bg-primary text-surface border border-primary border-l-[3px] border-l-primary-ink',
  partly: 'bg-partly text-primary-ink border border-partly-line border-l-[3px] border-l-primary',
  skipped: 'bg-surface text-warn-ink border border-dashed border-warn border-l-[3px]',
  free: 'bg-free text-free-ink border border-free-line border-l-[3px] border-l-free-ink',
};

const LEGEND: { label: string; className: string }[] = [
  { label: 'From your calendars', className: STATE_CLASS.event },
  { label: 'AI-planned work', className: STATE_CLASS.planned },
  { label: 'Now', className: STATE_CLASS.now },
  { label: 'Done', className: STATE_CLASS.done },
  { label: 'Partly done', className: STATE_CLASS.partly },
  { label: 'Skipped, re-planned', className: STATE_CLASS.skipped },
  { label: 'Protected free time', className: STATE_CLASS.free },
  { label: 'Off time', className: 'bg-off-stripes-sm border border-off-cell' },
];

function titleFor(days: LocalDate[], view: 'week' | 'day'): string {
  const a = days[0]!;
  const b = days.at(-1)!;
  if (view === 'day') return `${DAY_NAMES[weekdayOf(a)]} ${a.day} ${MONTHS[a.month - 1]}`;
  return a.month === b.month ? `${a.day} – ${b.day} ${MONTHS[b.month - 1]}` : `${a.day} ${MONTHS[a.month - 1]} – ${b.day} ${MONTHS[b.month - 1]}`;
}

async function loadCalendar(repo: ReturnType<typeof useRepo>, view: 'week' | 'day', offset: number) {
  const now = Date.now();
  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const first = view === 'week' ? addLocalDays(mondayOf(now, tz), offset * 7) : addLocalDays(localDateOf(now, tz), offset);
  const range = rangeFromDays(first, view === 'week' ? 7 : 1, tz);
  // "This week's work" always covers the Mon–Sun week of the visible range.
  const week = rangeFromDays(mondayOf(range.start, tz), 7, tz);
  const r = { from: new Date(Math.min(range.start, week.start)).toISOString(), to: new Date(Math.max(range.end, week.end)).toISOString() };
  const [blocks, tasks, events, prot, rules, stats] = await Promise.all([
    repo.listBlocks(r),
    repo.listTasks(),
    repo.listExternalEvents(r),
    repo.listProtected(r),
    repo.listRules(),
    repo.listStats(),
  ]);
  const checkins = await repo.listCheckins(blocks.map((b) => b.id));
  const actual = new Map<string, number>();
  for (const c of checkins) if ((c.status === 'done' || c.status === 'partial') && c.actual_minutes !== null) actual.set(c.block_id, c.actual_minutes);
  const off = expandWeeklyRules(
    rules.map((x) => ({ weekday: x.weekday, start: x.start_time, end: x.end_time, kind: x.kind })),
    'off',
    tz,
    range.start - 86_400_000,
    range.end + 86_400_000,
  );
  const settings = parseSettings(profile.settings);
  return {
    now,
    tz,
    range,
    week,
    items: collectItems(blocks, tasks, events, prot, range, tz, now, off),
    off,
    work: weekWork(blocks, tasks, week, tz, now, actual),
    rules: rulesUsed(settings, stats.some((s) => s.planned_count >= 3)),
  };
}

/** Design: docs/ui/source/calendar.dc.html (FR8.6). */
export function CalendarPage() {
  const repo = useRepo();
  const [view, setView] = useState<'week' | 'day'>('week');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { data, error, loading, reload } = useLoad(() => loadCalendar(repo, view, offset), [view, offset]);

  const selectedItem = useMemo(() => data?.items.find((i) => i.key === selected) ?? null, [data, selected]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
      notifyPlanChanged();
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label={view === 'week' ? 'Previous week' : 'Previous day'}
            onClick={() => setOffset((o) => o - 1)}
            className="h-9 w-9 rounded-input border border-line-2 bg-surface text-base hover:bg-bg"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label={view === 'week' ? 'Next week' : 'Next day'}
            onClick={() => setOffset((o) => o + 1)}
            className="h-9 w-9 rounded-input border border-line-2 bg-surface text-base hover:bg-bg"
          >
            ›
          </button>
          <h1 className="m-0 ml-1 font-display text-[30px] font-bold leading-tight tracking-tight">{data ? titleFor(data.range.days, view) : 'Calendar'}</h1>
          {offset !== 0 && (
            <button type="button" className="ml-1 text-sm text-primary underline" onClick={() => setOffset(0)}>
              Today
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="View" className="flex rounded-btn bg-track p-[3px]">
            {(['day', 'week'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  setOffset(0);
                }}
                className={`h-8 rounded-input px-3.5 text-[13px] ${view === v ? 'bg-surface font-semibold text-ink' : 'font-medium text-muted'}`}
              >
                {v === 'day' ? 'Day' : 'Week'}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={busy || !data}
            onClick={() => data && void act(() => replanUntil(repo, Date.now(), data.week.end), 'Week re-planned.')}
            className="h-[38px] rounded-btn bg-primary px-4 text-sm font-semibold text-surface hover:bg-primary-ink disabled:opacity-60"
          >
            Re-plan week
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3.5 text-xs text-ink-3">
        {LEGEND.map((l) => (
          <span key={l.label} className="flex items-center gap-1.5">
            <span className={`h-3.5 w-5 rounded-[3px] ${l.className}`} aria-hidden="true" />
            {l.label}
          </span>
        ))}
      </div>

      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="m-0 text-sm text-ink-3">
          {message}
        </p>
      )}

      <div className="flex flex-wrap items-start gap-3.5">
        <section aria-label={view === 'week' ? 'Week calendar' : 'Day calendar'} className="card min-w-0 flex-[999_1_600px] overflow-x-auto">
          {loading && !data ? (
            <p className="m-0 p-4 text-sm text-subtle">Loading…</p>
          ) : data ? (
            <Grid data={data} view={view} selected={selected} onSelect={setSelected} />
          ) : null}
        </section>

        <aside className="flex max-w-[320px] flex-[1_1_260px] flex-col gap-3">
          <WhyPanel
            item={selectedItem}
            tz={data?.tz ?? 'Asia/Colombo'}
            busy={busy}
            onKeep={(id) => void act(() => keepBlock(repo, id), 'Kept — re-plans won’t move this block.')}
            onMove={(id, local) =>
              data && void act(async () => moveBlock(repo, Date.now(), id, parseDateTime(local, data.tz).ms), 'Moved. Other work was re-planned around it.')
            }
          />
          <section className="card flex flex-col gap-3 p-4" aria-label="This week's work">
            <h2 className="m-0 font-display text-[17px] font-semibold">This week&apos;s work</h2>
            {data?.work.length === 0 && <span className="text-[13px] text-subtle">No work planned this week.</span>}
            {data?.work.map((w) => (
              <div key={w.taskId} className="flex flex-col gap-[5px]">
                <div className="flex justify-between gap-2 text-[13px]">
                  <span className="font-semibold">{w.name}</span>
                  <span className="figure shrink-0 text-sm text-ink-3">
                    {formatDuration(w.plannedMinutes)} / {formatDuration(w.neededMinutes)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-track">
                  <div className="h-1.5 bg-primary" style={{ width: `${w.neededMinutes ? Math.min(100, Math.round((w.plannedMinutes / w.neededMinutes) * 100)) : 100}%` }} />
                </div>
                <span className="text-xs text-subtle">{w.note}</span>
              </div>
            ))}
          </section>
          <section className="card flex flex-col gap-2 p-4" aria-label="Rules used">
            <h2 className="m-0 font-display text-[17px] font-semibold">Rules used</h2>
            {data?.rules.map((r) => (
              <span key={r} className="flex gap-2 text-[13px] leading-snug text-ink-2">
                <span aria-hidden="true" className="font-bold text-primary">
                  ✓
                </span>
                {r}
              </span>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}

type CalData = Awaited<ReturnType<typeof loadCalendar>>;

function Grid({ data, view, selected, onSelect }: { data: CalData; view: 'week' | 'day'; selected: string | null; onSelect: (k: string) => void }) {
  const today = localDateOf(data.now, data.tz);
  return (
    <div className={view === 'week' ? 'min-w-[640px]' : ''}>
      <div className="flex border-b border-line">
        <div className="w-12 flex-none" />
        {data.range.days.map((d) => {
          const isToday = compareLocalDates(d, today) === 0;
          return (
            <div key={`${d.month}-${d.day}`} className="flex flex-1 flex-col items-center gap-1 border-l border-divider py-2.5">
              <span className="text-xs font-semibold text-subtle">{DOW[weekdayOf(d)]}</span>
              <span
                className={`flex h-[30px] w-[30px] items-center justify-center rounded-full font-display text-[17px] font-semibold tabular-nums ${isToday ? 'bg-primary text-surface' : 'text-ink'}`}
                aria-current={isToday ? 'date' : undefined}
              >
                {d.day}
              </span>
            </div>
          );
        })}
      </div>
      <div className="relative flex" style={{ height: GRID_PX }}>
        <div className="relative w-12 flex-none" aria-hidden="true">
          {hourLabels().map((h) => (
            <span key={h.label} className="figure absolute right-2 text-xs text-subtle" style={{ top: h.top }}>
              {h.label}
            </span>
          ))}
        </div>
        {data.range.days.map((d) => {
          const items = layoutDay(data.items, d, data.tz);
          const nowTop = nowLineTop(data.now, d, data.tz);
          return (
            <div key={`${d.month}-${d.day}`} className="relative flex-1 border-l border-divider bg-hour-lines">
              {offBands(data.off, d, data.tz).map((o, i) => (
                <div key={i} className="absolute inset-x-0 bg-off-stripes" style={{ top: o.top, height: o.height }} aria-hidden="true" />
              ))}
              {items.map((it) => {
                const width = `calc((100% - 6px) / ${it.lanes} - ${it.lanes > 1 ? 2 : 0}px)`;
                const left = `calc(3px + (100% - 6px) / ${it.lanes} * ${it.lane})`;
                const time = formatTimeRange(it.start, it.end, data.tz);
                const isSel = selected === it.key;
                return (
                  <button
                    key={it.key}
                    type="button"
                    title={`${it.title}, ${time}`}
                    aria-label={`${labelFor(it)}, ${time}`}
                    aria-pressed={isSel}
                    onClick={() => onSelect(it.key)}
                    className={`absolute box-border flex flex-col gap-px overflow-hidden rounded-strip px-1.5 py-[3px] text-left ${STATE_CLASS[it.state]} ${
                      isSel ? 'outline outline-2 outline-offset-1 outline-ink' : ''
                    }`}
                    style={{ top: it.top, height: it.height, left, width }}
                  >
                    <span className="text-[11px] font-semibold leading-tight">{labelFor(it)}</span>
                    {it.end - it.start >= 45 * 60_000 && <span className="figure text-[11px] font-medium leading-tight opacity-90">{time}</span>}
                  </button>
                );
              })}
              {nowTop !== null && (
                <div aria-hidden="true" className="absolute -left-1 right-0 z-10 h-0.5 bg-beacon" style={{ top: nowTop }}>
                  <div className="absolute -top-1 left-0 h-2.5 w-2.5 animate-beacon rounded-full bg-beacon" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WhyPanel({
  item,
  tz,
  busy,
  onKeep,
  onMove,
}: {
  item: CalItem | null;
  tz: string;
  busy: boolean;
  onKeep: (blockId: string) => void;
  onMove: (blockId: string, localStart: string) => void;
}) {
  const [moving, setMoving] = useState<string | null>(null);
  const [value, setValue] = useState('');

  if (!item) {
    return (
      <section className="card flex flex-col gap-2 p-4" aria-label="Why this slot?">
        <h2 className="m-0 font-display text-[17px] font-semibold">Why this slot?</h2>
        <span className="text-[13px] text-ink-2">Click a block in the calendar to see why it was placed there.</span>
      </section>
    );
  }
  const d = localDateOf(item.start, tz);
  const when = `${DOW[weekdayOf(d)]} ${d.day} ${MONTHS[d.month - 1]!.slice(0, 3)}, ${formatTimeRange(item.start, item.end, tz).replace('–', ' – ')}`;
  const isBlock = item.kind === 'block' && item.blockId;
  const reasons =
    item.kind === 'event'
      ? ['From your calendar — FocusPilot plans work around it.']
      : item.kind === 'busy'
        ? ['Busy time you told FocusPilot about — work is planned around it.']
        : item.kind === 'free'
          ? ['Protected free time: no work and no check-ins here.']
        : item.reasons?.length
          ? item.reasons
          : ['Placed by the scheduler in the earliest free slot.'];
  const editable = isBlock && (item.state === 'planned' || item.state === 'now');

  return (
    <section className="flex flex-col gap-2.5 rounded-card border-2 border-ink bg-surface p-4" aria-label="Why this slot?">
      <span className="label text-subtle">Why this slot?</span>
      <div className="flex flex-col gap-0.5">
        <span className="font-display text-[20px] font-semibold leading-tight">{item.title}</span>
        <span className="figure text-sm text-muted">{when}</span>
      </div>
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-[18px] text-[13px] leading-[1.45] text-ink-2">
        {reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {editable && item.blockId && (
        <>
          {moving === item.blockId ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                onMove(item.blockId!, value);
                setMoving(null);
              }}
            >
              <label htmlFor="move-to" className="text-[13px] font-semibold">
                New start time
              </label>
              <input id="move-to" type="datetime-local" className="input h-[38px]" value={value} onChange={(e) => setValue(e.target.value)} required />
              <div className="flex gap-2">
                <button type="submit" className="h-[38px] flex-1 rounded-input bg-primary text-[13px] font-semibold text-surface" disabled={busy}>
                  Move here
                </button>
                <button type="button" className="h-[38px] flex-1 rounded-input border border-line-2 bg-surface text-[13px]" onClick={() => setMoving(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                className="h-[38px] flex-1 rounded-input bg-primary text-[13px] font-semibold text-surface disabled:opacity-60"
                disabled={busy}
                onClick={() => onKeep(item.blockId!)}
              >
                Keep
              </button>
              <button
                type="button"
                className="h-[38px] flex-1 rounded-input border border-line-2 bg-surface text-[13px] font-medium hover:bg-bg"
                disabled={busy}
                onClick={() => {
                  setValue(toLocalIso(item.start, tz));
                  setMoving(item.blockId!);
                }}
              >
                Move…
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

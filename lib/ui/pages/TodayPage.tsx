import { todayItems } from '../../dashboard/metrics';
import { addLocalDays, formatDayTime, formatDuration, formatTimeRange, localDateOf, zonedToUtc } from '../../time';
import { ProgressBar } from '../PlanBits';
import { STATUS_PILL, useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** FR8.1: planned vs actual timeline, current block, next block. */
export function TodayPage() {
  const repo = useRepo();
  const { data, error } = useLoad(async () => {
    const now = Date.now();
    const profile = await repo.getProfile();
    const tz = profile.timezone;
    const d = localDateOf(now, tz);
    const r = { from: new Date(zonedToUtc(d, 0, tz)).toISOString(), to: new Date(zonedToUtc(addLocalDays(d, 2), 0, tz)).toISOString() };
    const [blocks, tasks, prot] = await Promise.all([repo.listBlocks(r), repo.listTasks(), repo.listProtected(r)]);
    const checkins = await repo.listCheckins(blocks.map((b) => b.id));
    return { now, tz, d, blocks, tasks, prot, checkins };
  }, []);

  if (error) return <p role="alert" className="text-sm text-warn-ink">{error}</p>;
  if (!data) return <p className="text-sm text-subtle">Loading…</p>;
  const { now, tz, d, blocks, tasks, prot, checkins } = data;
  const title = new Map(tasks.map((t) => [t.id, t.title]));
  const open = blocks.filter((b) => b.status === 'planned' || b.status === 'active');
  const current = open.find((b) => Date.parse(b.start_at) <= now && Date.parse(b.end_at) > now);
  const next = open.filter((b) => Date.parse(b.start_at) > now).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))[0];
  const items = todayItems(blocks, tasks, prot, tz, now);
  const actual = new Map<string, number>();
  for (const c of checkins) if (c.actual_minutes !== null && (c.status === 'done' || c.status === 'partial')) actual.set(c.block_id, c.actual_minutes);

  return (
    <div className="flex max-w-[1100px] flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 font-display text-[28px] font-semibold">Today</h1>
        <span className="text-sm text-subtle">
          {DAY_NAMES[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()]} {d.day} {MONTHS[d.month - 1]}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-3">
        <section className="card flex flex-col gap-2 p-[18px]" aria-label="Current block">
          <span className="label-caps text-primary">{current ? `Now · ${formatTimeRange(Date.parse(current.start_at), Date.parse(current.end_at), tz)}` : 'Now'}</span>
          <span className="font-display text-xl font-semibold">{current ? title.get(current.task_id) : 'Nothing scheduled right now'}</span>
          {current && (
            <>
              <ProgressBar value={(now - Date.parse(current.start_at)) / (Date.parse(current.end_at) - Date.parse(current.start_at))} />
              <span className="text-xs text-subtle">{formatDuration((Date.parse(current.end_at) - now) / 60_000)} left</span>
            </>
          )}
        </section>
        <section className="card flex flex-col gap-2 p-[18px]" aria-label="Next block">
          <span className="label-caps text-subtle">Up next</span>
          <span className="font-display text-xl font-semibold">{next ? title.get(next.task_id) : 'Nothing else planned'}</span>
          {next && (
            <span className="text-[13px] text-muted">
              {formatDayTime(Date.parse(next.start_at), tz, now)} · {formatDuration((Date.parse(next.end_at) - Date.parse(next.start_at)) / 60_000)}
            </span>
          )}
        </section>
      </div>
      <section className="card flex flex-col gap-2.5 p-[18px]" aria-labelledby="pva">
        <h2 id="pva" className="m-0 text-base font-semibold">
          Planned vs actual
        </h2>
        {items.length === 0 && <p className="m-0 text-sm text-subtle">Nothing planned today.</p>}
        {items.map((t) => (
          <div key={t.key} className="flex flex-wrap items-center gap-3.5 border-b border-divider py-2 last:border-b-0">
            <span className="w-[120px] text-[13px] font-semibold">{t.time}</span>
            <span className="min-w-[160px] flex-1 text-sm text-ink-2">
              {t.title}
              {t.moved ? ' (moved)' : ''}
            </span>
            <span className="w-[110px] text-[13px] text-muted">{actual.has(t.key) ? `Logged ${formatDuration(actual.get(t.key)!)}` : ''}</span>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_PILL[t.status] ?? 'bg-fill text-ink-3'}`}>{t.status}</span>
          </div>
        ))}
      </section>
    </div>
  );
}

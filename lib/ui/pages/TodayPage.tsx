import { todayItems } from '../../dashboard/metrics';
import { addLocalDays, formatDay, formatDuration, formatTime, localDateOf, zonedToUtc } from '../../time';
import { ProgressBar } from '../PlanBits';
import { Strip, Tag, type StripState } from '../Strip';
import { STATUS_PILL, useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const STATUS_STRIP: Record<string, StripState> = {
  Done: 'done',
  Partly: 'partly',
  'In progress': 'now',
  Planned: 'planned',
  Protected: 'free',
  Skipped: 'skipped',
  Missed: 'skipped',
};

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
        <h1 className="m-0 font-display text-[34px] font-bold leading-none tracking-tight">Today</h1>
        <span className="text-[15px] text-subtle">
          {DAY_NAMES[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()]} {d.day} {MONTHS[d.month - 1]}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="label text-muted">Right now</span>
          {current ? (
            <Strip
              size="lg"
              state="now"
              aria-label="Current block"
              times={[formatTime(Date.parse(current.start_at), tz), formatTime(Date.parse(current.end_at), tz)]}
              title={title.get(current.task_id) ?? 'Task'}
              aside={<Tag tone="now">Now</Tag>}
            >
              <div className="mt-1 flex flex-col gap-1.5">
                <ProgressBar live value={(now - Date.parse(current.start_at)) / (Date.parse(current.end_at) - Date.parse(current.start_at))} />
                <span className="text-[13px] text-subtle">{formatDuration((Date.parse(current.end_at) - now) / 60_000)} left</span>
              </div>
            </Strip>
          ) : (
            <div className="card p-4 font-display text-[20px] font-semibold" aria-label="Current block">
              Nothing scheduled right now
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="label text-muted">Up next</span>
          {next ? (
            <Strip
              size="lg"
              state="planned"
              aria-label="Next block"
              times={[formatTime(Date.parse(next.start_at), tz), formatTime(Date.parse(next.end_at), tz)]}
              title={title.get(next.task_id) ?? 'Task'}
              aside={
                <>
                  {formatDay(Date.parse(next.start_at), tz, now) !== 'Today' && <Tag>{formatDay(Date.parse(next.start_at), tz, now)}</Tag>}
                  <span className="text-xs text-subtle">{formatDuration((Date.parse(next.end_at) - Date.parse(next.start_at)) / 60_000)}</span>
                </>
              }
            />
          ) : (
            <div className="card p-4 font-display text-[20px] font-semibold" aria-label="Next block">
              Nothing else planned
            </div>
          )}
        </div>
      </div>
      <section className="card flex flex-col gap-2.5 p-[18px]" aria-labelledby="pva">
        <h2 id="pva" className="m-0 font-display text-[19px] font-semibold">
          Planned vs actual
        </h2>
        {items.length === 0 && <p className="m-0 text-sm text-subtle">Nothing planned today.</p>}
        <div className="flex flex-col gap-1.5">
          {items.map((t) => {
            const [from, to] = t.time.split('–');
            return (
              <Strip
                key={t.key}
                state={STATUS_STRIP[t.status] ?? 'planned'}
                times={[from ?? t.time, to]}
                title={t.moved ? `${t.title} (moved)` : t.title}
                aside={
                  <>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_PILL[t.status] ?? 'bg-fill text-ink-3'}`}>{t.status}</span>
                    {actual.has(t.key) && <span className="text-xs text-muted">Logged {formatDuration(actual.get(t.key)!)}</span>}
                  </>
                }
              />
            );
          })}
        </div>
      </section>
    </div>
  );
}

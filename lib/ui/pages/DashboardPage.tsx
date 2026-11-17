import { useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts';
import { categories, dailyBars, heatmap, HEAT_HOURS, kpis, periodRange, todayItems, type Period } from '../../dashboard/metrics';
import { parseSettings } from '../../planning/settings';
import { DAY, formatDuration } from '../../time';
import { colors, heatColor } from '../tokens';
import { STATUS_PILL, useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function hours(min: number) {
  const h = Math.round((min / 60) * 10) / 10;
  return `${h}h`;
}

async function loadDashboard(repo: ReturnType<typeof useRepo>, period: Period) {
  const now = Date.now();
  const profile = await repo.getProfile();
  const tz = profile.timezone;
  const range = periodRange(period, now, tz);
  const prev = periodRange(period, now, tz, -1);
  const from = Math.min(prev.start, now - 61 * DAY);
  const r = { from: new Date(from).toISOString(), to: new Date(range.end).toISOString() };
  const [blocks, tasks, prot, rules, stats, checkins] = await Promise.all([
    repo.listBlocks(r),
    repo.listTasks(),
    repo.listProtected(r),
    repo.listRules(),
    repo.listStats(),
    repo.listCheckinsSince(r.from),
  ]);
  return { now, tz, range, prev, blocks, tasks, prot, rules, stats, checkins, settings: parseSettings(profile.settings) };
}
type Data = Awaited<ReturnType<typeof loadDashboard>>;

/** Design: docs/ui/source/dashboard.dc.html (FR8.1–FR8.3). */
export function DashboardPage() {
  const repo = useRepo();
  const [period, setPeriod] = useState<Period>('week');
  const { data, error, loading } = useLoad(() => loadDashboard(repo, period), [period]);

  const label = (() => {
    if (!data) return '';
    const first = data.range.days[0]!;
    const last = data.range.days.at(-1)!;
    const day = (d: typeof first) => `${DOW[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()]} ${d.day}`;
    return `${day(first)}${first.month !== last.month ? ` ${MONTHS[first.month - 1]}` : ''} – ${day(last)} ${MONTHS[last.month - 1]}`;
  })();

  return (
    <div className="flex max-w-[1100px] flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 font-display text-[28px] font-semibold">{period === 'week' ? 'This week' : 'Last 30 days'}</h1>
          <span className="text-sm text-subtle">{label}</span>
        </div>
        <div role="group" aria-label="Period" className="flex rounded-btn bg-track p-[3px]">
          {(['week', 'month'] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => setPeriod(p)}
              className={`h-[34px] rounded-input px-4 text-[13px] ${period === p ? 'bg-surface font-semibold text-ink' : 'font-medium text-muted'}`}
            >
              {p === 'week' ? 'Week' : 'Month'}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      {loading && !data && <p className="m-0 text-sm text-subtle">Loading…</p>}
      {data && <DashboardBody data={data} period={period} />}
    </div>
  );
}

function DashboardBody({ data, period }: { data: Data; period: Period }) {
  const { now, tz, range, prev, blocks, tasks, prot, rules, stats, checkins } = data;
  const k = kpis(blocks, checkins, prot, range, prev, tz, now);
  const bars = dailyBars(blocks, checkins, range, tz, period);
  const heat = heatmap(stats, rules, tz, now);
  const cats = categories(blocks, checkins, tasks, range, tz);
  const today = todayItems(blocks, tasks, prot, tz, now);
  const delta = k.completion.delta;

  const cards = [
    {
      label: 'Completion rate',
      value: k.completion.rate === null ? '–' : `${Math.round(k.completion.rate * 100)}%`,
      note:
        delta === null
          ? k.completion.rate === null
            ? 'No finished blocks yet'
            : `No data for the previous ${period}`
          : `${delta >= 0 ? '+' : '−'}${Math.abs(Math.round(delta * 100))}% vs last ${period}`,
      tone: delta !== null && delta >= 0 ? 'text-primary-ink' : 'text-muted',
    },
    {
      label: 'Focus hours',
      value: `${hours(k.focus.doneMinutes).replace('h', '')} / ${hours(k.focus.plannedMinutes)}`,
      note: k.focus.rescheduledMinutes ? `${hours(k.focus.rescheduledMinutes)} rescheduled, none dropped` : 'Nothing rescheduled',
      tone: 'text-muted',
    },
    {
      label: 'Productive-day streak',
      value: `${k.streak.current} day${k.streak.current === 1 ? '' : 's'}`,
      note: `Best: ${k.streak.best} day${k.streak.best === 1 ? '' : 's'}`,
      tone: 'text-muted',
    },
    {
      label: 'Rest honored',
      value: hours(k.rest.minutes),
      note: k.rest.labels.length ? k.rest.labels.slice(0, 3).join(', ') : 'No free time booked',
      tone: 'text-free-ink',
    },
  ];

  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
        {cards.map((c) => (
          <div key={c.label} className="card flex flex-col gap-1.5 px-[18px] py-4">
            <span className="text-[13px] text-subtle">{c.label}</span>
            <span className="font-display text-[30px] font-semibold">{c.value}</span>
            <span className={`text-xs ${c.tone}`}>{c.note}</span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-3">
        <section className="card flex flex-col gap-3.5 p-[18px]" aria-labelledby="pvd">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="pvd" className="m-0 text-base font-semibold">
              Planned vs done (hours)
            </h2>
            <div className="flex gap-3.5 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-chart-planned" aria-hidden="true" />
                Planned
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" aria-hidden="true" />
                Done
              </span>
            </div>
          </div>
          <div className="h-[200px]" role="img" aria-label={`Planned vs done hours per day: ${bars.map((b) => `${b.label} ${b.doneHours} of ${b.plannedHours}`).join(', ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} barGap={3} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: colors.line.DEFAULT }}
                  tick={{ fontSize: 12, fill: colors.subtle }}
                  interval={period === 'week' ? 0 : 4}
                />
                <Tooltip
                  cursor={{ fill: colors.fill }}
                  formatter={(v: unknown, name: unknown) => [`${String(v)}h`, name === 'plannedHours' ? 'Planned' : 'Done']}
                  contentStyle={{ borderRadius: 8, borderColor: colors.line.DEFAULT, fontSize: 12 }}
                />
                <Bar dataKey="plannedHours" fill={colors.chart.planned} radius={[3, 3, 0, 0]} maxBarSize={period === 'week' ? 12 : 6} />
                <Bar dataKey="doneHours" fill={colors.primary.DEFAULT} radius={[3, 3, 0, 0]} maxBarSize={period === 'week' ? 12 : 6} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="card flex flex-col gap-3 p-[18px]" aria-labelledby="best-hours">
          <div className="flex items-center justify-between">
            <h2 id="best-hours" className="m-0 text-base font-semibold">
              Best hours to focus
            </h2>
            <span className="text-xs text-subtle">completion rate</span>
          </div>
          <div className="flex gap-1.5 pl-10" aria-hidden="true">
            {HEAT_HOURS.map((h) => (
              <span key={h} className="flex-1 text-center text-[11px] text-subtle">
                {h}
              </span>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            {heat.map((row) => (
              <div key={row.weekday} className="flex items-center gap-1.5">
                <span className="w-[34px] text-xs text-muted">{row.label}</span>
                {row.cells.map((c) => {
                  const tip = c.off
                    ? `${row.label} ${c.hour}:00 · off time`
                    : c.rate === null
                      ? `${row.label} ${c.hour}:00 · no data yet`
                      : `${row.label} ${c.hour}:00 · ${Math.round(c.rate * 100)}% (${c.samples} blocks)`;
                  return (
                    <div
                      key={c.hour}
                      title={tip}
                      aria-label={tip}
                      role="img"
                      className={`h-[22px] flex-1 rounded ${c.off ? 'bg-off-cell' : c.rate === null ? 'bg-fill' : ''}`}
                      style={!c.off && c.rate !== null ? { background: heatColor(c.rate) } : undefined}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 pl-10 text-xs text-subtle">
            <span>0%</span>
            <div className="h-2 w-[120px] rounded-full bg-heat-scale" aria-hidden="true" />
            <span>100%</span>
            <span className="ml-auto">Grey = off time</span>
          </div>
        </section>

        <section className="card flex flex-col gap-3.5 p-[18px]" aria-labelledby="by-cat">
          <h2 id="by-cat" className="m-0 text-base font-semibold">
            Completion by category
          </h2>
          {cats.length === 0 && <p className="m-0 text-sm text-subtle">Finish a few blocks to see this.</p>}
          {cats.map((c) => (
            <div key={c.name} className="flex flex-col gap-1.5">
              <div className="flex justify-between text-[13px]">
                <span className="font-medium">{c.name}</span>
                <span className="text-muted">
                  {Math.round(c.rate * 100)}% · {formatDuration(c.doneMinutes)}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-track">
                <div className="h-2 rounded-full bg-primary" style={{ width: `${Math.round(c.rate * 100)}%` }} />
              </div>
            </div>
          ))}
        </section>

        <section className="card flex flex-col gap-3 p-[18px]" aria-labelledby="insights">
          <div className="flex items-center justify-between">
            <h2 id="insights" className="m-0 text-base font-semibold">
              AI insights
            </h2>
            <span className="text-xs text-subtle">Weekly</span>
          </div>
          <p className="m-0 text-sm leading-normal text-ink-2">
            Weekly insights — what went well, where time leaked and what to change — arrive in the next update. They'll be written by
            your insights model every Sunday evening.
          </p>
        </section>
      </div>

      <section className="card flex flex-col gap-2.5 p-[18px]" aria-labelledby="today-list">
        <h2 id="today-list" className="m-0 text-base font-semibold">
          Today
        </h2>
        {today.length === 0 && <p className="m-0 text-sm text-subtle">Nothing planned today. Plan your day in the side panel chat.</p>}
        {today.map((t) => (
          <div key={t.key} className="flex flex-wrap items-center gap-3.5 border-b border-divider py-2 last:border-b-0">
            <span className="w-[120px] text-[13px] font-semibold">{t.time}</span>
            <span className="min-w-[160px] flex-1 text-sm text-ink-2">
              {t.title}
              {t.moved ? ' (moved)' : ''}
            </span>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_PILL[t.status] ?? 'bg-fill text-ink-3'}`}>{t.status}</span>
          </div>
        ))}
      </section>
    </>
  );
}


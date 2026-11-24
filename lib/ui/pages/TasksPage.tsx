import { useState } from 'react';
import { completeTask, dropTask } from '../../planning/actions';
import { replan } from '../../planning/replan';
import { formatDayTime, formatDuration } from '../../time';
import { notifyPlanChanged } from '../bus';
import { openSidePanel } from '../extension';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

/** FR8.5: tasks created in chat — progress, deadlines, mark done / drop. */
export function TasksPage() {
  const repo = useRepo();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { data, error, reload } = useLoad(async () => {
    const [profile, tasks] = await Promise.all([repo.getProfile(), repo.listTasks()]);
    return { tz: profile.timezone, now: Date.now(), tasks };
  }, []);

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

  const open = data?.tasks.filter((t) => t.status === 'open') ?? [];
  const finished = (data?.tasks.filter((t) => t.status !== 'open') ?? []).slice(-15).reverse();

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 font-display text-[34px] font-bold leading-none tracking-tight">Tasks</h1>
          <span className="text-sm text-subtle">Add or change tasks by chatting in the side panel.</span>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary h-10" onClick={() => void openSidePanel()}>
            Open chat
          </button>
          <button type="button" className="btn-primary h-10" disabled={busy} onClick={() => void act(() => replan(repo, Date.now()), 'Plan updated.')}>
            Re-plan
          </button>
        </div>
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

      {/* Wide screens: open tasks on the left, finished & dropped in a narrower column on the right. */}
      <div className={`grid grid-cols-1 items-start gap-5 ${finished.length > 0 ? 'xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}`}>
        <section className="card flex flex-col p-[18px]" aria-labelledby="open-tasks">
          <h2 id="open-tasks" className="m-0 mb-2 font-display text-[19px] font-semibold">
            Open ({open.length})
          </h2>
          {data && open.length === 0 && <p className="m-0 text-sm text-subtle">No open tasks. Tell FocusPilot what you need to get done.</p>}
          {open.map((t) => {
            const done = Math.max(0, t.est_minutes - t.remaining_minutes);
            const pct = t.est_minutes ? Math.round((done / t.est_minutes) * 100) : 0;
            return (
              <div key={t.id} className="flex flex-wrap items-center gap-4 border-b border-divider py-3 last:border-b-0">
                <div className="flex min-w-[220px] flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{t.title}</span>
                    <span className="rounded-full bg-fill px-2 py-[2px] text-xs font-medium text-muted">{t.category}</span>
                    {t.priority <= 2 && <span className="rounded-full bg-primary-soft px-2 py-[2px] text-xs font-semibold text-primary-ink">Priority {t.priority}</span>}
                  </span>
                  <span className="text-[13px] text-muted">
                    {formatDuration(t.remaining_minutes)} left of {formatDuration(t.est_minutes)}
                    {t.deadline_at && data ? ` · due ${formatDayTime(Date.parse(t.deadline_at), data.tz, data.now, true)}` : ''}
                  </span>
                </div>
                <div className="flex w-[160px] flex-col gap-1">
                  <div className="h-1.5 overflow-hidden rounded-full bg-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.title} progress`}>
                    <div className="h-1.5 bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-xs text-subtle">{pct}% done</span>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" className="h-9 rounded-input border border-line-2 bg-surface px-3 text-[13px] hover:bg-bg" disabled={busy} onClick={() => void act(() => completeTask(repo, Date.now(), t.id), `“${t.title}” marked done.`)}>
                    Mark done
                  </button>
                  <button
                    type="button"
                    className="h-9 rounded-input border border-warn-line bg-surface px-3 text-[13px] text-warn-ink hover:bg-warn-soft"
                    disabled={busy}
                    onClick={() => window.confirm(`Drop “${t.title}”? Its planned blocks will be removed.`) && void act(() => dropTask(repo, Date.now(), t.id), `“${t.title}” dropped.`)}
                  >
                    Drop
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        {finished.length > 0 && (
          <section className="card flex flex-col p-[18px]" aria-labelledby="finished-tasks">
            <h2 id="finished-tasks" className="m-0 mb-2 font-display text-[19px] font-semibold">
              Finished &amp; dropped
            </h2>
            {finished.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3 border-b border-divider py-2 text-sm last:border-b-0">
                <span className={t.status === 'dropped' ? 'text-subtle line-through' : 'text-ink-2'}>{t.title}</span>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${t.status === 'done' ? 'bg-primary-soft text-primary-ink' : 'bg-fill text-muted'}`}>
                  {t.status === 'done' ? 'Done' : 'Dropped'}
                </span>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

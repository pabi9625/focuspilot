import { useState } from 'react';
import { applyInsightSuggestions } from '../../insights/apply';
import { parseInsightContent, type BulletTone } from '../../insights/content';
import { currentWeek, generateWeeklyInsight } from '../../insights/run';
import { keyStore } from '../../llm';
import { notifyPlanChanged } from '../bus';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Bullet marks (dashboard.dc.html): ↑ improvement, ! time leak, ✓ went well. */
const MARK: Record<BulletTone, { mark: string; cls: string; label: string }> = {
  up: { mark: '↑', cls: 'bg-primary-soft text-primary-ink', label: 'Improve' },
  warn: { mark: '!', cls: 'bg-warn-soft text-warn-ink', label: 'Time leak' },
  good: { mark: '✓', cls: 'bg-free-soft text-free-ink', label: 'Went well' },
};

function generatedLabel(iso: string, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const wd = DOW.find((d) => get('weekday').startsWith(d)) ?? get('weekday');
  return `Generated ${wd} ${get('day')} ${MONTHS[Number(get('month')) - 1] ?? ''}`;
}

async function loadInsight(repo: ReturnType<typeof useRepo>) {
  const [profile, rows, insightsRole, agentRole] = await Promise.all([
    repo.getProfile(),
    repo.listInsights(1),
    keyStore.resolveRole('insights'),
    keyStore.resolveRole('agent'),
  ]);
  const row = rows[0] ?? null;
  return { tz: profile.timezone, row, content: row ? parseInsightContent(row.content) : null, llm: insightsRole ?? agentRole };
}

/** Dashboard "AI insights" card (FR8.4): weekly bullets + "Apply suggestions to next week". */
export function InsightsCard() {
  const repo = useRepo();
  const { data, error, reload } = useLoad(() => loadInsight(repo), []);
  const [busy, setBusy] = useState<'apply' | 'generate' | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const apply = async () => {
    if (!data?.row) return;
    setBusy('apply');
    setMessage(null);
    try {
      const r = await applyInsightSuggestions(repo, data.row, Date.now());
      setMessage(`Applied ${r.applied} suggestion${r.applied === 1 ? '' : 's'}. Your plan was updated — see the Calendar for where work moved.`);
      notifyPlanChanged();
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const generate = async () => {
    if (!data?.llm) return;
    setBusy('generate');
    setMessage(null);
    try {
      const r = await generateWeeklyInsight(repo, Date.now(), data.llm, currentWeek(Date.now(), data.tz));
      if (r.status === 'no_data') setMessage('Nothing planned this week yet — insights need at least one planned block.');
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const content = data?.content ?? null;
  const applied = content?.appliedAt != null;

  return (
    <section className="card flex flex-col gap-3 p-[18px]" aria-labelledby="insights" aria-busy={busy !== null}>
      <div className="flex items-center justify-between gap-2">
        <h2 id="insights" className="m-0 font-display text-[19px] font-semibold">
          AI insights
        </h2>
        <span className="text-xs text-subtle">{data?.row ? generatedLabel(data.row.created_at, data.tz) : 'Weekly'}</span>
      </div>

      {error && <p className="m-0 text-sm text-warn-ink">{error}</p>}

      {content?.bullets.map((b, i) => (
        <div key={i} className="flex items-start gap-2.5">
          <span aria-label={MARK[b.tone].label} className={`flex h-[22px] w-[22px] flex-none items-center justify-center rounded-md text-xs font-bold ${MARK[b.tone].cls}`}>
            {MARK[b.tone].mark}
          </span>
          <span className="text-sm leading-normal text-ink-2">{b.text}</span>
        </div>
      ))}

      {data && !content && (
        <p className="m-0 text-sm leading-normal text-ink-2">
          {data.llm
            ? 'Your weekly review — what went well, where time leaked and what to change — is written every Sunday evening.'
            : 'Choose an insights model in Settings → AI providers to get a weekly review every Sunday evening.'}
        </p>
      )}

      {content && content.suggestions.length > 0 && (
        <button
          type="button"
          disabled={applied || busy !== null}
          title={applied ? undefined : content.suggestions.map((s) => `• ${s.text}`).join('\n')}
          onClick={() => void apply()}
          className="h-9 self-start rounded-input border border-partly bg-primary-soft px-3.5 text-[13px] font-semibold text-primary-ink hover:bg-planned disabled:cursor-default disabled:opacity-70"
        >
          {busy === 'apply' ? 'Applying…' : applied ? 'Applied to next week ✓' : 'Apply suggestions to next week'}
        </button>
      )}

      {data?.llm && (
        <button type="button" disabled={busy !== null} onClick={() => void generate()} className="self-start text-[13px] font-semibold text-primary hover:underline disabled:opacity-60">
          {busy === 'generate' ? 'Writing insights…' : content ? 'Refresh with this week so far' : 'Generate for this week so far'}
        </button>
      )}

      {message && (
        <p role="status" className="m-0 text-[13px] text-ink-3">
          {message}
        </p>
      )}
    </section>
  );
}

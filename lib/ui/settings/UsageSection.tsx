import { monthStartIso, summarizeUsage, type UsageSummary } from '../../llm/usage-summary';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

const fmt = new Intl.NumberFormat();

function Tile({ label, summary }: { label: string; summary: UsageSummary }) {
  return (
    <div className="flex flex-col gap-1 border-l-2 border-line-2 py-1 pl-4">
      <span className="text-sm font-medium text-muted">{label}</span>
      <span className="figure text-[26px] font-bold leading-none text-ink">{fmt.format(summary.totalTokens)}</span>
      <span className="text-[13px] tabular-nums text-ink-3">
        {fmt.format(summary.promptTokens)} in · {fmt.format(summary.completionTokens)} out · {fmt.format(summary.calls)} call
        {summary.calls === 1 ? '' : 's'}
      </span>
    </div>
  );
}

/** Settings → AI usage: token totals reported by your providers (FR-AI8). */
export function UsageSection() {
  const repo = useRepo();
  const { data, error, loading } = useLoad(async () => {
    const profile = await repo.getProfile();
    const [all, month] = await Promise.all([repo.usageTotals(null), repo.usageTotals(monthStartIso(Date.now(), profile.timezone))]);
    return { all: summarizeUsage(all), month: summarizeUsage(month) };
  }, [repo]);

  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="usage-title">
      <h2 id="usage-title" className="m-0 font-display text-[22px] font-semibold leading-tight">
        AI usage
      </h2>
      {error ? (
        <p role="alert" className="m-0 text-[13px] text-warn-ink">
          {error}
        </p>
      ) : !data ? (
        <p className="m-0 text-[13px] text-subtle">{loading ? 'Loading…' : ''}</p>
      ) : data.all.calls === 0 ? (
        <p className="m-0 text-sm text-ink-3">No AI calls yet. Token counts show up here after your first chat.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Tile label="This month" summary={data.month} />
            <Tile label="All time" summary={data.all} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <caption className="sr-only">All-time tokens by provider and model</caption>
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Model
                  </th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                    Calls
                  </th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                    In
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Out
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.all.rows.map((r) => (
                  <tr key={`${r.provider}/${r.model}`} className="border-b border-divider last:border-b-0">
                    <td className="max-w-0 py-1.5 pr-3">
                      <span className="block truncate text-ink" title={r.model}>
                        {r.model}
                      </span>
                      <span className="text-xs text-subtle">{r.provider}</span>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-ink-2">{fmt.format(r.calls)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-ink-2">{fmt.format(r.prompt_tokens)}</td>
                    <td className="py-1.5 text-right tabular-nums text-ink-2">{fmt.format(r.completion_tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="m-0 text-xs text-subtle">
        Counts come from your AI providers and include chat and weekly insights. FocusPilot doesn&apos;t track cost — see your provider&apos;s dashboard for billing.
      </p>
    </section>
  );
}

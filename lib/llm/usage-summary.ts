import { localDateOf, zonedToUtc } from '../time';

/** Usage totals for one provider/model (shape of the usage_totals() RPC row). */
export type UsageTotal = { provider: string; model: string; prompt_tokens: number; completion_tokens: number; calls: number };

export type UsageSummary = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  calls: number;
  /** Per provider/model, most tokens first. */
  rows: (UsageTotal & { total: number })[];
};

/** Pure: totals plus rows sorted by total tokens (ties by provider, then model). */
export function summarizeUsage(rows: UsageTotal[]): UsageSummary {
  const sorted = rows
    .map((r) => ({ ...r, total: r.prompt_tokens + r.completion_tokens }))
    .sort((a, b) => b.total - a.total || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const promptTokens = sorted.reduce((n, r) => n + r.prompt_tokens, 0);
  const completionTokens = sorted.reduce((n, r) => n + r.completion_tokens, 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    calls: sorted.reduce((n, r) => n + r.calls, 0),
    rows: sorted,
  };
}

/** Pure: start of the current calendar month in the user's timezone, as an ISO string. */
export function monthStartIso(now: number, tz: string): string {
  const d = localDateOf(now, tz);
  return new Date(zonedToUtc({ year: d.year, month: d.month, day: 1 }, 0, tz)).toISOString();
}

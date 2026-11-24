import { useCallback, useEffect, useState } from 'react';
import { onPlanChanged } from './bus';

/** Load async data; reloads when deps change and whenever the plan changes anywhere. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => onPlanChanged(reload), [reload]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fn()
      .then((d) => {
        if (!active) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version]);

  return { data, error, loading, reload };
}

/** Pill colours for block statuses (dashboard.dc.html "Today"). */
export const STATUS_PILL: Record<string, string> = {
  Done: 'bg-primary-soft text-primary-ink',
  Partly: 'bg-planned text-primary-ink',
  'In progress': 'bg-beacon-soft text-beacon-ink',
  Planned: 'bg-fill text-ink-3',
  Protected: 'bg-free-soft text-free-ink',
  Skipped: 'bg-warn-soft text-warn-ink',
  Missed: 'bg-warn-soft text-warn-ink',
};

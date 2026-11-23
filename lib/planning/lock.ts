/**
 * Run `fn` exclusively across every extension context (service worker, side panel, popup).
 * They share one origin, so the Web Locks API serializes them; without it (old runtimes, tests
 * without `navigator.locks`) we fall back to a per-context queue.
 *
 * Re-plans read the current blocks, then delete and insert. Two at once would both fill the same
 * free time and leave overlapping blocks, so every re-plan and calendar write-back goes through here.
 */
const queues = new Map<string, Promise<unknown>>();

export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks?.request) return locks.request(`focuspilot:${name}`, fn) as Promise<T>;
  const prev = queues.get(name) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  queues.set(
    name,
    run.catch(() => undefined),
  );
  return run;
}

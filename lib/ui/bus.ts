/** Cross-context "the plan changed" signal (pages ↔ background). */
export const PLAN_CHANGED = 'focuspilot:plan-changed';

export function notifyPlanChanged(): void {
  try {
    void chrome.runtime.sendMessage({ type: PLAN_CHANGED }).catch(() => undefined);
  } catch {
    // no listeners
  }
}

export function onPlanChanged(cb: () => void): () => void {
  const listener = (msg: unknown) => {
    if (typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === PLAN_CHANGED) cb();
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

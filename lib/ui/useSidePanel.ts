import { useCallback, useEffect, useState } from 'react';

/** Messages between extension pages and the side panel (open/close toggle). */
export const SIDEPANEL_STATE = 'focuspilot:sidepanel-state';
export const SIDEPANEL_CLOSE = 'focuspilot:sidepanel-close';

type StateMsg = { type: typeof SIDEPANEL_STATE; windowId: number; open: boolean };
type CloseMsg = { type: typeof SIDEPANEL_CLOSE; windowId: number };

function isMsg<T extends { type: string }>(msg: unknown, type: T['type']): msg is T {
  return typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === type;
}

function send(msg: StateMsg | CloseMsg) {
  try {
    void chrome.runtime.sendMessage(msg).catch(() => undefined);
  } catch {
    // no listeners
  }
}

async function panelOpen(windowId: number): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL], windowIds: [windowId] });
  return contexts.length > 0;
}

/**
 * Open/closed state of the FocusPilot side panel in this window, plus a toggle.
 * The window id is read up front so `chrome.sidePanel.open` runs straight from the click (it needs a user gesture).
 */
export function useSidePanelToggle() {
  const [windowId, setWindowId] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  const refresh = useCallback((id: number) => {
    void panelOpen(id).then(setOpen, () => undefined);
  }, []);

  useEffect(() => {
    let id: number | null = null;
    void chrome.windows.getCurrent().then((w) => {
      if (w.id === undefined) return;
      id = w.id;
      setWindowId(w.id);
      refresh(w.id);
    });
    const onMsg = (msg: unknown) => {
      if (isMsg<StateMsg>(msg, SIDEPANEL_STATE) && msg.windowId === id) setOpen(msg.open);
    };
    const recheck = () => id !== null && refresh(id);
    chrome.runtime.onMessage.addListener(onMsg);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    // Closing with the browser's own ✕ sends no event, so re-check now and then.
    const timer = window.setInterval(recheck, 3000);
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const toggle = useCallback(() => {
    if (windowId === null) return;
    if (open) {
      send({ type: SIDEPANEL_CLOSE, windowId });
      setOpen(false);
    } else {
      void chrome.sidePanel.open({ windowId }).then(() => setOpen(true), () => refresh(windowId));
    }
  }, [open, windowId, refresh]);

  return { open, toggle, ready: windowId !== null };
}

/** Called once by the side panel page: announces itself and closes when asked. */
export function registerSidePanel(): () => void {
  let id: number | null = null;
  void chrome.windows.getCurrent().then((w) => {
    if (w.id === undefined) return;
    id = w.id;
    send({ type: SIDEPANEL_STATE, windowId: w.id, open: true });
  });
  const onMsg = (msg: unknown) => {
    if (isMsg<CloseMsg>(msg, SIDEPANEL_CLOSE) && msg.windowId === id) window.close();
  };
  const onHide = () => id !== null && send({ type: SIDEPANEL_STATE, windowId: id, open: false });
  chrome.runtime.onMessage.addListener(onMsg);
  window.addEventListener('pagehide', onHide);
  return () => {
    chrome.runtime.onMessage.removeListener(onMsg);
    window.removeEventListener('pagehide', onHide);
  };
}

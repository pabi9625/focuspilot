import { useCallback, useEffect, useRef, useState } from 'react';

/** Messages between extension pages and the side panel (open/close toggle). */
export const SIDEPANEL_STATE = 'focuspilot:sidepanel-state';
export const SIDEPANEL_CLOSE = 'focuspilot:sidepanel-close';
export const SIDEPANEL_PING = 'focuspilot:sidepanel-ping';

type StateMsg = { type: typeof SIDEPANEL_STATE; windowId: number; open: boolean };
type CloseMsg = { type: typeof SIDEPANEL_CLOSE; windowId: number };
type PingMsg = { type: typeof SIDEPANEL_PING; windowId: number };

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

/** After a click, polling can still see the old state while the panel loads or unloads; trust the click this long. */
const SETTLE_MS = 2500;

type SidePanelApi = typeof chrome.sidePanel & {
  close?: (opts: { windowId: number }) => Promise<void>;
  onOpened?: chrome.events.Event<(info: { windowId: number }) => void>;
  onClosed?: chrome.events.Event<(info: { windowId: number }) => void>;
};
const sidePanelApi = () => chrome.sidePanel as SidePanelApi;

async function panelOpen(windowId: number): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL] });
  if (contexts.some((c) => c.windowId === windowId)) return true;
  // Edge reports side panels with windowId -1, so ask the panel which window it is in.
  if (!contexts.some((c) => c.windowId === undefined || c.windowId < 0)) return false;
  try {
    const reply: unknown = await chrome.runtime.sendMessage({ type: SIDEPANEL_PING, windowId } satisfies PingMsg);
    return reply === true;
  } catch {
    return false; // no panel answered
  }
}

/**
 * Open/closed state of the FocusPilot side panel in this window, plus a toggle.
 * The window id is read up front so `chrome.sidePanel.open` runs straight from the click (it needs a user gesture).
 */
export function useSidePanelToggle() {
  const [windowId, setWindowId] = useState<number | null>(null);
  const [open, setOpenState] = useState(false);
  /** The state the last click asked for, and until when polling may not override it. */
  const pending = useRef<{ open: boolean; until: number } | null>(null);

  /** Authoritative updates (the panel itself or the browser said so). */
  const setOpen = useCallback((v: boolean) => {
    pending.current = null;
    setOpenState(v);
  }, []);

  const refresh = useCallback((id: number) => {
    void panelOpen(id).then((v) => {
      const p = pending.current;
      if (p && Date.now() < p.until && v !== p.open) return; // still opening/closing
      pending.current = null;
      setOpenState(v);
    }, () => undefined);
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
    const onOpened = (info: { windowId: number }) => info.windowId === id && setOpen(true);
    const onClosed = (info: { windowId: number }) => info.windowId === id && setOpen(false);
    const api = sidePanelApi();
    const recheck = () => id !== null && refresh(id);
    chrome.runtime.onMessage.addListener(onMsg);
    api.onOpened?.addListener(onOpened);
    api.onClosed?.addListener(onClosed);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    // Older browsers send no event when the panel is closed with its own ✕, so re-check now and then.
    const timer = window.setInterval(recheck, 3000);
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg);
      api.onOpened?.removeListener(onOpened);
      api.onClosed?.removeListener(onClosed);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      window.clearInterval(timer);
    };
  }, [refresh, setOpen]);

  const toggle = useCallback(() => {
    if (windowId === null) return;
    const next = !open;
    pending.current = { open: next, until: Date.now() + SETTLE_MS };
    setOpenState(next);
    if (next) {
      void chrome.sidePanel.open({ windowId }).catch(() => {
        pending.current = null;
        refresh(windowId);
      });
    } else {
      const api = sidePanelApi();
      // Newer browsers can close the panel directly; otherwise ask the panel page to close itself.
      if (api.close) void api.close({ windowId }).catch(() => send({ type: SIDEPANEL_CLOSE, windowId }));
      else send({ type: SIDEPANEL_CLOSE, windowId });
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
  const onMsg = (msg: unknown, _sender: chrome.runtime.MessageSender, reply: (r: unknown) => void) => {
    if (isMsg<CloseMsg>(msg, SIDEPANEL_CLOSE) && msg.windowId === id) window.close();
    // Only the panel in the asked window answers; others stay silent so it can reply.
    else if (isMsg<PingMsg>(msg, SIDEPANEL_PING) && msg.windowId === id) reply(true);
  };
  const onHide = () => id !== null && send({ type: SIDEPANEL_STATE, windowId: id, open: false });
  chrome.runtime.onMessage.addListener(onMsg);
  window.addEventListener('pagehide', onHide);
  return () => {
    chrome.runtime.onMessage.removeListener(onMsg);
    window.removeEventListener('pagehide', onHide);
  };
}

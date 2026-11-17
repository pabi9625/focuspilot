import { defineBackground } from 'wxt/utils/define-background';
import { refreshCache } from '../lib/background/cache';
import { parseNotificationId, type Notifier } from '../lib/background/notify';
import { handleButton, handleClick, runTick, type BackgroundDeps } from '../lib/background/tick';
import { getSupabase } from '../lib/db/client';
import { SupabaseRepo } from '../lib/db/supabase-repo';
import { idbKV } from '../lib/local/kv';
import { PLAN_CHANGED } from '../lib/ui/bus';

// MV3 service worker: no important state in memory (it can be killed at any time).
// Everything lives in IndexedDB / Supabase, and every handler is idempotent.

const ALARM = 'focuspilot-tick';

const notifier: Notifier = {
  async show(id, c) {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('/icon/128.png'),
      title: c.title,
      message: c.message,
      ...(c.contextMessage ? { contextMessage: c.contextMessage } : {}),
      ...(c.buttons ? { buttons: c.buttons.map((title) => ({ title })) } : {}),
      requireInteraction: c.requireInteraction ?? false,
      priority: 2,
    });
  },
  async clear(id) {
    await chrome.notifications.clear(id);
  },
};

function broadcast() {
  void chrome.runtime.sendMessage({ type: PLAN_CHANGED }).catch(() => undefined);
}

/** Dependencies for a signed-in user, or null when signed out / not configured. */
async function deps(): Promise<BackgroundDeps | null> {
  try {
    const { data } = await getSupabase().auth.getSession();
    if (!data.session) return null;
  } catch {
    return null;
  }
  return { repo: new SupabaseRepo(), kv: idbKV, notifier, now: Date.now(), broadcast };
}

/** One tick at a time, even if the alarm and onStartup fire together. */
async function tick() {
  await navigator.locks.request('focuspilot-tick', { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    const d = await deps();
    if (d) await runTick(d).catch((e: unknown) => console.warn('FocusPilot tick failed', e instanceof Error ? e.message : e));
  });
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
}

/** Open the side panel (reliable fallback for notification buttons, FR4.9). */
async function openPanel() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (win.id === undefined) throw new Error('no window');
    await chrome.sidePanel.open({ windowId: win.id });
  } catch {
    // Not allowed without a user gesture on some versions → open the panel page in a small window.
    await chrome.windows.create({ url: chrome.runtime.getURL('/sidepanel.html'), type: 'popup', width: 420, height: 760 });
  }
}

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener((details) => {
    void ensureAlarm();
    if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
      void chrome.tabs.create({ url: chrome.runtime.getURL('/onboarding.html') });
    }
  });

  chrome.runtime.onStartup.addListener(() => {
    void ensureAlarm().then(tick);
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void tick();
  });

  chrome.notifications.onButtonClicked.addListener((id, button) => {
    void (async () => {
      const d = await deps();
      if (d) await handleButton(d, parseNotificationId(id), button, id);
    })();
  });

  chrome.notifications.onClicked.addListener((id) => {
    void openPanel();
    void (async () => {
      const d = await deps();
      if (d) await handleClick(d, parseNotificationId(id), id);
    })();
  });

  chrome.runtime.onMessage.addListener((msg: unknown) => {
    if (typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === PLAN_CHANGED) {
      void (async () => {
        const d = await deps();
        if (d) await refreshCache(d.repo, d.kv, Date.now()).catch(() => undefined);
      })();
    }
    return false;
  });

  void ensureAlarm();
});

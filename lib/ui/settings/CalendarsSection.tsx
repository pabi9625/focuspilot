import { useEffect, useState } from 'react';
import { chromeGoogleDeps, connectGoogleAccount, disconnectAccount, googleClientId, makePrimary } from '../../calendars/google';
import type { CalendarAccountRow } from '../../db/schema';
import { requestCalendarSync } from '../bus';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

function ago(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return 'Synced just now';
  if (min < 60) return `Synced ${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `Synced ${h}h ago` : `Synced ${Math.round(h / 24)}d ago`;
}

/** Settings → Calendars (settings.dc.html, FR1.1–FR1.4). */
export function CalendarsSection() {
  const repo = useRepo();
  const clientId = googleClientId();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const { data: accounts, reload } = useLoad(() => repo.listCalendarAccounts(), []);

  // Settings opened from a "Reconnect" notification → scroll here.
  useEffect(() => {
    if (location.hash === '#calendars') document.getElementById('calendars')?.scrollIntoView();
  }, []);

  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    setMessage(null);
    setMenu(null);
    try {
      await fn();
      setMessage(done);
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const connect = (reconnect?: CalendarAccountRow) =>
    clientId &&
    void run(
      reconnect?.id ?? 'connect',
      async () => {
        await connectGoogleAccount(repo, chromeGoogleDeps(clientId), reconnect?.email);
        requestCalendarSync();
      },
      reconnect ? `Reconnected ${reconnect.email}.` : 'Connected. Syncing your events…',
    );

  return (
    <section id="calendars" className="card flex flex-col gap-3 p-5" aria-labelledby="calendars-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="calendars-title" className="m-0 text-lg font-semibold">
          Calendars
        </h2>
        {clientId && (
          <div className="flex gap-2">
            {(accounts?.length ?? 0) > 0 && (
              <button type="button" className="btn-secondary h-10" disabled={busy !== null} onClick={() => void run('sync', async () => requestCalendarSync(), 'Sync started.')}>
                Sync now
              </button>
            )}
            <button type="button" className="btn-primary h-10" disabled={busy !== null} onClick={() => connect()}>
              {busy === 'connect' ? 'Connecting…' : '+ Connect Google account'}
            </button>
          </div>
        )}
      </div>

      {!clientId && (
        <p className="m-0 rounded-btn bg-fill p-3 text-[13px] text-ink-2">
          Google Calendar isn&apos;t set up in this build. Add <code>GOOGLE_CLIENT_ID</code> to <code>.env</code> and rebuild (see SETUP.md).
        </p>
      )}
      {message && (
        <p role="status" className="m-0 text-sm text-ink-3">
          {message}
        </p>
      )}

      {accounts?.map((a) => (
        <div key={a.id} className="relative flex flex-wrap items-center gap-3 border-b border-divider py-2.5">
          <span className="w-20 text-[13px] font-semibold text-ink-3">Google</span>
          <span className="min-w-[180px] flex-1 text-sm">{a.email}</span>
          <span className="text-xs text-muted">
            {ago(a.last_synced_at)} · {a.is_primary ? 'FocusPilot calendar here' : 'read-only'}
          </span>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu === a.id}
            className="h-9 rounded-input border border-line-2 bg-surface px-3 text-[13px] font-semibold text-ink hover:bg-fill"
            onClick={() => setMenu(menu === a.id ? null : a.id)}
          >
            {busy === a.id ? 'Working…' : 'Manage'}
          </button>
          {menu === a.id && (
            <div role="menu" className="absolute right-0 top-12 z-10 flex min-w-[220px] flex-col rounded-btn border border-line bg-surface p-1 shadow-lg">
              {!a.is_primary && (
                <button role="menuitem" type="button" className="rounded-input px-3 py-2 text-left text-sm hover:bg-fill" onClick={() => void run(a.id, async () => { await makePrimary(repo, a); requestCalendarSync(); }, `FocusPilot calendar will live in ${a.email}.`)}>
                  Put the FocusPilot calendar here
                </button>
              )}
              <button role="menuitem" type="button" className="rounded-input px-3 py-2 text-left text-sm hover:bg-fill" onClick={() => connect(a)}>
                Reconnect
              </button>
              <button
                role="menuitem"
                type="button"
                className="rounded-input px-3 py-2 text-left text-sm text-warn-ink hover:bg-warn-soft"
                onClick={() =>
                  window.confirm(`Disconnect ${a.email}? Its events will stop blocking time. The FocusPilot calendar in Google is not deleted.`) &&
                  clientId &&
                  void run(a.id, () => disconnectAccount(repo, chromeGoogleDeps(clientId), a), `Disconnected ${a.email}.`)
                }
              >
                Disconnect
              </button>
            </div>
          )}
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
        <span className="w-20 text-[13px] font-semibold text-ink-3">Outlook</span>
        <span className="min-w-[180px] flex-1 text-sm">Not connected</span>
        <span className="text-xs text-muted">Microsoft 365 or Outlook.com · coming in the next update</span>
        <button type="button" disabled className="h-9 rounded-input border border-primary bg-primary px-3 text-[13px] font-semibold text-surface opacity-50">
          Connect
        </button>
      </div>
    </section>
  );
}

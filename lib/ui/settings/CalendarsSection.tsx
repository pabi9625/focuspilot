import { useEffect, useState } from 'react';
import { chromeGoogleDeps, connectGoogleAccount, disconnectAccount, googleClientId, makePrimary } from '../../calendars/google';
import { chromeMicrosoftDeps, connectMicrosoftAccount, disconnectMicrosoftAccount, microsoftClientId } from '../../calendars/microsoft';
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

/** Settings → Calendars (settings.dc.html, FR1.1–FR1.4, FR1.6). Outlook is read-only. */
export function CalendarsSection() {
  const repo = useRepo();
  const clientId = googleClientId();
  const msId = microsoftClientId();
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

  const connectOutlook = (reconnect?: CalendarAccountRow) =>
    msId &&
    void run(
      reconnect?.id ?? 'connect-ms',
      async () => {
        await connectMicrosoftAccount(repo, chromeMicrosoftDeps(msId), reconnect?.email);
        requestCalendarSync();
      },
      reconnect ? `Reconnected ${reconnect.email}.` : 'Outlook connected. Syncing your events…',
    );

  const disconnect = (a: CalendarAccountRow) => {
    const outlook = a.provider === 'microsoft';
    const note = outlook ? 'Nothing in Outlook is changed.' : 'The FocusPilot calendar in Google is not deleted.';
    if (!window.confirm(`Disconnect ${a.email}? Its events will stop blocking time. ${note}`)) return;
    void run(
      a.id,
      () => (outlook ? disconnectMicrosoftAccount(repo, { storage: () => chrome.storage.local }, a) : disconnectAccount(repo, chromeGoogleDeps(clientId ?? ''), a)),
      `Disconnected ${a.email}.`,
    );
  };

  const outlookAccounts = accounts?.filter((a) => a.provider === 'microsoft') ?? [];

  return (
    <section id="calendars" className="card flex flex-col gap-3 p-5" aria-labelledby="calendars-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="calendars-title" className="m-0 font-display text-[22px] font-semibold leading-tight">
          Calendars
        </h2>
        {(clientId || msId) && (
          <div className="flex gap-2">
            {(accounts?.length ?? 0) > 0 && (
              <button type="button" className="btn-secondary h-10" disabled={busy !== null} onClick={() => void run('sync', async () => requestCalendarSync(), 'Sync started.')}>
                Sync now
              </button>
            )}
            {clientId && (
              <button type="button" className="btn-primary h-10" disabled={busy !== null} onClick={() => connect()}>
                {busy === 'connect' ? 'Connecting…' : '+ Connect Google account'}
              </button>
            )}
          </div>
        )}
      </div>

      {(!clientId || !msId) && (
        <p className="m-0 rounded-btn bg-fill p-3 text-[13px] text-ink-2">
          {!clientId && !msId ? 'Google Calendar and Outlook aren’t' : !clientId ? 'Google Calendar isn’t' : 'Outlook isn’t'} set up in this build. Add{' '}
          {!clientId && <code>GOOGLE_CLIENT_ID</code>}
          {!clientId && !msId && ' / '}
          {!msId && <code>MS_CLIENT_ID</code>} to <code>.env</code> and rebuild (see SETUP.md).
        </p>
      )}
      {message && (
        <p role="status" className="m-0 text-sm text-ink-3">
          {message}
        </p>
      )}

      {accounts?.map((a) => (
        <div key={a.id} className="relative flex flex-wrap items-center gap-3 border-b border-divider py-2.5">
          <span className="w-20 text-[13px] font-semibold text-ink-3">{a.provider === 'microsoft' ? 'Outlook' : 'Google'}</span>
          <span className="min-w-[180px] flex-1 text-sm">{a.email}</span>
          <span className="text-xs text-muted">
            {ago(a.last_synced_at)} · {a.is_primary ? 'FocusPilot calendar here' : 'read-only'}
          </span>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu === a.id}
            className="h-9 rounded-input border border-line-2 bg-surface px-3 text-[13px] font-semibold text-ink hover:bg-bg"
            onClick={() => setMenu(menu === a.id ? null : a.id)}
          >
            {busy === a.id ? 'Working…' : 'Manage'}
          </button>
          {menu === a.id && (
            <div role="menu" className="absolute right-0 top-12 z-10 flex min-w-[220px] flex-col rounded-btn border border-line bg-surface p-1 shadow-lg">
              {!a.is_primary && a.provider === 'google' && (
                <button role="menuitem" type="button" className="rounded-input px-3 py-2 text-left text-sm hover:bg-bg" onClick={() => void run(a.id, async () => { await makePrimary(repo, a); requestCalendarSync(); }, `FocusPilot calendar will live in ${a.email}.`)}>
                  Put the FocusPilot calendar here
                </button>
              )}
              <button
                role="menuitem"
                type="button"
                className="rounded-input px-3 py-2 text-left text-sm hover:bg-bg"
                onClick={() => (a.provider === 'microsoft' ? connectOutlook(a) : connect(a))}
              >
                Reconnect
              </button>
              <button
                role="menuitem"
                type="button"
                className="rounded-input px-3 py-2 text-left text-sm text-warn-ink hover:bg-warn-soft"
                onClick={() => disconnect(a)}
              >
                Disconnect
              </button>
            </div>
          )}
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
        <span className="w-20 text-[13px] font-semibold text-ink-3">Outlook</span>
        <span className="min-w-[180px] flex-1 text-sm">{outlookAccounts.length ? 'Add another account' : 'Not connected'}</span>
        <span className="text-xs text-muted">Microsoft 365 or Outlook.com · read-only</span>
        <button
          type="button"
          disabled={!msId || busy !== null}
          title={msId ? undefined : 'Add MS_CLIENT_ID to .env (see SETUP.md)'}
          className="h-9 rounded-input border border-primary bg-primary px-3 text-[13px] font-semibold text-surface hover:bg-primary-ink disabled:opacity-50"
          onClick={() => connectOutlook()}
        >
          {busy === 'connect-ms' ? 'Connecting…' : 'Connect'}
        </button>
      </div>
    </section>
  );
}

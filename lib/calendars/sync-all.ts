import type { Repo } from '../db/repo';
import type { CalendarAccountRow } from '../db/schema';
import { replan } from '../planning/replan';
import { FocusPilotCalendar, GoogleApiError } from './google-api';
import { apiFor, NeedsReconnectError, type GoogleDeps } from './google';
import { GraphApiError } from './microsoft-api';
import { graphApiFor, syncMicrosoftAccount, type MicrosoftDeps } from './microsoft';
import { ensureFocusPilotCalendar, syncGoogleAccount, writeBackBlocks } from './sync';

export type CalendarProvider = CalendarAccountRow['provider'];
export type AccountRef = { provider: CalendarProvider; email: string };

export type SyncReport = {
  synced: AccountRef[];
  /** Silent renewal failed → "Reconnect <account>" notification (FR1.2, FR1.6). */
  reconnect: AccountRef[];
  errors: (AccountRef & { message: string })[];
  replanned: boolean;
  writeBack: { inserted: number; updated: number; deleted: number } | null;
};

export type CalendarDeps = { google?: GoogleDeps | null; microsoft?: MicrosoftDeps | null };

const needsReconnect = (e: unknown) =>
  e instanceof NeedsReconnectError || ((e instanceof GoogleApiError || e instanceof GraphApiError) && e.status === 401);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Sync every connected calendar account (every 15 min + on demand), re-plan once if busy time
 * changed, then write AI blocks to the FocusPilot calendar in the primary Google account.
 * Outlook is read-only (§14 decision). Providers without a configured client ID are skipped.
 */
export async function syncAllCalendars(repo: Repo, deps: CalendarDeps, now: number, opts: { writeBackOnly?: boolean } = {}): Promise<SyncReport> {
  const report: SyncReport = { synced: [], reconnect: [], errors: [], replanned: false, writeBack: null };
  const accounts = await repo.listCalendarAccounts();
  const google = accounts.filter((a) => a.provider === 'google');
  let busyChanged = false;

  if (!opts.writeBackOnly) {
    for (const account of accounts) {
      const ref: AccountRef = { provider: account.provider, email: account.email };
      try {
        let r: { busyChanged: boolean } | null = null;
        if (account.provider === 'google' && deps.google) r = await syncGoogleAccount(repo, apiFor(deps.google, account.email), account, google, now);
        if (account.provider === 'microsoft' && deps.microsoft) r = await syncMicrosoftAccount(repo, graphApiFor(deps.microsoft, account.email), account, now);
        if (!r) continue;
        busyChanged ||= r.busyChanged;
        report.synced.push(ref);
      } catch (e) {
        if (needsReconnect(e)) report.reconnect.push(ref);
        else report.errors.push({ ...ref, message: message(e) });
      }
    }
    if (busyChanged) {
      await replan(repo, now, { taskIds: [] }); // FR3.3: calendar change → move clashing work
      report.replanned = true;
    }
  }

  const primary = google.find((a) => a.is_primary);
  if (deps.google && primary && !report.reconnect.some((r) => r.provider === 'google' && r.email === primary.email)) {
    try {
      const api = apiFor(deps.google, primary.email);
      const fresh = (await repo.listCalendarAccounts()).find((a) => a.id === primary.id) ?? primary;
      const calendarId = await ensureFocusPilotCalendar(repo, api, fresh);
      report.writeBack = await writeBackBlocks(repo, new FocusPilotCalendar(api, calendarId), now);
    } catch (e) {
      const ref: AccountRef = { provider: 'google', email: primary.email };
      if (needsReconnect(e)) report.reconnect.push(ref);
      else report.errors.push({ ...ref, message: message(e) });
    }
  }
  return report;
}

/** Google only (kept for callers/tests that sync just Google). */
export function syncAllGoogle(repo: Repo, deps: GoogleDeps, now: number, opts: { writeBackOnly?: boolean } = {}): Promise<SyncReport> {
  return syncAllCalendars(repo, { google: deps }, now, opts);
}

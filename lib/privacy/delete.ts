import { apiFor, type GoogleDeps } from '../calendars/google';
import { FocusPilotCalendar } from '../calendars/google-api';
import type { Repo } from '../db/repo';

export type DeleteDeps = {
  repo: Repo;
  /** null when Google isn't configured in this build. */
  google: GoogleDeps | null;
  /** Wipes chrome.storage.local: AI keys, calendar tokens, the Supabase session. */
  clearStorage: () => Promise<void>;
  /** Wipes IndexedDB state: schedule cache, check-in engine, offline outbox. */
  clearKV: () => Promise<void>;
  /** Ends the Supabase session in this page. */
  signOut: () => Promise<void>;
};

export type DeleteReport = { calendarRemoved: boolean; calendarNote: string | null };

/**
 * "Delete all my data" (FR9.4):
 * 1. best effort: remove the FocusPilot calendar from Google (only that calendar — marker-checked);
 * 2. delete the account and every Supabase row (one SQL function, FK cascade);
 * 3. wipe everything on this device (keys, tokens, session, cache, outbox).
 * Steps 2–3 always run even if step 1 fails (e.g. the Google account needs reconnecting).
 */
export async function deleteAllMyData(deps: DeleteDeps): Promise<DeleteReport> {
  const report: DeleteReport = { calendarRemoved: false, calendarNote: null };
  try {
    const primary = (await deps.repo.listCalendarAccounts()).find((a) => a.provider === 'google' && a.is_primary && a.focuspilot_calendar_id);
    if (primary && deps.google) {
      report.calendarRemoved = await new FocusPilotCalendar(apiFor(deps.google, primary.email), primary.focuspilot_calendar_id!).removeCalendar();
    }
  } catch {
    report.calendarNote = 'The "FocusPilot" calendar could not be removed from Google. You can delete it in Google Calendar → Settings.';
  }
  await deps.repo.deleteMyAccount();
  await deps.signOut().catch(() => undefined);
  await deps.clearKV().catch(() => undefined);
  await deps.clearStorage();
  return report;
}

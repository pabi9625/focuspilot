import { useEffect, useState } from 'react';
import { chromeGoogleDeps, googleClientId } from '../../calendars/google';
import { clearLocalKV } from '../../local/kv';
import { parseSettings } from '../../planning/settings';
import { deleteAllMyData } from '../../privacy/delete';
import { notifyPlanChanged, requestCalendarSync } from '../bus';
import { useRepo } from '../usePlan';
import { saveSettings } from './HoursSection';

const STORED: { where: string; what: string[] }[] = [
  {
    where: 'This device only',
    what: [
      'AI provider keys and model choices (chrome.storage.local)',
      'Google Calendar and Outlook access tokens',
      "Today's schedule cache and check-in state (so check-ins work offline)",
      'Check-in answers made while offline, until they sync',
    ],
  },
  {
    where: 'Your Supabase project',
    what: [
      'Tasks, planned blocks and their reasons, free time, hours, check-ins',
      'Chat messages (last 90 days, with each reply’s token count) and memories',
      'Learned stats, weekly insights and token usage counts (no prompts, no keys)',
      'Connected calendar account emails and synced events — titles only when the switch above is on',
    ],
  },
  {
    where: 'Your AI provider (only with each message you send)',
    what: [
      'Your message, recent chat, your open tasks, today’s plan, memories and learned stats',
      'Calendar event titles only when the switch above is on — otherwise “Busy”',
      'Once a week, your insights model gets that week’s totals (hours, completion by day, category and time of day) — no event titles',
    ],
  },
];

/** Settings → Privacy (FR9.2, FR9.3, FR9.4). */
export function PrivacySection() {
  const repo = useRepo();
  const [sendTitles, setSendTitles] = useState<boolean | null>(null);
  const [showStored, setShowStored] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const deleteEverything = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const clientId = googleClientId();
      const report = await deleteAllMyData({
        repo,
        google: clientId ? chromeGoogleDeps(clientId) : null,
        clearStorage: () => chrome.storage.local.clear(),
        clearKV: clearLocalKV,
        // The account is already gone server-side (a /logout call would 403). The session lives in
        // chrome.storage.local, which clearStorage wipes; this page navigates away right after.
        signOut: async () => undefined,
      });
      const note = report.calendarNote ? `&note=${encodeURIComponent(report.calendarNote)}` : '';
      location.href = chrome.runtime.getURL(`/onboarding.html?deleted=1${note}`);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
    }
  };

  useEffect(() => {
    void repo.getProfile().then((p) => setSendTitles(parseSettings(p.settings).sendEventTitles));
  }, [repo]);

  const toggle = async (on: boolean) => {
    setSendTitles(on);
    setMessage(null);
    try {
      await saveSettings(repo, { sendEventTitles: on });
      if (!on) await repo.clearEventTitles(); // store no titles when off (FR9.2)
      requestCalendarSync();
      notifyPlanChanged();
      setMessage(on ? 'Event titles will be synced and shared with your AI provider.' : 'Stored event titles were removed. The AI now sees “Busy”.');
    } catch (e) {
      setSendTitles(!on);
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="privacy-title">
      <h2 id="privacy-title" className="m-0 font-display text-[22px] font-semibold leading-tight">
        Privacy
      </h2>
      <label className="flex cursor-pointer items-center gap-3 text-sm">
        <input
          type="checkbox"
          role="switch"
          aria-checked={!!sendTitles}
          checked={!!sendTitles}
          disabled={sendTitles === null}
          onChange={(e) => void toggle(e.target.checked)}
          className="h-5 w-5 accent-primary"
        />
        <span>
          Send calendar event titles to AI <span className="text-subtle">(off = send “Busy” only)</span>
        </span>
      </label>
      {message && (
        <p role="status" className="m-0 text-[13px] text-ink-3">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-expanded={showStored} className="h-10 rounded-btn border border-line-2 bg-surface px-3.5 text-[13px] hover:bg-bg" onClick={() => setShowStored((s) => !s)}>
          What&apos;s stored where?
        </button>
        <button
          type="button"
          aria-expanded={confirming}
          onClick={() => {
            setConfirming((c) => !c);
            setTyped('');
            setDeleteError(null);
          }}
          className="h-10 rounded-btn border border-warn-line bg-warn-soft px-3.5 text-[13px] font-semibold text-warn-ink hover:border-warn"
        >
          Delete all my data
        </button>
      </div>
      {confirming && (
        <div role="alertdialog" aria-labelledby="delete-title" aria-describedby="delete-desc" className="flex flex-col gap-2.5 rounded-btn border border-warn-line bg-warn-soft p-4">
          <h3 id="delete-title" className="m-0 text-sm font-semibold text-warn-ink">
            Delete your FocusPilot account and all its data?
          </h3>
          <div id="delete-desc" className="flex flex-col gap-1 text-[13px] leading-normal text-ink-2">
            <span>This can&apos;t be undone. It permanently deletes:</span>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4">
              <li>Your account and everything in Supabase: tasks, plans, check-ins, chat, memories, stats, insights and calendar connections.</li>
              <li>On this device: your AI keys, calendar tokens, cached schedule and sign-in.</li>
              <li>The &ldquo;FocusPilot&rdquo; calendar in Google. Your own Google and Outlook calendars are not touched.</li>
            </ul>
          </div>
          <label htmlFor="fp-delete-confirm" className="text-[13px] font-semibold">
            Type DELETE to confirm
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="fp-delete-confirm"
              value={typed}
              autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
              className="h-10 w-40 rounded-btn border border-line-2 bg-surface px-3 text-sm"
            />
            <button
              type="button"
              disabled={typed.trim() !== 'DELETE' || deleting}
              onClick={() => void deleteEverything()}
              className="h-10 rounded-btn border-0 bg-warn px-3.5 text-[13px] font-semibold text-surface disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Delete everything'}
            </button>
            <button type="button" disabled={deleting} onClick={() => setConfirming(false)} className="h-10 rounded-btn border border-line-2 bg-surface px-3.5 text-[13px] hover:bg-bg">
              Cancel
            </button>
          </div>
          {deleteError && (
            <p role="alert" className="m-0 text-[13px] text-warn-ink">
              {deleteError}
            </p>
          )}
        </div>
      )}
      {showStored && (
        <div className="grid gap-3 sm:grid-cols-3">
          {STORED.map((s) => (
            <div key={s.where} className="rounded-btn border border-line p-3">
              <h3 className="m-0 mb-1.5 text-[13px] font-semibold">{s.where}</h3>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[13px] text-ink-2">
                {s.what.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

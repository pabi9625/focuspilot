import { useEffect, useState } from 'react';
import { parseSettings } from '../../planning/settings';
import { notifyPlanChanged, requestCalendarSync } from '../bus';
import { useRepo } from '../usePlan';
import { saveSettings } from './HoursSection';

const STORED: { where: string; what: string[] }[] = [
  {
    where: 'This device only',
    what: [
      'AI provider keys and model choices (chrome.storage.local)',
      'Google Calendar access tokens',
      "Today's schedule cache and check-in state (so check-ins work offline)",
      'Check-in answers made while offline, until they sync',
    ],
  },
  {
    where: 'Your Supabase project',
    what: [
      'Tasks, planned blocks and their reasons, free time, hours, check-ins',
      'Chat messages (last 90 days) and memories',
      'Learned stats and token usage counts (no prompts, no keys)',
      'Connected calendar account emails and synced events — titles only when the switch above is on',
    ],
  },
  {
    where: 'Your AI provider (only with each message you send)',
    what: [
      'Your message, recent chat, your open tasks, today’s plan, memories and learned stats',
      'Calendar event titles only when the switch above is on — otherwise “Busy”',
    ],
  },
];

/** Settings → Privacy (FR9.2, FR9.3). "Delete all my data" (FR9.4) arrives in Phase 3. */
export function PrivacySection() {
  const repo = useRepo();
  const [sendTitles, setSendTitles] = useState<boolean | null>(null);
  const [showStored, setShowStored] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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
      <h2 id="privacy-title" className="m-0 text-lg font-semibold">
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
        <button type="button" aria-expanded={showStored} className="h-10 rounded-btn border border-line-2 bg-surface px-3.5 text-[13px] hover:bg-fill" onClick={() => setShowStored((s) => !s)}>
          What&apos;s stored where?
        </button>
        <button
          type="button"
          disabled
          title="Arrives in the next update"
          className="h-10 rounded-btn border border-warn-line bg-warn-soft px-3.5 text-[13px] font-semibold text-warn-ink opacity-60"
        >
          Delete all my data
        </button>
      </div>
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

import { useEffect, useState, type FormEvent } from 'react';
import type { Repo } from '../../db/repo';
import { DEFAULT_HOURS, HOURS_KINDS, hoursToRules, rulesToHours, type HoursForm } from '../../planning/hours';
import { replan } from '../../planning/replan';
import { parseSettings, type UserSettings } from '../../planning/settings';
import { notifyPlanChanged } from '../bus';

export async function saveSettings(repo: Repo, patch: Partial<UserSettings>): Promise<void> {
  const profile = await repo.getProfile();
  await repo.updateProfile({ settings: { ...parseSettings(profile.settings), ...patch } });
}

/** Save wake/sleep/work/deep-work hours as weekly rules, then re-plan (FR6.1, FR6.2). */
export async function saveHours(repo: Repo, form: HoursForm): Promise<void> {
  const rules = hoursToRules(form);
  await repo.replaceRules(HOURS_KINDS, rules);
  await saveSettings(repo, { deepWorkPreference: form.deepWork });
  await replan(repo, Date.now(), { taskIds: [] });
  notifyPlanChanged();
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The hours fields, shared by onboarding (step 3) and Settings. */
export function HoursFields({ form, onChange }: { form: HoursForm; onChange: (f: HoursForm) => void }) {
  const set = (patch: Partial<HoursForm>) => onChange({ ...form, ...patch });
  const hasWork = form.workStart !== null && form.workEnd !== null;
  return (
    <div className="grid grid-flow-dense grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="fp-wake" className="text-[13px] font-semibold">
          Wake up
        </label>
        <input id="fp-wake" type="time" className="input" value={form.wake} onChange={(e) => set({ wake: e.target.value })} required />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="fp-sleep" className="text-[13px] font-semibold">
          Offline (night)
        </label>
        <input id="fp-sleep" type="time" className="input" value={form.sleep} onChange={(e) => set({ sleep: e.target.value })} required />
      </div>
      <div className="col-span-full flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold" id="fp-work-label">
          Work hours
        </span>
        {hasWork ? (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="fp-work-label">
            <label htmlFor="fp-work-start" className="sr-only">
              Work starts
            </label>
            <input id="fp-work-start" type="time" className="input w-[170px]" value={form.workStart ?? ''} onChange={(e) => set({ workStart: e.target.value })} />
            <span aria-hidden="true">–</span>
            <label htmlFor="fp-work-end" className="sr-only">
              Work ends
            </label>
            <input id="fp-work-end" type="time" className="input w-[170px]" value={form.workEnd ?? ''} onChange={(e) => set({ workEnd: e.target.value })} />
          </div>
        ) : (
          <span className="flex h-touch items-center text-sm text-subtle">No fixed work hours</span>
        )}
        <label className="flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={hasWork}
            onChange={(e) =>
              set(e.target.checked ? { workStart: '09:00', workEnd: '17:00', workDays: form.workDays.length ? form.workDays : [1, 2, 3, 4, 5] } : { workStart: null, workEnd: null })
            }
          />
          I have fixed work / internship hours
        </label>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="fp-deep" className="text-[13px] font-semibold">
          Preferred deep work
        </label>
        <select
          id="fp-deep"
          className="input"
          value={form.deepWork ?? ''}
          onChange={(e) => set({ deepWork: (e.target.value || null) as HoursForm['deepWork'] })}
        >
          <option value="morning">Mornings</option>
          <option value="afternoon">Afternoons</option>
          <option value="evening">Evenings</option>
          <option value="">No preference</option>
        </select>
      </div>
      {hasWork && (
        <fieldset className="col-span-full m-0 flex flex-wrap items-center gap-1.5 border-0 p-0">
          <legend className="mb-1.5 text-[13px] font-semibold">Work days</legend>
          {DAYS.map((d, i) => {
            const on = form.workDays.includes(i);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => set({ workDays: on ? form.workDays.filter((x) => x !== i) : [...form.workDays, i] })}
                className={`h-9 min-w-[48px] rounded-full px-3 text-[13px] font-semibold ${on ? 'bg-primary text-surface' : 'bg-fill text-muted'}`}
              >
                {d}
              </button>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}

/** Settings → Check-ins & hours (settings.dc.html). */
export function HoursSection({ repo }: { repo: Repo }) {
  const [form, setForm] = useState<HoursForm>(DEFAULT_HOURS);
  const [interval, setCheckinInterval] = useState<15 | 30 | 60>(30);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const [profile, rules] = await Promise.all([repo.getProfile(), repo.listRules()]);
      const settings = parseSettings(profile.settings);
      setCheckinInterval(settings.checkinIntervalMinutes);
      if (rules.length) setForm(rulesToHours(rules, settings.deepWorkPreference));
    })().catch((e: unknown) => setStatus(e instanceof Error ? e.message : String(e)));
  }, [repo]);

  const changeInterval = async (v: 15 | 30 | 60) => {
    setCheckinInterval(v);
    await saveSettings(repo, { checkinIntervalMinutes: v });
    notifyPlanChanged();
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await saveHours(repo, form);
      setStatus('Saved. Your plan was updated.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="hours-title">
      <h2 id="hours-title" className="m-0 font-display text-[22px] font-semibold leading-tight">
        Check-ins &amp; hours
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">Check-in every</span>
        <div role="group" aria-label="Check-in interval" className="flex rounded-full border border-line bg-bg p-[3px]">
          {([15, 30, 60] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={interval === v}
              onClick={() => void changeInterval(v)}
              className={`h-9 rounded-full px-4 text-[13px] font-semibold ${interval === v ? 'bg-primary text-surface' : 'text-muted'}`}
            >
              {v} min
            </button>
          ))}
        </div>
      </div>
      <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
        <HoursFields form={form} onChange={setForm} />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save hours'}
          </button>
          {status && (
            <span role="status" className="text-sm text-ink-3">
              {status}
            </span>
          )}
        </div>
      </form>
      <span className="text-[13px] text-muted">
        No check-ins or scheduled work during off time or protected free time. You can also change these by chat.
      </span>
    </section>
  );
}

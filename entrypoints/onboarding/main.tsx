import { Check } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../../lib/db/useAuth';
import { DEFAULT_HOURS, type HoursForm } from '../../lib/planning/hours';
import { openSidePanel } from '../../lib/ui/extension';
import { Logo } from '../../lib/ui/Logo';
import { mount } from '../../lib/ui/mount';
import { HoursFields, saveHours, saveSettings } from '../../lib/ui/settings/HoursSection';
import { ProviderForm } from '../../lib/ui/settings/ProviderForm';
import { SignInForm } from '../../lib/ui/SignInForm';
import { useRepo } from '../../lib/ui/usePlan';

// First-run wizard (REQUIREMENTS.md §3): sign in → AI key → wake/sleep/work hours → calendars (optional).
const STEPS = ['Sign in', 'AI key', 'Your hours', 'Calendars'] as const;

function Stepper({ current }: { current: number }) {
  return (
    <ol className="m-0 grid list-none grid-cols-4 gap-2 p-0" aria-label="Setup steps">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={label}
            aria-current={active ? 'step' : undefined}
            className={`flex items-center gap-1.5 border-t-[3px] pt-2 text-[13px] font-semibold ${
              active ? 'border-primary text-ink' : done ? 'border-primary-ink text-primary-ink' : 'border-line-2 text-subtle'
            }`}
          >
            {done ? <Check size={14} aria-hidden="true" /> : <span className="figure" aria-hidden="true">{i + 1}</span>}
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function KeyStep({ onNext }: { onNext: () => void }) {
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <>
      <h1 className="m-0 font-display text-[30px] font-bold leading-tight tracking-tight">Add your AI key</h1>
      <p className="m-0 text-sm text-ink-2">
        FocusPilot uses your own AI key. It is stored only on this device and sent only to that provider. OpenRouter is the easiest
        start: one key gives you many models.
      </p>
      {saved ? (
        <p role="status" className="m-0 rounded-btn bg-primary-soft p-3 text-sm text-primary-ink">
          {saved}
        </p>
      ) : (
        <ProviderForm
          onDone={(_config, check) =>
            setSaved(
              check.status === 'ok'
                ? 'Key saved — tool calling works. This model is now your agent model.'
                : 'Key saved, but this model did not call tools. Pick a model with tool calling in Settings for chat.',
            )
          }
        />
      )}
      <div className="flex gap-2">
        <button type="button" className={saved ? 'btn-primary' : 'btn-secondary'} onClick={onNext}>
          {saved ? 'Continue' : 'Skip for now'}
        </button>
      </div>
    </>
  );
}

function HoursStep({ onNext }: { onNext: () => void }) {
  const repo = useRepo();
  const [form, setForm] = useState<HoursForm>(DEFAULT_HOURS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveHours(repo, form);
      onNext();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
      <h1 className="m-0 font-display text-[30px] font-bold leading-tight tracking-tight">Your day</h1>
      <p className="m-0 text-sm text-ink-2">
        FocusPilot never schedules work or checks in while you sleep. Work hours and deep-work time are preferences — any task can
        still use any awake time.
      </p>
      <HoursFields form={form} onChange={setForm} />
      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save and continue'}
        </button>
      </div>
    </form>
  );
}

function CalendarsStep() {
  const repo = useRepo();
  const finish = async () => {
    await saveSettings(repo, { onboardingDone: true }).catch(() => undefined);
    await openSidePanel().catch(() => undefined);
  };
  return (
    <>
      <h1 className="m-0 font-display text-[30px] font-bold leading-tight tracking-tight">Calendars (optional)</h1>
      <p className="m-0 text-sm text-ink-2">
        Connect your Google and Outlook calendars so work is planned around your meetings. FocusPilot only reads them; its own
        blocks go into a separate &ldquo;FocusPilot&rdquo; calendar in Google. You can skip this and do it later in Settings.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#calendars') })}>
          Connect calendars
        </button>
        <button type="button" className="btn-primary" onClick={() => void finish()}>
          Open FocusPilot
        </button>
      </div>
    </>
  );
}

function Onboarding() {
  const auth = useAuth();
  const [step, setStep] = useState(1);
  const signedIn = auth.status === 'signed-in';
  const current = signedIn ? step : 0;
  const params = new URLSearchParams(location.search);
  const deleted = params.get('deleted') === '1';
  const deletedNote = params.get('note');

  return (
    <div className="min-h-screen bg-bg px-4 py-10">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <Logo />
        <Stepper current={current} />

        <section className="card flex flex-col gap-4 p-6">
          {auth.status === 'loading' && <p className="m-0 text-sm text-subtle">Loading…</p>}

          {auth.status === 'config-error' && (
            <p role="alert" className="m-0 text-sm text-warn-ink">
              {auth.message}
            </p>
          )}

          {auth.status === 'signed-out' && deleted && (
            <div role="status" className="flex flex-col gap-1 rounded-btn bg-free-soft p-3 text-sm text-free-ink">
              <span className="font-semibold">Your FocusPilot account and data were deleted.</span>
              {deletedNote && <span>{deletedNote}</span>}
            </div>
          )}

          {auth.status === 'signed-out' && (
            <>
              <h1 className="m-0 font-display text-[30px] font-bold leading-tight tracking-tight">Welcome to FocusPilot</h1>
              <p className="m-0 text-sm text-ink-2">
                Sign in so your tasks, plan and check-ins are saved. AI keys and calendar tokens stay on this device.
              </p>
              <SignInForm />
            </>
          )}

          {signedIn && step === 1 && <KeyStep onNext={() => setStep(2)} />}
          {signedIn && step === 2 && <HoursStep onNext={() => setStep(3)} />}
          {signedIn && step === 3 && <CalendarsStep />}
        </section>
        {signedIn && (
          <p className="m-0 text-xs text-subtle">
            Signed in as {auth.session.user.email}. You can change everything later in Settings.
          </p>
        )}
      </div>
    </div>
  );
}

mount(<Onboarding />);

import { useState } from 'react';
import { Check } from 'lucide-react';
import { useAuth } from '../../lib/db/useAuth';
import { Logo } from '../../lib/ui/Logo';
import { mount } from '../../lib/ui/mount';
import { SignInForm } from '../../lib/ui/SignInForm';
import { openSidePanel } from '../../lib/ui/extension';

// First-run wizard (REQUIREMENTS.md §3): sign in → AI key → hours → calendars (optional).
const STEPS = ['Sign in', 'AI key', 'Your hours', 'Calendars'] as const;

function Stepper({ current }: { current: number }) {
  return (
    <ol className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Setup steps">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={label}
            aria-current={active ? 'step' : undefined}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${
              active ? 'bg-primary text-surface' : done ? 'bg-primary-soft text-primary-ink' : 'bg-fill text-muted'
            }`}
          >
            {done ? <Check size={12} aria-hidden="true" /> : <span aria-hidden="true">{i + 1}</span>}
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function Onboarding() {
  const auth = useAuth();
  const [step, setStep] = useState(0);
  const signedIn = auth.status === 'signed-in';

  return (
    <div className="min-h-screen bg-bg px-4 py-10">
      <div className="mx-auto flex max-w-lg flex-col gap-6">
        <Logo />
        <Stepper current={signedIn ? Math.max(step, 1) : 0} />

        <section className="card flex flex-col gap-4 p-6">
          {auth.status === 'loading' && <p className="m-0 text-sm text-subtle">Loading…</p>}

          {auth.status === 'config-error' && (
            <p role="alert" className="m-0 text-sm text-warn-ink">
              {auth.message}
            </p>
          )}

          {auth.status === 'signed-out' && (
            <>
              <h1 className="m-0 font-display text-2xl font-semibold">Welcome to FocusPilot</h1>
              <p className="m-0 text-sm text-ink-2">
                Sign in so your tasks, plan and check-ins are saved. AI keys and calendar tokens stay on this device.
              </p>
              <SignInForm />
            </>
          )}

          {signedIn && (
            <>
              <h1 className="m-0 font-display text-2xl font-semibold">You're signed in</h1>
              <p className="m-0 text-sm text-ink-2">
                Signed in as <strong>{auth.session.user.email}</strong>.
              </p>
              <div className="rounded-btn bg-fill p-4 text-sm text-ink-2">
                <strong className="font-semibold">{STEPS[Math.max(step, 1)]}</strong> — this step arrives in Phase 1.
              </div>
              <div className="flex flex-wrap gap-2">
                {step < STEPS.length - 1 ? (
                  <button type="button" className="btn-primary" onClick={() => setStep((s) => Math.max(s, 1) + 1)}>
                    Skip for now
                  </button>
                ) : (
                  <button type="button" className="btn-primary" onClick={() => void openSidePanel()}>
                    Open FocusPilot
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

mount(<Onboarding />);

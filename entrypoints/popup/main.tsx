import type { Session } from '@supabase/supabase-js';
import { useState } from 'react';
import { formatDayTime, formatDuration, formatTimeRange } from '../../lib/time';
import { changeMode } from '../../lib/ui/actions';
import { AuthGate } from '../../lib/ui/AuthGate';
import { openSidePanel, openTab, urls } from '../../lib/ui/extension';
import { Logo } from '../../lib/ui/Logo';
import { ModeSegmented } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { LaterList, ProgressBar } from '../../lib/ui/PlanBits';
import { usePlan } from '../../lib/ui/usePlan';

// Design: docs/ui/source/popup.dc.html (360 × 540)
function PopupBody({ session }: { session: Session }) {
  const plan = usePlan(session.user.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tz = plan.timezone;
  const mode = plan.profile?.mode;

  const onMode = async (m: 'on' | 'off') => {
    setSaving(true);
    setError(null);
    try {
      await changeMode(plan.repo, m);
      plan.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const c = plan.current;
  const offUntil = plan.profile?.off_until ? Date.parse(plan.profile.off_until) : null;

  return (
    <>
      <div className="flex items-center justify-between">
        <Logo size={24} textClassName="text-base" />
        <ModeSegmented mode={mode} disabled={saving || plan.loading} onChange={(m) => void onMode(m)} />
      </div>
      {(error ?? plan.error) && (
        <p role="alert" className="m-0 text-xs text-warn-ink">
          {error ?? plan.error}
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-xl bg-primary-soft p-3.5">
        {mode === 'off' ? (
          <>
            <span className="label-caps text-primary-ink">Off</span>
            <span className="font-display text-lg font-semibold">You're offline</span>
            <span className="text-xs text-ink-3">
              {offUntil ? `Check-ins resume ${formatDayTime(offUntil, tz, plan.now)}.` : 'Switch on when you are back.'}
            </span>
          </>
        ) : c ? (
          <>
            <span className="label-caps text-primary-ink">Now · {formatTimeRange(c.start, c.end, tz)}</span>
            <span className="font-display text-lg font-semibold">{c.title}</span>
            <ProgressBar value={(plan.now - c.start) / (c.end - c.start)} track="bg-partly" />
            <span className="text-xs text-ink-3">{formatDuration((c.end - plan.now) / 60_000)} left</span>
          </>
        ) : plan.inFreeTime ? (
          <>
            <span className="label-caps text-free-ink">Free time</span>
            <span className="font-display text-lg font-semibold">{plan.inFreeTime}</span>
            <span className="text-xs text-ink-3">No check-ins until it ends.</span>
          </>
        ) : (
          <>
            <span className="label-caps text-primary-ink">Now</span>
            <span className="font-display text-lg font-semibold">{plan.loading ? 'Loading…' : 'Nothing scheduled right now'}</span>
            <span className="text-xs text-ink-3">
              {plan.upNext
                ? `Next: ${plan.upNext.title} at ${formatDayTime(plan.upNext.start, tz, plan.now)}`
                : 'Plan your week in chat to see your blocks here.'}
            </span>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <span className="mb-1 text-xs font-semibold text-muted">Later today</span>
        <LaterList items={plan.laterToday.slice(0, 4)} timezone={tz} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-0.5 rounded-btn border border-line p-3">
          <span className="font-display text-[22px] font-semibold">
            {plan.stats ? `${plan.stats.blocksDone} / ${plan.stats.blocksPlanned}` : '–'}
          </span>
          <span className="text-xs text-subtle">blocks done</span>
        </div>
        <div className="flex flex-col gap-0.5 rounded-btn border border-line p-3">
          <span className="font-display text-[22px] font-semibold">
            {plan.stats ? formatDuration(plan.stats.focusMinutesDone) : '–'}
          </span>
          <span className="text-xs text-subtle">focused today</span>
        </div>
      </div>

      <div className="mt-auto flex gap-2">
        <button type="button" className="btn-primary flex-1" onClick={() => void openSidePanel().then(() => window.close())}>
          Open chat
        </button>
        <button type="button" className="btn-secondary flex-1" onClick={() => void openTab(urls.dashboard('/'))}>
          Dashboard
        </button>
      </div>
    </>
  );
}

function SignedOut() {
  return (
    <>
      <Logo size={24} textClassName="text-base" />
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h1 className="m-0 font-display text-xl font-semibold">Sign in to start</h1>
        <p className="m-0 text-sm text-ink-2">FocusPilot needs an account to keep your plan and check-ins.</p>
        <button type="button" className="btn-primary" onClick={() => void openTab(urls.onboarding())}>
          Sign in
        </button>
      </div>
    </>
  );
}

function Popup() {
  return (
    <div className="box-border flex h-[540px] w-[360px] flex-col gap-3.5 bg-surface p-4 text-ink">
      <AuthGate compact signIn={<SignedOut />}>
        {(session) => <PopupBody session={session} />}
      </AuthGate>
    </div>
  );
}

mount(<Popup />);

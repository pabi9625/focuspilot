import type { Session } from '@supabase/supabase-js';
import { useState } from 'react';
import { formatDayTime, formatDuration, formatTime } from '../../lib/time';
import { changeMode } from '../../lib/ui/actions';
import { AuthGate } from '../../lib/ui/AuthGate';
import { openSidePanel, openTab, urls } from '../../lib/ui/extension';
import { Logo } from '../../lib/ui/Logo';
import { ModeSegmented } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { LaterList, ProgressBar } from '../../lib/ui/PlanBits';
import { Strip, Tag } from '../../lib/ui/Strip';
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

      {mode !== 'off' && c ? (
        <Strip
          size="lg"
          state="now"
          rounded="rounded-soft"
          aria-label="Current block"
          times={[formatTime(c.start, tz), formatTime(c.end, tz)]}
          title={c.title}
          aside={<Tag tone="now">Now</Tag>}
        >
          <div className="mt-1 flex flex-col gap-1.5">
            <ProgressBar value={(plan.now - c.start) / (c.end - c.start)} live />
            <span className="text-[13px] text-subtle">{formatDuration((c.end - plan.now) / 60_000)} left</span>
          </div>
        </Strip>
      ) : (
        <div className={`flex flex-col gap-1 rounded-soft border p-4 ${plan.inFreeTime && mode !== 'off' ? 'border-free-line bg-free-soft' : 'border-line bg-bg'}`}>
          {mode === 'off' ? (
            <>
              <span className="font-display text-[20px] font-semibold leading-tight">You're offline</span>
              <span className="text-[13px] text-ink-3">
                {offUntil ? `Check-ins resume ${formatDayTime(offUntil, tz, plan.now)}.` : 'Switch on when you are back.'}
              </span>
            </>
          ) : plan.inFreeTime ? (
            <>
              <span className="label text-free-ink">Free time</span>
              <span className="font-display text-[20px] font-semibold leading-tight">{plan.inFreeTime}</span>
              <span className="text-[13px] text-ink-3">No check-ins until it ends.</span>
            </>
          ) : (
            <>
              <span className="font-display text-[20px] font-semibold leading-tight">{plan.loading ? 'Loading…' : 'Nothing scheduled right now'}</span>
              <span className="text-[13px] text-ink-3">
                {plan.upNext
                  ? `Next: ${plan.upNext.title} at ${formatDayTime(plan.upNext.start, tz, plan.now)}`
                  : 'Plan your week in chat to see your blocks here.'}
              </span>
            </>
          )}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <span className="label mb-1 text-muted">Later today</span>
        <LaterList items={plan.laterToday.slice(0, 4)} timezone={tz} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1 rounded-soft bg-bg px-4 py-3">
          <span className="figure text-[26px] leading-none">
            {plan.stats ? `${plan.stats.blocksDone} / ${plan.stats.blocksPlanned}` : '–'}
          </span>
          <span className="text-[13px] text-subtle">blocks done</span>
        </div>
        <div className="flex flex-col gap-1 rounded-soft bg-bg px-4 py-3">
          <span className="figure text-[26px] leading-none">
            {plan.stats ? formatDuration(plan.stats.focusMinutesDone) : '–'}
          </span>
          <span className="text-[13px] text-subtle">focused today</span>
        </div>
      </div>

      <div className="mt-1 flex gap-2">
        <button type="button" className="btn-primary flex-1 rounded-full" onClick={() => void openSidePanel().then(() => window.close())}>
          Open chat
        </button>
        <button type="button" className="btn-secondary flex-1 rounded-full" onClick={() => void openTab(urls.dashboard('/'))}>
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
        <h1 className="m-0 font-display text-[26px] font-bold leading-tight">Sign in to start</h1>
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
    <div className="box-border flex min-h-[300px] w-[360px] flex-col gap-4 bg-surface p-5 text-ink">
      <AuthGate compact signIn={<SignedOut />}>
        {(session) => <PopupBody session={session} />}
      </AuthGate>
    </div>
  );
}

mount(<Popup />);

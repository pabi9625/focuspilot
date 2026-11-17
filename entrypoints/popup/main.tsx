import type { Session } from '@supabase/supabase-js';
import { LayoutDashboard, MessageSquare } from 'lucide-react';
import { useProfile } from '../../lib/db/useProfile';
import { AuthGate } from '../../lib/ui/AuthGate';
import { Logo } from '../../lib/ui/Logo';
import { ModeSegmented } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { openSidePanel, openTab, urls } from '../../lib/ui/extension';

function PopupBody({ session }: { session: Session }) {
  const { profile, saving, error, setMode } = useProfile(session.user.id);
  return (
    <>
      <div className="flex items-center justify-between">
        <Logo size={24} textClassName="text-base" />
        <ModeSegmented mode={profile?.mode} disabled={saving} onChange={(m) => void setMode(m)} />
      </div>
      {error && (
        <p role="alert" className="m-0 text-xs text-warn-ink">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-xl bg-primary-soft p-3.5">
        <span className="label-caps text-primary-ink">Now</span>
        <span className="font-display text-lg font-semibold">Nothing scheduled yet</span>
        <span className="text-xs text-ink-3">Plan your week in chat to see your current block here.</span>
      </div>

      <div className="flex flex-col gap-1">
        <span className="mb-1 text-xs font-semibold text-muted">Later today</span>
        <span className="text-sm text-subtle">No blocks yet.</span>
      </div>

      <div className="mt-auto grid grid-cols-2 gap-2">
        <button
          type="button"
          className="btn-primary"
          onClick={() => void openSidePanel().then(() => window.close())}
        >
          <MessageSquare size={16} aria-hidden="true" />
          Open chat
        </button>
        <button type="button" className="btn-secondary" onClick={() => void openTab(urls.dashboard('/'))}>
          <LayoutDashboard size={16} aria-hidden="true" />
          Dashboard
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

mount(<Popup />);

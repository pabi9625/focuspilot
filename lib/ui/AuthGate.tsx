import type { ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useAuth } from '../db/useAuth';
import { openTab, urls } from './extension';

type Props = {
  children: (session: Session) => ReactNode;
  /** Compact surfaces (popup, side panel) link to onboarding instead of showing the form inline. */
  compact?: boolean;
  signIn?: ReactNode;
};

/** Renders children only when signed in; otherwise a loading, config-error or sign-in state. */
export function AuthGate({ children, compact = false, signIn }: Props) {
  const auth = useAuth();

  if (auth.status === 'loading') {
    return (
      <p className="p-4 text-sm text-subtle" aria-live="polite">
        Loading…
      </p>
    );
  }
  if (auth.status === 'config-error') {
    return (
      <div role="alert" className="m-4 rounded-card border border-warn-line bg-warn-soft p-4 text-sm text-warn-ink">
        {auth.message}
      </div>
    );
  }
  if (auth.status === 'signed-out') {
    if (signIn) return <>{signIn}</>;
    return (
      <div className={`card m-4 flex flex-col gap-3 ${compact ? 'p-4' : 'p-5'}`}>
        <h2 className="m-0 font-display text-[22px] font-semibold leading-tight">Sign in to start</h2>
        <p className="m-0 text-sm text-ink-2">FocusPilot needs an account to keep your plan and check-ins.</p>
        <button type="button" className="btn-primary" onClick={() => void openTab(urls.onboarding())}>
          Sign in
        </button>
      </div>
    );
  }
  return <>{children(auth.session)}</>;
}

import type { Session } from '@supabase/supabase-js';
import { Send, Settings } from 'lucide-react';
import { useProfile } from '../../lib/db/useProfile';
import { AuthGate } from '../../lib/ui/AuthGate';
import { Logo } from '../../lib/ui/Logo';
import { ModePill } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { openTab, urls } from '../../lib/ui/extension';
import { Placeholder } from '../../lib/ui/Placeholder';

function Header({ session }: { session: Session | null }) {
  const { profile, saving, setMode } = useProfile(session?.user.id ?? null);
  return (
    <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-3.5">
      <Logo />
      <div className="flex items-center gap-2">
        {session && <ModePill mode={profile?.mode} disabled={saving} onChange={(m) => void setMode(m)} />}
        <button
          type="button"
          aria-label="Settings"
          onClick={() => void openTab(urls.options())}
          className="flex h-8 w-8 items-center justify-center rounded-input border border-line bg-surface hover:bg-fill"
        >
          <Settings size={16} className="text-subtle" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

function SidePanel() {
  return (
    <div className="flex h-screen min-w-0 flex-col bg-bg text-ink">
      <AuthGate
        compact
        signIn={
          <>
            <Header session={null} />
            <SignInPrompt />
          </>
        }
      >
        {(session) => (
          <>
            <Header session={session} />
            <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3.5">
              <Placeholder
                phase={1}
                title="Chat & today's plan"
                items={[
                  'Current block with Done / Partly / Not doing it / Something else',
                  'Up next',
                  'Chat with your planning agent',
                ]}
              />
            </div>
            <form className="flex gap-2 border-t border-line bg-surface p-3" onSubmit={(e) => e.preventDefault()}>
              <label htmlFor="fp-chat" className="sr-only">
                Message
              </label>
              <input id="fp-chat" className="input" placeholder="Chat arrives in Phase 1" disabled />
              <button
                type="submit"
                aria-label="Send"
                disabled
                className="flex h-touch w-touch shrink-0 items-center justify-center rounded-btn border-0 bg-primary text-surface disabled:opacity-60"
              >
                <Send size={16} aria-hidden="true" />
              </button>
            </form>
          </>
        )}
      </AuthGate>
    </div>
  );
}

function SignInPrompt() {
  return (
    <div className="card m-4 flex flex-col gap-3 p-4">
      <h2 className="m-0 font-display text-lg font-semibold">Sign in to start</h2>
      <p className="m-0 text-sm text-ink-2">FocusPilot needs an account to keep your plan and check-ins.</p>
      <button type="button" className="btn-primary" onClick={() => void openTab(urls.onboarding())}>
        Sign in
      </button>
    </div>
  );
}

mount(<SidePanel />);

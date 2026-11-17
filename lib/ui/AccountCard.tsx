import { useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { signOut } from '../db/auth';
import { useProfile } from '../db/useProfile';

/** Shows who is signed in plus their profile (read through RLS) and a sign-out button. */
export function AccountCard({ session }: { session: Session }) {
  const { profile, error } = useProfile(session.user.id);
  const [signingOut, setSigningOut] = useState(false);

  return (
    <section className="card flex flex-col gap-3 p-5">
      <span className="label-caps text-muted">Account</span>
      <div className="flex flex-col gap-1 text-sm">
        <span>
          Signed in as <strong>{session.user.email}</strong>
        </span>
        {profile && (
          <span className="text-subtle">
            Timezone {profile.timezone} · Mode {profile.mode === 'on' ? 'On' : 'Off'}
          </span>
        )}
        {error && (
          <span role="alert" className="text-warn-ink">
            {error}
          </span>
        )}
      </div>
      <div>
        <button
          type="button"
          className="btn-secondary"
          disabled={signingOut}
          onClick={() => {
            setSigningOut(true);
            void signOut().finally(() => setSigningOut(false));
          }}
        >
          Sign out
        </button>
      </div>
    </section>
  );
}

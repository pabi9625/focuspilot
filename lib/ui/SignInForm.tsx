import { useState, type FormEvent } from 'react';
import { ZodError } from 'zod';
import { sendSignInCode, verifySignInCode } from '../db/auth';

function message(e: unknown): string {
  if (e instanceof ZodError) return e.issues[0]?.message ?? 'Invalid input.';
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/** Email one-time-code sign-in (Supabase Auth). Google sign-in arrives with the OAuth client. */
export function SignInForm() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const onSendCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await sendSignInCode(email);
      setStep('code');
    });
  };

  const onVerify = (e: FormEvent) => {
    e.preventDefault();
    void run(() => verifySignInCode(email, code));
  };

  return step === 'email' ? (
    <form onSubmit={onSendCode} className="flex flex-col gap-3">
      <label htmlFor="fp-email" className="text-sm font-medium text-muted">
        Email
      </label>
      <input
        id="fp-email"
        type="email"
        autoComplete="email"
        required
        className="input"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
      />
      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Sending…' : 'Email me a sign-in code'}
      </button>
    </form>
  ) : (
    <form onSubmit={onVerify} className="flex flex-col gap-3">
      <p className="m-0 text-sm text-ink-2">
        We sent a code to <strong>{email}</strong>. Enter it below.
      </p>
      <label htmlFor="fp-code" className="text-sm font-medium text-muted">
        Sign-in code
      </label>
      <input
        id="fp-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        className="input font-display text-lg tracking-[0.3em]"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
        maxLength={10}
      />
      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Checking…' : 'Sign in'}
      </button>
      <button
        type="button"
        className="btn-secondary"
        disabled={busy}
        onClick={() => {
          setStep('email');
          setCode('');
          setError(null);
        }}
      >
        Use a different email
      </button>
    </form>
  );
}

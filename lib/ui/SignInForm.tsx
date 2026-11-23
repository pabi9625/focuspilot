import { useState, type FormEvent } from 'react';
import { ZodError } from 'zod';
import { sendSignInCode, signInWithPassword, signUpWithPassword, verifySignInCode } from '../db/auth';

function message(e: unknown): string {
  if (e instanceof ZodError) return e.issues[0]?.message ?? 'Invalid input.';
  return e instanceof Error ? e.message : 'Something went wrong.';
}

type Mode = 'signin' | 'signup' | 'code';

/**
 * Sign-in (Supabase Auth). Default: email + password — works on the free plan's default email sender.
 * Fallback: emailed 6-digit code (needs a custom email template, i.e. custom SMTP on the free plan).
 */
export function SignInForm() {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (m: Mode) => {
    setMode(m);
    setError(null);
    setInfo(null);
    setCodeSent(false);
    setCode('');
  };

  const onPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (mode === 'signin') {
        await signInWithPassword(email, password);
        return;
      }
      const { needsConfirmation } = await signUpWithPassword(email, password);
      if (needsConfirmation) {
        setMode('signin');
        setInfo(`Check ${email.trim()} for a confirmation link from Supabase. Open it, then sign in here with your password.`);
      }
    });
  };

  const onSendCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await sendSignInCode(email);
      setCodeSent(true);
    });
  };

  const onVerify = (e: FormEvent) => {
    e.preventDefault();
    void run(() => verifySignInCode(email, code));
  };

  const emailField = (
    <div className="flex flex-col gap-1.5">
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
    </div>
  );

  const messages = (
    <>
      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      {info && (
        <p role="status" className="m-0 rounded-btn bg-primary-soft p-3 text-sm text-primary-ink">
          {info}
        </p>
      )}
    </>
  );

  if (mode === 'code') {
    return codeSent ? (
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
        {messages}
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Checking…' : 'Sign in'}
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => switchMode('signin')}>
          Use a password instead
        </button>
      </form>
    ) : (
      <form onSubmit={onSendCode} className="flex flex-col gap-3">
        {emailField}
        {messages}
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Sending…' : 'Email me a sign-in code'}
        </button>
        <button type="button" className="self-start text-sm text-primary underline" onClick={() => switchMode('signin')}>
          Use a password instead
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={onPassword} className="flex flex-col gap-3">
      <div role="tablist" aria-label="Account" className="flex self-start rounded-full border border-line bg-bg p-[3px]">
        {(['signin', 'signup'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => switchMode(m)}
            className={`h-9 rounded-full px-4 text-[13px] font-semibold ${mode === m ? 'bg-primary text-surface' : 'text-muted'}`}
          >
            {m === 'signin' ? 'Sign in' : 'Create account'}
          </button>
        ))}
      </div>
      {emailField}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="fp-password" className="text-sm font-medium text-muted">
          Password {mode === 'signup' && <span className="font-normal text-subtle">(at least 8 characters)</span>}
        </label>
        <input
          id="fp-password"
          type="password"
          autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
          required
          minLength={8}
          className="input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {messages}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
      </button>
      <button type="button" className="self-start text-sm text-primary underline" onClick={() => switchMode('code')}>
        Use an email code instead
      </button>
    </form>
  );
}

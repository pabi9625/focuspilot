import { z } from 'zod';
import { getSupabase } from './client';

export const EmailSchema = z.email('Enter a valid email address.');
export const OtpSchema = z.string().regex(/^\d{6,10}$/, 'Enter the code from the email.');

/** Step 1 of email sign-in: Supabase emails a one-time code. */
export async function sendSignInCode(email: string): Promise<void> {
  const { error } = await getSupabase().auth.signInWithOtp({
    email: EmailSchema.parse(email.trim()),
    options: { shouldCreateUser: true },
  });
  if (error) throw new Error(error.message);
}

/** Step 2: exchange the emailed code for a session. */
export async function verifySignInCode(email: string, code: string): Promise<void> {
  const { error } = await getSupabase().auth.verifyOtp({
    email: EmailSchema.parse(email.trim()),
    token: OtpSchema.parse(code.trim()),
    type: 'email',
  });
  if (error) throw new Error(error.message);
}

export const PasswordSchema = z.string().min(8, 'Use at least 8 characters.').max(72, 'Use at most 72 characters.');

/** Turn Supabase auth errors into plain, actionable messages. */
function friendly(message: string): string {
  if (/email not confirmed/i.test(message)) {
    return 'Confirm your email first: open the link Supabase sent you, then sign in here.';
  }
  if (/invalid login credentials/i.test(message)) return 'Wrong email or password.';
  if (/already registered|already exists/i.test(message)) return 'That email already has an account. Sign in instead.';
  if (/rate limit/i.test(message)) return 'Too many emails sent. Wait a while and try again.';
  return message;
}

/** Email + password sign-in (works on the Supabase free plan's default email sender). */
export async function signInWithPassword(email: string, password: string): Promise<void> {
  const { error } = await getSupabase().auth.signInWithPassword({
    email: EmailSchema.parse(email.trim()),
    password: PasswordSchema.parse(password),
  });
  if (error) throw new Error(friendly(error.message));
}

/**
 * Create an account. Returns true when the user must confirm their email first
 * (Supabase emails a confirmation link; after clicking it they sign in with the password).
 */
export async function signUpWithPassword(email: string, password: string): Promise<{ needsConfirmation: boolean }> {
  const { data, error } = await getSupabase().auth.signUp({
    email: EmailSchema.parse(email.trim()),
    password: PasswordSchema.parse(password),
  });
  if (error) throw new Error(friendly(error.message));
  // Supabase returns a user without identities when the email is already registered.
  if (data.user && data.user.identities?.length === 0) {
    throw new Error('That email already has an account. Sign in instead.');
  }
  return { needsConfirmation: !data.session };
}

export async function signOut(): Promise<void> {
  const { error } = await getSupabase().auth.signOut();
  if (error) throw new Error(error.message);
}

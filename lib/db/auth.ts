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

export async function signOut(): Promise<void> {
  const { error } = await getSupabase().auth.signOut();
  if (error) throw new Error(error.message);
}

/**
 * Phase 0 acceptance: "I can sign in" — the same email one-time-code flow the onboarding page uses.
 * Against local Supabase; the email is caught by Mailpit and the code read from it.
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { ProfileRow } from '../lib/db/schema';
import { loadLocalSupabase, requireOrWarn, type LocalSupabase } from './supabase-env';

const env = loadLocalSupabase();
requireOrWarn(env, 'auth-otp.test');

async function waitForCode(mailpitUrl: string, email: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const list = (await res.json()) as { messages?: { ID: string }[] };
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = (await (await fetch(`${mailpitUrl}/api/v1/message/${id}`)).json()) as { HTML?: string; Text?: string };
      const code = /\b(\d{6,10})\b/.exec(`${msg.Text ?? ''} ${msg.HTML ?? ''}`)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No sign-in code email for ${email}`);
}

describe('Sign-in with an emailed code', { skip: !env?.mailpitUrl }, () => {
  const c = env as LocalSupabase;
  const admin = createClient(c.url, c.serviceKey, { auth: { persistSession: false } });
  const email = `otp-${randomUUID()}@example.test`;

  afterAll(async () => {
    const { data } = await admin.auth.admin.listUsers();
    const user = data.users.find((u) => u.email === email);
    if (user) await admin.auth.admin.deleteUser(user.id);
  });

  it('emails a code, signs in with it, and loads the new profile', async () => {
    const client = createClient(c.url, c.anonKey, { auth: { persistSession: false } });

    const { error: sendError } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    expect(sendError).toBeNull();

    const code = await waitForCode(c.mailpitUrl as string, email);
    const { data, error } = await client.auth.verifyOtp({ email, token: code, type: 'email' });
    expect(error).toBeNull();
    expect(data.session?.user.email).toBe(email);

    const { data: profile, error: profileError } = await client.from('profiles').select('*').single();
    expect(profileError).toBeNull();
    expect(ProfileRow.parse(profile).timezone).toBe('Asia/Colombo');
  });
});

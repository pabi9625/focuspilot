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

describe('Sign-in with email + password', { skip: !env }, () => {
  const c = env as LocalSupabase;
  const admin = createClient(c.url, c.serviceKey, { auth: { persistSession: false } });
  const email = `pw-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;

  afterAll(async () => {
    const { data } = await admin.auth.admin.listUsers();
    const user = data.users.find((u) => u.email === email);
    if (user) await admin.auth.admin.deleteUser(user.id);
  });

  it('creates an account, signs in, loads the profile and rejects a wrong password', async () => {
    const client = createClient(c.url, c.anonKey, { auth: { persistSession: false } });
    const { data: up, error: upError } = await client.auth.signUp({ email, password });
    expect(upError).toBeNull();
    expect(up.user?.email).toBe(email);

    const fresh = createClient(c.url, c.anonKey, { auth: { persistSession: false } });
    const { data, error } = await fresh.auth.signInWithPassword({ email, password });
    expect(error).toBeNull();
    expect(data.session).not.toBeNull();
    const { data: profile } = await fresh.from('profiles').select('*').single();
    expect(ProfileRow.parse(profile).timezone).toBe('Asia/Colombo');

    const wrong = await createClient(c.url, c.anonKey, { auth: { persistSession: false } }).auth.signInWithPassword({
      email,
      password: 'not-the-password',
    });
    expect(wrong.error?.message).toMatch(/invalid login credentials/i);

    // Signing up again with the same email does not create a second account.
    const again = await createClient(c.url, c.anonKey, { auth: { persistSession: false } }).auth.signUp({ email, password });
    expect(again.error !== null || again.data.user?.identities?.length === 0).toBe(true);
  });
});

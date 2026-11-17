import { z } from 'zod';

const EnvSchema = z.object({
  VITE_SUPABASE_URL: z.url(),
  VITE_SUPABASE_ANON_KEY: z.string().min(20),
});

export type Env = z.infer<typeof EnvSchema>;

export type EnvResult = { ok: true; env: Env } | { ok: false; error: string };

export function readEnv(): EnvResult {
  const parsed = EnvSchema.safeParse({
    VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY,
  });
  if (parsed.success) return { ok: true, env: parsed.data };
  const missing = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
  return {
    ok: false,
    error: `Supabase is not configured (${missing}). Copy .env.example to .env, add your project URL and anon key, then rebuild.`,
  };
}

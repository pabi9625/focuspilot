import { z } from 'zod';
import { Learning } from '../learning/learn';

/** A soft hour preference applied from weekly insights (FR8.4). See scheduler HourPreference. */
export const AppliedHourPreference = z.object({
  id: z.string(),
  category: z.string().min(1).max(60).nullable(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable(),
  fromHour: z.number().int().min(0).max(23),
  toHour: z.number().int().min(0).max(24),
  effect: z.enum(['avoid', 'prefer']),
  label: z.string().min(1).max(120),
  createdAt: z.number(),
});
export type AppliedHourPreference = z.infer<typeof AppliedHourPreference>;

/** Non-secret user settings in profiles.settings (jsonb). Validated on every read. */
export const UserSettings = z.object({
  checkinIntervalMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(30),
  noResponseMinutes: z.number().int().min(5).max(60).default(15),
  bufferMinutes: z.number().int().min(0).max(60).default(10),
  dailyCapMinutes: z.number().int().min(30).max(16 * 60).default(360),
  horizonDays: z.number().int().min(1).max(28).default(7),
  /** FR9.2 — used from Phase 2. */
  sendEventTitles: z.boolean().default(true),
  deepWorkPreference: z.enum(['morning', 'afternoon', 'evening']).nullable().default(null),
  onboardingDone: z.boolean().default(false),
  /** Nightly learning results (FR7.2). */
  learning: Learning.nullable().default(null),
  /** Hour preferences applied from weekly insights (scheduler soft weights). */
  hourPreferences: z.array(AppliedHourPreference).max(20).default([]),
  /** Estimate padding per category applied from weekly insights (lower-cased category → factor). */
  estimatePads: z.record(z.string(), z.number().min(1).max(3)).default({}),
});
export type UserSettings = z.infer<typeof UserSettings>;

export function parseSettings(raw: unknown): UserSettings {
  const parsed = UserSettings.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  // Keep valid fields, default the rest.
  const obj = typeof raw === 'object' && raw ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [k, schema] of Object.entries(UserSettings.shape)) {
    const r = (schema as z.ZodType).safeParse(obj[k]);
    if (r.success) out[k] = r.data;
  }
  return UserSettings.parse(out);
}

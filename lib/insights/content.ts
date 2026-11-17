import { z } from 'zod';

/**
 * Weekly insight (FR8.4), stored as JSON text in insights.content.
 * Bullets are written by the insights model; suggestions are a small, closed set of SAFE scheduler
 * preferences that "Apply suggestions to next week" turns into soft weights. The LLM never picks
 * concrete times for blocks — the deterministic scheduler still does (CLAUDE.md, §5).
 */

export const BulletTone = z.enum(['up', 'warn', 'good']);
export type BulletTone = z.infer<typeof BulletTone>;

export const InsightBullet = z.object({
  tone: BulletTone,
  text: z.string().trim().min(8).max(280),
});
export type InsightBullet = z.infer<typeof InsightBullet>;

const Hour = z.number().int().min(0).max(24);
const Category = z.string().trim().min(1).max(60).nullable();
const Weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable();

export const Suggestion = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('avoid_hours'),
    category: Category,
    weekdays: Weekdays,
    fromHour: Hour,
    toHour: Hour,
    text: z.string().trim().min(4).max(160),
  }),
  z.object({
    kind: z.literal('prefer_hours'),
    category: Category,
    weekdays: Weekdays,
    fromHour: Hour,
    toHour: Hour,
    text: z.string().trim().min(4).max(160),
  }),
  z.object({
    kind: z.literal('pad_estimates'),
    category: z.string().trim().min(1).max(60),
    factor: z.number().min(1.1).max(2.5),
    text: z.string().trim().min(4).max(160),
  }),
  z.object({
    kind: z.literal('daily_cap'),
    hours: z.number().min(2).max(10),
    text: z.string().trim().min(4).max(160),
  }),
  z.object({
    kind: z.literal('buffer'),
    minutes: z.number().int().min(0).max(30),
    text: z.string().trim().min(4).max(160),
  }),
]);
export type Suggestion = z.infer<typeof Suggestion>;

export const InsightContent = z.object({
  version: z.literal(1),
  bullets: z.array(InsightBullet).min(1).max(5),
  suggestions: z.array(Suggestion).max(3).default([]),
  /** When the user pressed "Apply suggestions to next week" (epoch ms). */
  appliedAt: z.number().nullable().default(null),
});
export type InsightContent = z.infer<typeof InsightContent>;

export function parseInsightContent(text: string): InsightContent | null {
  try {
    const r = InsightContent.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** What the model must return (before validation/cleanup). */
const ModelOutput = z.object({
  bullets: z.array(z.unknown()),
  suggestions: z.array(z.unknown()).optional(),
});

/** Pull the first JSON object out of a model reply (handles ```json fences and chatter). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Validate the model's reply. Invalid bullets/suggestions are dropped one by one (never the whole
 * insight for one bad item); suggestions for unknown categories are dropped. 3–5 bullets kept.
 * Returns null when there aren't at least 2 usable bullets (→ retry once, then give up).
 */
export function cleanModelOutput(text: string, knownCategories: string[]): Pick<InsightContent, 'bullets' | 'suggestions'> | null {
  const parsed = ModelOutput.safeParse(extractJson(text));
  if (!parsed.success) return null;
  const known = new Set(knownCategories.map((c) => c.trim().toLowerCase()));
  const bullets = parsed.data.bullets.flatMap((b) => {
    const r = InsightBullet.safeParse(b);
    return r.success ? [r.data] : [];
  });
  const suggestions = (parsed.data.suggestions ?? []).flatMap((x) => {
    const r = Suggestion.safeParse(x);
    if (!r.success) return [];
    const s = r.data;
    if ('category' in s && s.category !== null && !known.has(s.category.toLowerCase())) return [];
    if ((s.kind === 'avoid_hours' || s.kind === 'prefer_hours') && s.fromHour % 24 === s.toHour % 24) return [];
    return [s];
  });
  if (bullets.length < 2) return null;
  return { bullets: bullets.slice(0, 5), suggestions: suggestions.slice(0, 3) };
}

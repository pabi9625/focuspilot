import type { Repo } from '../db/repo';
import type { InsightRow } from '../db/schema';
import { replan, type PlanSummary } from '../planning/replan';
import { parseSettings, type AppliedHourPreference, type UserSettings } from '../planning/settings';
import { parseInsightContent, type Suggestion } from './content';

const key = (s: string) => s.trim().toLowerCase();
const MAX_PREFERENCES = 20;

/** Pure: settings after applying the suggestions (soft scheduler weights + caps). */
export function settingsWithSuggestions(settings: UserSettings, suggestions: Suggestion[], now: number, newId: () => string): UserSettings {
  const next: UserSettings = { ...settings, hourPreferences: [...settings.hourPreferences], estimatePads: { ...settings.estimatePads } };
  for (const s of suggestions) {
    switch (s.kind) {
      case 'avoid_hours':
      case 'prefer_hours': {
        const pref: AppliedHourPreference = {
          id: newId(),
          category: s.category,
          weekdays: s.weekdays ? [...new Set(s.weekdays)].sort() : null,
          fromHour: s.fromHour % 24,
          toHour: s.toHour,
          effect: s.kind === 'avoid_hours' ? 'avoid' : 'prefer',
          label: s.text,
          createdAt: now,
        };
        // Same window again replaces the older one (e.g. flipping avoid ↔ prefer).
        next.hourPreferences = next.hourPreferences.filter(
          (p) =>
            !(
              (p.category === null ? null : key(p.category)) === (pref.category === null ? null : key(pref.category)) &&
              JSON.stringify(p.weekdays) === JSON.stringify(pref.weekdays) &&
              p.fromHour === pref.fromHour &&
              p.toHour % 24 === pref.toHour % 24
            ),
        );
        next.hourPreferences.push(pref);
        break;
      }
      case 'pad_estimates':
        next.estimatePads[key(s.category)] = Math.round(s.factor * 100) / 100;
        break;
      case 'daily_cap':
        next.dailyCapMinutes = Math.min(16 * 60, Math.max(30, Math.round((s.hours * 60) / 15) * 15));
        break;
      case 'buffer':
        next.bufferMinutes = s.minutes;
        break;
    }
  }
  next.hourPreferences = next.hourPreferences.slice(-MAX_PREFERENCES);
  return next;
}

export type ApplyResult = { applied: number; plan: PlanSummary | null };

/**
 * "Apply suggestions to next week" (dashboard.dc.html, FR8.4): save the suggestions as scheduler
 * preferences + memories the agent can see, mark the insight applied, and re-plan. Idempotent.
 */
export async function applyInsightSuggestions(repo: Repo, insight: InsightRow, now: number, newId: () => string = () => crypto.randomUUID()): Promise<ApplyResult> {
  const content = parseInsightContent(insight.content);
  if (!content || content.appliedAt !== null || content.suggestions.length === 0) return { applied: 0, plan: null };

  const profile = await repo.getProfile();
  const settings = settingsWithSuggestions(parseSettings(profile.settings), content.suggestions, now, newId);
  await repo.updateProfile({ settings });

  const existing = new Set((await repo.listMemory()).map((m) => key(m.fact)));
  for (const s of content.suggestions) {
    if (!existing.has(key(s.text))) await repo.insertMemory({ category: 'insights', fact: s.text.slice(0, 300) });
  }
  await repo.updateInsight(insight.id, { content: JSON.stringify({ ...content, appliedAt: now }) });
  const plan = await replan(repo, now);
  return { applied: content.suggestions.length, plan };
}

/** Memory page: remove one applied hour preference or estimate pad, then re-plan. */
export async function removePreference(repo: Repo, now: number, target: { hourPreferenceId: string } | { padCategory: string }): Promise<void> {
  const profile = await repo.getProfile();
  const s = parseSettings(profile.settings);
  const settings: UserSettings =
    'hourPreferenceId' in target
      ? { ...s, hourPreferences: s.hourPreferences.filter((p) => p.id !== target.hourPreferenceId) }
      : { ...s, estimatePads: Object.fromEntries(Object.entries(s.estimatePads).filter(([c]) => c !== key(target.padCategory))) };
  await repo.updateProfile({ settings });
  await replan(repo, now).catch(() => undefined);
}

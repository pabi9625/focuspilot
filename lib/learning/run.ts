import type { Repo } from '../db/repo';
import { parseSettings } from '../planning/settings';
import { DAY } from '../time';
import { computeHourlyStats, estimateFactors, LEARNING_WINDOW_DAYS, skipReasons, type Learning } from './learn';

export function readLearning(settings: unknown): Learning | null {
  return parseSettings(settings).learning;
}

/** Nightly recompute (FR7.2): hourly stats → stats_hourly; factors and skip reasons → settings. */
export async function runLearning(repo: Repo, now: number): Promise<Learning> {
  const since = new Date(now - LEARNING_WINDOW_DAYS * DAY).toISOString();
  const range = { from: since, to: new Date(now).toISOString() };
  const [profile, blocks, tasks, checkins] = await Promise.all([
    repo.getProfile(),
    repo.listBlocks(range),
    repo.listTasks(),
    repo.listCheckinsSince(since),
  ]);
  await repo.replaceStats(computeHourlyStats(blocks, tasks, profile.timezone, now));
  const learning: Learning = {
    estimateFactors: estimateFactors(tasks, blocks, checkins),
    skipReasons: skipReasons(checkins, now),
    updatedAt: now,
  };
  const settings = { ...parseSettings(profile.settings), learning };
  await repo.updateProfile({ settings });
  return learning;
}

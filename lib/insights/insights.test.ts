import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import { paddedEstimate } from '../learning/learn';
import type { ProviderConfig } from '../llm';
import { memoryKV } from '../local/kv';
import { replan } from '../planning/replan';
import { parseSettings, UserSettings } from '../planning/settings';
import { addLocalDays, localDateKey, localParts, parseHHMM, zonedToUtc } from '../time';
import { applyInsightSuggestions, removePreference, settingsWithSuggestions } from './apply';
import { cleanModelOutput, extractJson, parseInsightContent, type Suggestion } from './content';
import { factsText, insightWeek, partOfDay, weekFacts } from './facts';
import { generateWeeklyInsight, INSIGHT_STATE_KEY, maybeWeeklyInsight } from './run';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (hhmm: string, d = 0) => zonedToUtc(addLocalDays(MON, d), parseHHMM(hhmm), TZ);
const iso = (ms: number) => new Date(ms).toISOString();
const SUN_EVENING = at('19:00', 6); // Sun 22 Nov 19:00

const usage = () => ({
  inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
});
const textResult = (text: string) => ({ content: [{ type: 'text' as const, text }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage: usage(), warnings: [] });
const cfg: ProviderConfig = { id: 'p1', type: 'openrouter', displayName: 'OpenRouter', apiKey: 'sk-test-123456', createdAt: 1 };

const GOOD_REPLY = JSON.stringify({
  bullets: [
    { tone: 'good', text: 'You finished 3 of 4 Study blocks before noon.' },
    { tone: 'warn', text: 'Late-night Study blocks were skipped every time (0 of 3).' },
    { tone: 'up', text: 'Move Study to mornings and keep evenings for Work.' },
  ],
  suggestions: [
    { kind: 'avoid_hours', category: 'Study', weekdays: null, fromHour: 22, toHour: 24, text: 'Stop scheduling Study after 10 PM' },
    { kind: 'pad_estimates', category: 'Work', factor: 1.4, text: 'Pad Work estimates by 1.4×' },
    { kind: 'avoid_hours', category: 'Gardening', weekdays: null, fromHour: 6, toHour: 9, text: 'Unknown category is dropped' },
  ],
});

/** A week of Study at 07:00 (mostly done) and 22:00 (always skipped), plus one Work block. */
async function seeded(now = SUN_EVENING) {
  let clock = now;
  const repo = new MemoryRepo(() => clock);
  const study = await repo.insertTask({ title: 'CA exam', category: 'Study', est_minutes: 600, remaining_minutes: 300, deadline_at: null, priority: 2, preferred_time: null, splittable: true, min_chunk_minutes: 30 });
  const work = await repo.insertTask({ title: 'Report', category: 'Work', est_minutes: 120, remaining_minutes: 120, deadline_at: null, priority: 3, preferred_time: null, splittable: true, min_chunk_minutes: 30 });
  const blocks = [];
  for (let d = 0; d < 6; d++) {
    blocks.push({ task_id: study.id, start_at: iso(at('07:00', d)), end_at: iso(at('08:00', d)), status: d === 2 ? ('partial' as const) : ('done' as const), google_event_id: null, created_by: 'ai' as const, reasons: [] });
    if (d < 3) blocks.push({ task_id: study.id, start_at: iso(at('22:00', d)), end_at: iso(at('23:00', d)), status: 'skipped' as const, google_event_id: null, created_by: 'ai' as const, reasons: [] });
  }
  blocks.push({ task_id: work.id, start_at: iso(at('14:00', 1)), end_at: iso(at('16:00', 1)), status: 'done' as const, google_event_id: null, created_by: 'ai' as const, reasons: [] });
  await repo.insertBlocks(blocks);
  await repo.insertProtected({ type: 'free_time', label: 'Football', start_at: iso(at('17:00', 3)), end_at: iso(at('19:00', 3)), rrule: null });
  return { repo, setNow: (t: number) => (clock = t), study, work };
}

describe('content validation', () => {
  it('extracts JSON from fences and chatter', () => {
    expect(extractJson('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('here: {"a":2} thanks')).toEqual({ a: 2 });
    expect(extractJson('no json')).toBeNull();
    expect(extractJson('{broken')).toBeNull();
  });

  it('keeps valid bullets/suggestions, drops invalid ones and unknown categories', () => {
    const out = cleanModelOutput(GOOD_REPLY, ['Study', 'Work'])!;
    expect(out.bullets).toHaveLength(3);
    expect(out.suggestions.map((s) => s.kind)).toEqual(['avoid_hours', 'pad_estimates']);
    const messy = JSON.stringify({
      bullets: [{ tone: 'good', text: 'Valid bullet number one.' }, { tone: 'meh', text: 'bad tone' }, { tone: 'up', text: 'Valid bullet number two.' }],
      suggestions: [{ kind: 'pick_times', text: 'Do the report at 3pm' }, { kind: 'daily_cap', hours: 99, text: 'cap' }, { kind: 'buffer', minutes: 15, text: 'Use 15 min buffers' }, { kind: 'prefer_hours', category: null, weekdays: null, fromHour: 9, toHour: 9, text: 'empty window' }],
    });
    const m = cleanModelOutput(messy, [])!;
    expect(m.bullets).toHaveLength(2);
    expect(m.suggestions).toEqual([{ kind: 'buffer', minutes: 15, text: 'Use 15 min buffers' }]);
  });

  it('needs at least 2 usable bullets', () => {
    expect(cleanModelOutput('{"bullets":[{"tone":"good","text":"Only one bullet here."}]}', [])).toBeNull();
    expect(cleanModelOutput('nope', [])).toBeNull();
    expect(parseInsightContent('not json')).toBeNull();
  });
});

describe('weekly facts', () => {
  it('insight week: Sunday from 18:00 = this week; before that and on Monday = last week', () => {
    const key = (ms: number) => localDateKey(insightWeek(ms, TZ).days[0]!);
    expect(key(SUN_EVENING)).toBe('2026-11-16');
    expect(key(at('17:59', 6))).toBe('2026-11-09');
    expect(key(at('08:00', 7))).toBe('2026-11-16');
    expect(partOfDay(7)).toMatch(/morning/);
    expect(partOfDay(23)).toMatch(/late night/);
  });

  it('computes completion, per-day, per-category and part-of-day facts from check-ins', async () => {
    const { repo } = await seeded();
    const week = insightWeek(SUN_EVENING, TZ);
    const f = weekFacts(
      { blocks: repo.blocks, tasks: repo.tasks, checkins: [], protectedRows: repo.protectedBlocks, learning: null, settings: parseSettings({}) },
      week,
      TZ,
    );
    expect(f.label).toBe('Mon 16 Nov – Sun 22 Nov 2026');
    expect(f.blocks).toEqual({ planned: 10, done: 6, partial: 1, skipped: 3, missed: 0 });
    expect(f.completionRate).toBeCloseTo(6.5 / 10);
    expect(f.freeTimeLabels).toEqual(['Football']);
    expect(f.restHours).toBe(2);
    expect(f.days[0]!.day).toBe('Mon 16 Nov');
    expect(f.days[6]!.day).toBe('Sun 22 Nov');
    expect(f.categories[0]).toMatchObject({ name: 'Study', skipped: 3 });
    expect(f.timeOfDay).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'Study', part: 'morning (5–12)', samples: 6 }),
        expect.objectContaining({ category: 'Study', part: 'late night (22–5)', rate: 0, samples: 3 }),
      ]),
    );
    const text = factsText(f);
    expect(text).toContain('Completion: 65%');
    expect(text).toContain('Football');
    expect(text.length).toBeLessThan(3000);
  });
});

describe('generateWeeklyInsight (fake LLM)', () => {
  it('stores validated bullets + suggestions, tracks usage, upserts per week', async () => {
    const { repo } = await seeded();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    const r = await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'user-chosen-model', model });
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    expect(r.row).toMatchObject({ period_start: '2026-11-16', period_end: '2026-11-22' });
    expect(r.content.suggestions).toHaveLength(2);
    expect(repo.usage).toEqual([expect.objectContaining({ provider: 'openrouter', model: 'user-chosen-model', prompt_tokens: 50, completion_tokens: 20 })]);
    // The prompt holds facts, not event titles or keys.
    const prompt = JSON.stringify(model.doGenerateCalls[0]!.prompt);
    expect(prompt).toContain('Completion: 65%');
    expect(prompt).not.toContain('sk-test');
    await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model });
    expect(repo.insights).toHaveLength(1);
  });

  it('retries once with a repair message, then gives up with a clear error', async () => {
    const { repo } = await seeded();
    const ok = new MockLanguageModelV4({ doGenerate: [textResult('I think you did great!'), textResult(GOOD_REPLY)] as never });
    expect((await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model: ok })).status).toBe('created');
    expect(ok.doGenerateCalls).toHaveLength(2);
    const bad = new MockLanguageModelV4({ doGenerate: textResult('still prose') });
    await expect(generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model: bad })).rejects.toThrow(/did not return usable insights/);
  });

  it('no planned blocks → no_data, no LLM call', async () => {
    const repo = new MemoryRepo(() => SUN_EVENING);
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    expect((await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model })).status).toBe('no_data');
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe('maybeWeeklyInsight (background schedule)', () => {
  it('Sunday evening: creates once, notifies once; later ticks are no-ops', async () => {
    const { repo } = await seeded();
    const kv = memoryKV();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    const created: string[] = [];
    const deps = (now: number) => ({ repo, kv, now, timezone: TZ, onCreated: async (c: { bullets: { text: string }[] }) => void created.push(c.bullets[0]!.text) });
    const llm = async () => ({ config: cfg, modelId: 'm', model });
    expect(await maybeWeeklyInsight(deps(at('17:00', 6)), llm)).toBe('no_data'); // before 18:00 → last week (empty)
    expect(await maybeWeeklyInsight(deps(SUN_EVENING), llm)).toBe('created'); // 18:00+ → this week
    expect(repo.insights[0]!.period_start).toBe('2026-11-16');
    expect(await maybeWeeklyInsight(deps(SUN_EVENING + 60_000), llm)).toBe('exists');
    expect(await maybeWeeklyInsight(deps(at('09:00', 7)), llm)).toBe('exists'); // Monday: same week
    expect(created).toEqual(['You finished 3 of 4 Study blocks before noon.']);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('a "Generate now" from mid-week is replaced on Sunday evening', async () => {
    const { repo, setNow } = await seeded();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    setNow(at('12:00', 3));
    await generateWeeklyInsight(repo, at('12:00', 3), { config: cfg, modelId: 'm', model }, insightWeek(SUN_EVENING, TZ));
    setNow(SUN_EVENING);
    const kv = memoryKV();
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING }, async () => ({ config: cfg, modelId: 'm', model }))).toBe('created');
    expect(repo.insights).toHaveLength(1);
    expect(repo.insights[0]!.created_at).toBe(iso(SUN_EVENING));
  });

  it('no model / failures retry at most every 3 hours; an existing insight is detected', async () => {
    const { repo } = await seeded();
    const kv = memoryKV();
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING }, async () => null)).toBe('no_model');
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING + 60_000 }, async () => null)).toBe('throttled');
    const broken = new MockLanguageModelV4({ doGenerate: textResult('prose') });
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING + 4 * 3600_000 }, async () => ({ config: cfg, modelId: 'm', model: broken }))).toBe('failed');
    const fresh = memoryKV();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model });
    expect(await maybeWeeklyInsight({ repo, kv: fresh, now: SUN_EVENING + 60_000 }, async () => null)).toBe('exists');
    expect((fresh.data.get(INSIGHT_STATE_KEY) as { donePeriod: string }).donePeriod).toBe('2026-11-16');
  });

  it('a week without planned work is marked done (no retries)', async () => {
    const repo = new MemoryRepo(() => SUN_EVENING);
    const kv = memoryKV();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING }, async () => ({ config: cfg, modelId: 'm', model }))).toBe('no_data');
    expect(await maybeWeeklyInsight({ repo, kv, now: SUN_EVENING + 60_000 }, async () => ({ config: cfg, modelId: 'm', model }))).toBe('exists');
  });
});

describe('Apply suggestions to next week', () => {
  const sugg: Suggestion[] = [
    { kind: 'avoid_hours', category: 'Study', weekdays: null, fromHour: 22, toHour: 24, text: 'Stop scheduling Study after 10 PM' },
    { kind: 'prefer_hours', category: 'Study', weekdays: [5, 1, 1], fromHour: 6, toHour: 12, text: 'Study on weekday mornings' },
    { kind: 'pad_estimates', category: 'Work', factor: 1.4, text: 'Pad Work estimates by 1.4×' },
    { kind: 'daily_cap', hours: 5.1, text: 'Lower the daily focus cap to 5h' },
    { kind: 'buffer', minutes: 15, text: 'Use 15 min buffers' },
  ];

  it('maps suggestions to settings (pure), replacing an identical window', () => {
    let n = 0;
    const s1 = settingsWithSuggestions(UserSettings.parse({}), sugg, 1, () => `id${++n}`);
    expect(s1.hourPreferences.map((p) => [p.effect, p.fromHour, p.toHour, p.weekdays])).toEqual([
      ['avoid', 22, 24, null],
      ['prefer', 6, 12, [1, 5]],
    ]);
    expect(s1.estimatePads).toEqual({ work: 1.4 });
    expect(s1.dailyCapMinutes).toBe(300);
    expect(s1.bufferMinutes).toBe(15);
    const flipped = settingsWithSuggestions(s1, [{ kind: 'prefer_hours', category: 'Study', weekdays: null, fromHour: 22, toHour: 24, text: 'Study late after all' }], 2, () => 'x');
    expect(flipped.hourPreferences).toHaveLength(2);
    expect(flipped.hourPreferences.at(-1)).toMatchObject({ id: 'x', effect: 'prefer', fromHour: 22 });
  });

  it('applies once: settings + memories + re-plan away from avoided hours; idempotent', async () => {
    const { repo, setNow } = await seeded();
    const model = new MockLanguageModelV4({ doGenerate: textResult(GOOD_REPLY) });
    const r = await generateWeeklyInsight(repo, SUN_EVENING, { config: cfg, modelId: 'm', model });
    if (r.status !== 'created') throw new Error('expected insight');
    // Next week: plenty of time only late at night and in the morning.
    const NEXT = at('21:30', 7);
    setNow(NEXT);
    await repo.replaceRules(['off'], [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '01:00', end_time: '06:30', kind: 'off' as const })));
    const out = await applyInsightSuggestions(repo, r.row, NEXT, () => 'pref-1');
    expect(out.applied).toBe(2);
    const s = parseSettings(repo.profile.settings);
    expect(s.hourPreferences).toEqual([expect.objectContaining({ id: 'pref-1', effect: 'avoid', category: 'Study', fromHour: 22, toHour: 24 })]);
    expect(s.estimatePads).toEqual({ work: 1.4 });
    expect(repo.memory.map((m) => [m.category, m.fact])).toEqual([
      ['insights', 'Stop scheduling Study after 10 PM'],
      ['insights', 'Pad Work estimates by 1.4×'],
    ]);
    const studyBlocks = repo.blocks.filter((b) => b.status === 'planned' && Date.parse(b.start_at) >= NEXT);
    expect(studyBlocks.length).toBeGreaterThan(0);
    for (const b of studyBlocks) expect(localParts(Date.parse(b.start_at), TZ).hour).not.toBeGreaterThanOrEqual(22);
    const stored = parseInsightContent(repo.insights[0]!.content)!;
    expect(stored.appliedAt).toBe(NEXT);
    expect((await applyInsightSuggestions(repo, repo.insights[0]!, NEXT)).applied).toBe(0);
    expect(repo.memory).toHaveLength(2);
    // New Work estimates are padded by the applied factor.
    expect(paddedEstimate(60, 'work', null, s.estimatePads)).toEqual({ minutes: 85, factor: 1.4 });
    expect(paddedEstimate(60, 'study', null, s.estimatePads)).toEqual({ minutes: 60, factor: null });

    await removePreference(repo, NEXT, { hourPreferenceId: 'pref-1' });
    await removePreference(repo, NEXT, { padCategory: 'Work' });
    expect(parseSettings(repo.profile.settings)).toMatchObject({ hourPreferences: [], estimatePads: {} });
    await replan(repo, NEXT);
  });
});

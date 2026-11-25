import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { MemoryRepo } from '../db/memory-repo';
import { KeyStore, type StorageArea } from '../llm';
import { addLocalDays, localParts, parseHHMM, zonedToUtc } from '../time';
import { HISTORY, selectHistory } from './history';
import { buildSystemPrompt, memorySummary } from './prompt';
import { NO_MODEL_MESSAGE, runAgentTurn, ToolTrace, trimOldMessages, type AgentEvent } from './run';
import { buildTools } from './tools';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const at = (dayOffset: number, hhmm: string) => zonedToUtc(addLocalDays(MON, dayOffset), parseHHMM(hhmm), TZ);
const hm = (iso: string) => {
  const p = localParts(Date.parse(iso), TZ);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

async function setup(nowMs = at(0, '08:00')) {
  let now = nowMs;
  const repo = new MemoryRepo(() => now);
  await repo.replaceRules(
    ['off'],
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: '23:30', end_time: '06:30', kind: 'off' as const })),
  );
  const tools = buildTools({ repo, now: () => now });
  /** Call a tool like the SDK does: validate input (applying defaults), then execute. */
  const call = async (name: string, args: unknown): Promise<any> => {
    const t = tools[name]!;
    const input = (t.inputSchema as ZodType).parse(args);
    return t.execute!(input, { toolCallId: 'x', messages: [] } as never);
  };
  return { repo, call, setNow: (ms: number) => (now = ms) };
}

describe('agent tools', () => {
  it('create_task + schedule_tasks plans the week deterministically', async () => {
    const { repo, call } = await setup();
    const created = await call('create_task', {
      tasks: [
        { title: 'AWS course', category: 'learning', est_minutes: 300 },
        { title: 'CA exam study', category: 'study', est_minutes: 480 },
        { title: 'Fix PaperPal login bug', category: 'work', est_minutes: 120, deadline: '2026-11-19', priority: 1 },
      ],
    });
    expect(created.created).toHaveLength(3);
    expect(created.created[2].deadline).toBe('2026-11-19T23:59');

    const plan = await call('schedule_tasks', {});
    expect(plan.unscheduled).toEqual([]);
    // Earliest deadline first: the bug fix goes first.
    expect(plan.placed[0].task).toBe('Fix PaperPal login bug');
    expect(plan.placed[0].start).toBe('2026-11-16T08:00');
    expect(plan.placed.every((p: { reasons: string[] }) => p.reasons.length >= 2)).toBe(true);
    expect(plan.changes.length).toBe(plan.placed.length);
    const total = repo.blocks.reduce((s, b) => s + (Date.parse(b.end_at) - Date.parse(b.start_at)) / 60_000, 0);
    expect(total).toBe(900);
  });

  it('reports work that does not fit instead of overbooking', async () => {
    const { call } = await setup();
    await call('create_task', { tasks: [{ title: 'Huge', est_minutes: 600, deadline: '2026-11-16T12:00' }] });
    const plan = await call('schedule_tasks', {});
    expect(plan.unscheduled[0].task).toBe('Huge');
    expect(plan.unscheduled[0].missing_minutes).toBeGreaterThan(0);
    expect(plan.unscheduled[0].suggestions.length).toBeGreaterThan(0);
  });

  it('add_free_time protects the window and moves work out', async () => {
    const { repo, call } = await setup(at(0, '18:00'));
    await call('create_task', { tasks: [{ title: 'CA study', est_minutes: 120 }] });
    await call('schedule_tasks', {});
    expect(hm(repo.blocks[0]!.start_at)).toBe('18:00');

    const r = await call('add_free_time', { start: '2026-11-16T19:00', end: '2026-11-16T21:00', label: 'Football' });
    expect(r.free_time.label).toBe('Football');
    expect(r.changes[0]).toEqual({ kind: 'free', start: '2026-11-16T19:00', end: '2026-11-16T21:00', title: 'Free time · Football' });
    for (const b of repo.blocks) {
      const s = Date.parse(b.start_at);
      const e = Date.parse(b.end_at);
      expect(s < at(0, '21:00') && e > at(0, '19:00')).toBe(false);
    }
  });

  it('add_busy_time saves a meeting as busy, and remove_protected_time removes it', async () => {
    const { repo, call } = await setup(at(0, '08:00'));
    await call('create_task', { tasks: [{ title: 'CA study', est_minutes: 60 }] });
    await call('schedule_tasks', {});
    expect(hm(repo.blocks[0]!.start_at)).toBe('08:00');

    const r = await call('add_busy_time', { start: '2026-11-16T08:00', end: '2026-11-16T09:00', label: 'Meeting', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
    expect(r.busy_time).toMatchObject({ label: 'Meeting', recurring: true });
    expect(r.changes[0]).toEqual({ kind: 'busy', start: '2026-11-16T08:00', end: '2026-11-16T09:00', title: 'Busy · Meeting' });
    const live = repo.blocks.filter((b) => b.status === 'planned');
    expect(live.every((b) => Date.parse(b.start_at) >= at(0, '09:00'))).toBe(true);

    const day = await call('get_schedule', { from: '2026-11-17' });
    expect(day.free_time).toMatchObject([{ id: r.busy_time.id, type: 'busy', label: 'Meeting', start: '2026-11-17T08:00' }]);

    expect(await call('remove_protected_time', { id: r.busy_time.id })).toMatchObject({ removed: r.busy_time.id });
    expect((await call('get_schedule', { from: '2026-11-17' })).free_time).toEqual([]);
  });

  it('add_free_time validates times and recurrence', async () => {
    const { call } = await setup();
    expect(await call('add_free_time', { start: '2026-11-16T19:00', end: '2026-11-16T18:00', label: 'x' })).toEqual({
      error: 'End must be after start.',
    });
    const bad = await call('add_free_time', { start: '2026-11-16T19:00', end: '2026-11-16T20:00', label: 'x', rrule: 'FREQ=MONTHLY' });
    expect(bad.error).toMatch(/FREQ/);
    const ok = await call('add_free_time', {
      start: '2026-11-21T16:00',
      end: '2026-11-21T18:00',
      label: 'Gym',
      rrule: 'FREQ=WEEKLY;BYDAY=SA',
    });
    expect(ok.free_time.recurring).toBe(true);
  });

  it('move_block moves to the asked time, rejects sleep/free time/past', async () => {
    const { repo, call } = await setup();
    await call('create_task', { tasks: [{ title: 'AWS', est_minutes: 60 }] });
    await call('schedule_tasks', {});
    const id = repo.blocks[0]!.id;

    const moved = await call('move_block', { block_id: id, new_start: '2026-11-17T10:00' });
    expect(moved.moved.start).toBe('2026-11-17T10:00');
    expect(repo.blocks.find((b) => b.id === id)).toMatchObject({ created_by: 'user', reasons: ['Moved here by you'] });

    expect((await call('move_block', { block_id: id, new_start: '2026-11-17T02:00' })).error).toMatch(/sleep/);
    await call('add_free_time', { start: '2026-11-18T10:00', end: '2026-11-18T12:00', label: 'Football' });
    expect((await call('move_block', { block_id: id, new_start: '2026-11-18T10:30' })).error).toMatch(/Football/);
    expect((await call('move_block', { block_id: id, new_start: '2026-11-15T10:00' })).error).toMatch(/past/);
    expect((await call('move_block', { block_id: 'nope', new_start: '2026-11-17T10:00' })).error).toBe('Block not found.');
  });

  it('delete_block re-plans the task elsewhere', async () => {
    const { repo, call } = await setup();
    await call('create_task', { tasks: [{ title: 'AWS', est_minutes: 60 }] });
    await call('schedule_tasks', {});
    const first = repo.blocks[0]!;
    const r = await call('delete_block', { block_id: first.id });
    expect(r.deleted).toBe(first.id);
    expect(repo.blocks).toHaveLength(1);
    expect(Date.parse(repo.blocks[0]!.start_at)).toBeGreaterThanOrEqual(Date.parse(first.end_at));
  });

  it('set_availability replaces only the kinds sent and re-plans', async () => {
    const { repo, call } = await setup();
    const r = await call('set_availability', {
      rules: [{ weekdays: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', kind: 'work' }],
    });
    expect(r.rules_saved).toBe(5);
    expect(repo.rules.filter((x) => x.kind === 'off')).toHaveLength(7);
    await call('set_availability', { rules: [], clear_kinds: ['work'] });
    expect(repo.rules.filter((x) => x.kind === 'work')).toHaveLength(0);
    // Invalid times are rejected by the tool's input schema (the SDK reports this back to the model).
    await expect(call('set_availability', { rules: [{ weekdays: [1], start: '9am', end: '17:00', kind: 'work' }] })).rejects.toThrow();
  });

  it('set_mode off defaults to the next wake time and moves work out of it', async () => {
    const { repo, call } = await setup(at(0, '20:00'));
    await call('create_task', { tasks: [{ title: 'AWS', est_minutes: 60 }] });
    await call('schedule_tasks', {});
    expect(hm(repo.blocks[0]!.start_at)).toBe('20:00');
    const r = await call('set_mode', { mode: 'off' });
    expect(r.until).toBe('2026-11-17T06:30');
    expect(repo.profile.mode).toBe('off');
    expect(repo.blocks.every((b) => Date.parse(b.start_at) >= at(1, '06:30'))).toBe(true);

    const on = await call('set_mode', { mode: 'on' });
    expect(on.until).toBeNull();
    expect(repo.profile.off_until).toBeNull();
  });

  it('log_checkin records the answer and re-plans skipped work', async () => {
    const { repo, call, setNow } = await setup();
    await call('create_task', { tasks: [{ title: 'AWS', est_minutes: 60 }] });
    await call('schedule_tasks', {});
    setNow(at(0, '08:30'));
    const r = await call('log_checkin', { block_id: repo.blocks[0]!.id, status: 'not_doing', note: 'doing CA instead' });
    expect(r.block).toBe('skipped');
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].start >= '2026-11-16T09:00').toBe(true);
    expect((await call('log_checkin', { block_id: 'nope', status: 'done' })).error).toMatch(/no longer exists/);
  });

  it('complete_task, update_task, remember/forget, get_schedule, get_stats', async () => {
    const { repo, call } = await setup();
    const { created } = await call('create_task', { tasks: [{ title: 'AWS', est_minutes: 120 }, { title: 'Bug', est_minutes: 60 }] });
    await call('schedule_tasks', {});

    const upd = await call('update_task', { task_id: created[1].task_id, deadline: '2026-11-18T17:00', priority: 1 });
    expect(upd.title).toBe('Bug');
    expect((await repo.getTask(created[1].task_id))?.deadline_at).toBe(new Date(at(2, '17:00')).toISOString());
    expect((await call('update_task', { task_id: 'nope' })).error).toBe('Task not found.');

    const done = await call('complete_task', { task_id: created[0].task_id });
    expect(done).toMatchObject({ status: 'done', removed_blocks: 1 });

    const mem = await call('remember', { fact: 'I focus best in the morning' });
    expect(repo.memory).toHaveLength(1);
    expect(await call('forget', { memory_id: mem.memory_id })).toEqual({ deleted: mem.memory_id });
    expect((await call('forget', { memory_id: mem.memory_id })).error).toBe('Memory not found.');

    await call('add_free_time', { start: '2026-11-16T19:00', end: '2026-11-16T21:00', label: 'Football' });
    const sched = await call('get_schedule', {});
    expect(sched.mode).toBe('on');
    expect(sched.blocks.map((b: { task: string }) => b.task)).toEqual(['Bug']);
    expect(sched.free_time[0]).toMatchObject({ label: 'Football', start: '2026-11-16T19:00' });

    const stats = await call('get_stats', { period: 'today' });
    expect(stats).toMatchObject({ blocksPlanned: 1, blocksDone: 0, restMinutesHonored: 120, completionRate: null });
  });
});

// ---------------------------------------------------------------------------
// Agent loop with a fake LLM
// ---------------------------------------------------------------------------
const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } };

function scriptedModel(steps: Array<{ tools?: Array<{ name: string; input: unknown }>; text?: string }>) {
  let i = 0;
  let id = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[Math.min(i++, steps.length - 1)]!;
      const chunks: unknown[] = [{ type: 'stream-start', warnings: [] }];
      if (step.text) {
        chunks.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' });
      }
      for (const t of step.tools ?? []) {
        chunks.push({ type: 'tool-call', toolCallId: `call-${++id}`, toolName: t.name, input: JSON.stringify(t.input) });
      }
      chunks.push({
        type: 'finish',
        finishReason: { unified: step.tools?.length ? 'tool-calls' : 'stop', raw: undefined },
        usage,
      });
      return { stream: new ReadableStream({ start: (c) => { for (const x of chunks) c.enqueue(x); c.close(); } }) } as never;
    },
  });
}

async function collect(gen: AsyncGenerator<AgentEvent>) {
  const events: AgentEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

describe('runAgentTurn', () => {
  it('plans from chat: saves messages, streams text, emits change cards and quick replies, tracks usage', async () => {
    const { repo } = await setup();
    const model = scriptedModel([
      { tools: [{ name: 'create_task', input: { tasks: [{ title: 'AWS course', est_minutes: 120 }] } }] },
      { tools: [{ name: 'schedule_tasks', input: {} }] },
      { tools: [{ name: 'suggest_replies', input: { options: ['Looks good', 'Move it to tomorrow'] } }], text: 'Planned AWS course for 8:00 AM.' },
      { text: '' },
    ]);
    const events = await collect(runAgentTurn({ repo, userText: 'I need 2h for the AWS course', now: () => at(0, '08:00'), model }));

    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toContain('Planned AWS course');
    expect(events.find((e) => e.type === 'changes')).toEqual({
      type: 'changes',
      items: [{ kind: 'block', start: '2026-11-16T08:00', end: '2026-11-16T10:00', title: 'AWS course' }],
    });
    expect(events.find((e) => e.type === 'suggestions')).toEqual({ type: 'suggestions', options: ['Looks good', 'Move it to tomorrow'] });
    expect(events.at(-1)?.type).toBe('done');

    expect(repo.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    const trace = ToolTrace.parse(repo.messages[1]!.tool_calls);
    expect(trace.map((t) => t.name)).toEqual(['create_task', 'schedule_tasks', 'suggest_replies']);
    expect(repo.usage.length).toBeGreaterThan(0);
    expect(repo.usage.every((u) => u.prompt_tokens === 400 || u.prompt_tokens > 0)).toBe(true);
    // The turn's total usage is emitted and saved on the assistant message.
    const usageEvent = events.find((e) => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>;
    expect(usageEvent.promptTokens).toBe(repo.usage.reduce((n, u) => n + u.prompt_tokens, 0));
    expect(usageEvent.promptTokens).toBeGreaterThan(0);
    expect(repo.messages[1]!.prompt_tokens).toBe(usageEvent.promptTokens);
    expect(repo.messages[1]!.completion_tokens).toBe(usageEvent.completionTokens);
    expect(repo.messages[0]!.prompt_tokens).toBeUndefined();
    expect(repo.blocks).toHaveLength(1);
  });

  it('tells the user to configure a model when none is set', async () => {
    const { repo } = await setup();
    const empty: StorageArea = { get: async () => ({}), set: async () => undefined, remove: async () => undefined };
    const events = await collect(runAgentTurn({ repo, userText: 'hi', keyStore: new KeyStore(() => empty) }));
    expect(events).toEqual([{ type: 'error', message: NO_MODEL_MESSAGE }, { type: 'done', message: null }]);
    expect(repo.messages).toHaveLength(0);
  });

  it('caps tool calls at 6 per message (suggest_replies does not count)', async () => {
    const { repo } = await setup();
    const spam = Array.from({ length: 10 }, () => ({ tools: [{ name: 'get_stats', input: {} }] }));
    const model = scriptedModel([...spam]);
    const events = await collect(runAgentTurn({ repo, userText: 'stats?', now: () => at(0, '08:00'), model }));
    const toolStarts = events.filter((e) => e.type === 'tool-start').length;
    expect(toolStarts).toBeLessThanOrEqual(6);
  });

  it('replies with a fallback when the model only calls tools', async () => {
    const { repo } = await setup();
    const model = scriptedModel([{ tools: [{ name: 'get_stats', input: {} }] }, { text: '' }]);
    const events = await collect(runAgentTurn({ repo, userText: 'x', now: () => at(0, '08:00'), model }));
    expect(events.some((e) => e.type === 'text' && e.text === 'Done.')).toBe(true);
  });

  it('includes history and a compact prompt; trims old messages', async () => {
    const { repo } = await setup();
    await repo.insertMessage({ role: 'user', content: 'earlier', tool_calls: null });
    const model = scriptedModel([{ text: 'ok' }]);
    await collect(runAgentTurn({ repo, userText: 'now', now: () => at(0, '08:00'), model }));
    const prompt = model.doStreamCalls[0]!.prompt;
    expect(prompt[0]!.role).toBe('system');
    expect(JSON.stringify(prompt)).toContain('earlier');

    repo.messages[0]!.created_at = new Date(at(-100, '08:00')).toISOString();
    await trimOldMessages(repo, at(0, '08:00'));
    expect(repo.messages.some((m) => m.content === 'earlier')).toBe(false);
  });
});

describe('system prompt', () => {
  it('includes time, rules, tasks, blocks and memory, and keeps memory within budget', async () => {
    const { repo } = await setup();
    await repo.replaceRules(['work'], [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_time: '09:00:00', end_time: '17:00:00', kind: 'work' as const })));
    await repo.insertTask({
      title: 'AWS course',
      category: 'learning',
      est_minutes: 300,
      remaining_minutes: 180,
      deadline_at: new Date(at(3, '17:00')).toISOString(),
      priority: 2,
      preferred_time: null,
      splittable: true,
      min_chunk_minutes: 30,
    });
    const prompt = buildSystemPrompt({
      now: at(0, '16:12'),
      profile: await repo.getProfile(),
      rules: await repo.listRules(),
      tasks: await repo.listTasks(),
      todayBlocks: [],
      memory: [{ id: 'm1', user_id: 'u', category: 'focus', fact: 'I focus best in the morning', created_at: '2026-01-01', updated_at: '2026-01-01' }],
    });
    expect(prompt).toContain('Mon 2026-11-16 16:12 (Asia/Colombo)');
    expect(prompt).toContain('Off / sleep: every day 23:30–06:30');
    expect(prompt).toContain('Work (soft preference): Mon, Tue, Wed, Thu, Fri 09:00–17:00');
    expect(prompt).toContain('AWS course · learning · 3h left of 5h · deadline 2026-11-19T17:00 · priority 2');
    expect(prompt).toContain('I focus best in the morning');
    expect(prompt).toContain('nothing planned today');

    const many = Array.from({ length: 200 }, (_, i) => ({
      id: `m${i}`,
      user_id: 'u',
      category: 'c',
      fact: 'x'.repeat(100),
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    }));
    expect(memorySummary(many).length).toBeLessThanOrEqual(3200);
    expect(memorySummary([])).toBe('- nothing saved yet');
  });
});

describe('chat history selection', () => {
  const T0 = Date.parse('2026-11-16T08:00:00Z');
  const row = (i: number, minutesAgo: number, role: 'user' | 'assistant' = i % 2 ? 'assistant' : 'user', content = `m${i}`) =>
    ({ id: `id${i}`, user_id: 'u', role, content, tool_calls: null, created_at: new Date(T0 - minutesAgo * 60_000).toISOString() }) as never;

  it('keeps only the most recent messages', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i, 12 - i));
    const out = selectHistory(rows, { now: T0 });
    expect(out.length).toBeLessThanOrEqual(HISTORY.maxMessages);
    expect(out.at(-1)?.content).toBe('m11');
    expect(out[0]?.role).toBe('user');
  });

  it('drops messages before "New chat" and before a long idle gap', () => {
    const rows = [row(0, 600), row(1, 599), row(2, 10), row(3, 9), row(4, 2), row(5, 1)];
    expect(selectHistory(rows, { now: T0 }).map((m) => m.content)).toEqual(['m2', 'm3', 'm4', 'm5']);
    expect(selectHistory(rows, { now: T0, since: T0 - 5 * 60_000 }).map((m) => m.content)).toEqual(['m4', 'm5']);
  });

  it('clips long messages and respects the total budget', () => {
    const long = 'x'.repeat(5000);
    const rows = Array.from({ length: 8 }, (_, i) => row(i, 8 - i, undefined, long));
    const out = selectHistory(rows, { now: T0 });
    const total = out.reduce((n, m) => n + String(m.content).length, 0);
    expect(total).toBeLessThanOrEqual(HISTORY.maxTotalChars);
    expect(out.every((m) => String(m.content).length <= HISTORY.maxCharsPerMessage)).toBe(true);
  });
});

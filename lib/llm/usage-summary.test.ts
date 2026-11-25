import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../db/memory-repo';
import { chatTokenTotal, toChatMessage, type ChatMessage } from '../ui/chat/useChat';
import { monthStartIso, summarizeUsage } from './usage-summary';

describe('summarizeUsage', () => {
  it('totals tokens and calls and sorts rows by total tokens', () => {
    const s = summarizeUsage([
      { provider: 'openai', model: 'small', prompt_tokens: 10, completion_tokens: 5, calls: 1 },
      { provider: 'anthropic', model: 'big', prompt_tokens: 900, completion_tokens: 100, calls: 3 },
      { provider: 'deepseek', model: 'tie', prompt_tokens: 10, completion_tokens: 5, calls: 2 },
    ]);
    expect(s).toMatchObject({ promptTokens: 920, completionTokens: 110, totalTokens: 1030, calls: 6 });
    expect(s.rows.map((r) => r.model)).toEqual(['big', 'tie', 'small']);
    expect(s.rows[0]!.total).toBe(1000);
  });

  it('is all zeros for no rows', () => {
    expect(summarizeUsage([])).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0, rows: [] });
  });
});

describe('monthStartIso', () => {
  it('is local midnight on the 1st in the user timezone', () => {
    // 2026-11-01 02:00 in Colombo (+05:30) is still Oct 31 in UTC.
    const now = Date.parse('2026-10-31T20:30:00Z');
    expect(monthStartIso(now, 'Asia/Colombo')).toBe('2026-10-31T18:30:00.000Z');
    expect(monthStartIso(now, 'UTC')).toBe('2026-10-01T00:00:00.000Z');
  });
});

describe('MemoryRepo.usageTotals', () => {
  it('groups by provider/model and filters by since', async () => {
    let now = Date.parse('2026-11-01T00:00:00Z');
    const repo = new MemoryRepo(() => now);
    await repo.insertUsage({ provider: 'openai', model: 'm', prompt_tokens: 5, completion_tokens: 1 });
    now += 60_000;
    await repo.insertUsage({ provider: 'openai', model: 'm', prompt_tokens: 7, completion_tokens: 2 });
    await repo.insertUsage({ provider: 'google', model: 'g', prompt_tokens: 3, completion_tokens: 3 });
    expect(await repo.usageTotals(null)).toEqual([
      { provider: 'openai', model: 'm', prompt_tokens: 12, completion_tokens: 3, calls: 2 },
      { provider: 'google', model: 'g', prompt_tokens: 3, completion_tokens: 3, calls: 1 },
    ]);
    expect(await repo.usageTotals(new Date(now).toISOString())).toEqual([
      { provider: 'openai', model: 'm', prompt_tokens: 7, completion_tokens: 2, calls: 1 },
      { provider: 'google', model: 'g', prompt_tokens: 3, completion_tokens: 3, calls: 1 },
    ]);
  });
});

describe('chat token counts', () => {
  const base = { id: '00000000-0000-4000-8000-000000000001', user_id: '00000000-0000-4000-8000-000000000002', tool_calls: null, created_at: '2026-11-25T08:00:00Z' };

  it('reads per-reply usage from saved messages (null when not recorded)', () => {
    expect(toChatMessage({ ...base, role: 'assistant', content: 'hi', prompt_tokens: 120, completion_tokens: 30 })?.usage).toEqual({ in: 120, out: 30 });
    expect(toChatMessage({ ...base, role: 'assistant', content: 'old' })?.usage).toBeNull();
    expect(toChatMessage({ ...base, role: 'user', content: 'q', prompt_tokens: null, completion_tokens: null })?.usage).toBeNull();
  });

  it('sums usage across the current chat', () => {
    const m = (usage: ChatMessage['usage']): ChatMessage => ({
      id: 'x', role: 'assistant', text: '', changes: [], suggestions: [], error: null, pending: false, createdAt: 0, usage,
    });
    expect(chatTokenTotal([m({ in: 100, out: 10 }), m(null), m({ in: 50, out: 5 })])).toEqual({ in: 150, out: 15 });
    expect(chatTokenTotal([])).toEqual({ in: 0, out: 0 });
  });
});

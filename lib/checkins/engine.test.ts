import { describe, expect, it } from 'vitest';
import { addLocalDays, parseHHMM, zonedToUtc } from '../time';
import { dueActions, GAP_MS, isQuiet, nextWake, slotsFor, type EngineBlock, type EngineState, type SlotRecord } from './engine';

const TZ = 'Asia/Colombo';
const MON = { year: 2026, month: 11, day: 16 };
const MIN = 60_000;
const at = (hhmm: string, dayOffset = 0) => zonedToUtc(addLocalDays(MON, dayOffset), parseHHMM(hhmm), TZ);

const block = (over: Partial<EngineBlock> = {}): EngineBlock => ({
  id: 'b1',
  title: 'AWS course — Module 3',
  start: at('16:00'),
  end: at('17:00'),
  status: 'planned',
  ...over,
});

const sleep = [
  { start: at('23:30', -1), end: at('06:30') },
  { start: at('23:30'), end: at('06:30', 1) },
];

function state(over: Partial<EngineState> = {}): EngineState {
  return {
    now: at('16:30'),
    timezone: TZ,
    blocks: [block()],
    slots: [],
    intervalMinutes: 30,
    noResponseMinutes: 15,
    offTime: sleep,
    protectedTime: [],
    mode: 'on',
    offUntil: null,
    lastTickAt: at('16:29'),
    lastActivityAt: at('16:00'),
    offlinePromptDay: null,
    offlineSnoozedUntil: null,
    catchupShownAt: null,
    lastStartOfDay: '2026-11-16',
    ...over,
  };
}

const asked = (slotAt: number, over: Partial<SlotRecord> = {}): SlotRecord => ({
  blockId: 'b1',
  slotAt,
  askedAt: slotAt,
  answeredAt: null,
  followupAt: null,
  ...over,
});

const types = (s: EngineState) => dueActions(s).map((a) => a.type);

describe('slotsFor', () => {
  it('asks every interval during the block and once at the end', () => {
    expect(slotsFor(block(), 30)).toEqual([
      { blockId: 'b1', slotAt: at('16:30'), final: false },
      { blockId: 'b1', slotAt: at('17:00'), final: true },
    ]);
    expect(slotsFor(block(), 60)).toEqual([{ blockId: 'b1', slotAt: at('17:00'), final: true }]);
    expect(slotsFor(block({ end: at('18:00') }), 15)).toHaveLength(8);
  });
});

describe('dueActions — asking', () => {
  it('asks when a slot is due (30-min default)', () => {
    expect(dueActions(state())).toEqual([{ type: 'ask', blockId: 'b1', slotAt: at('16:30'), final: false }]);
  });

  it('asks only once per slot (idempotent)', () => {
    expect(types(state({ slots: [asked(at('16:30'))] }))).toEqual([]);
  });

  it('asks for the final status at block end', () => {
    const s = state({ now: at('17:00'), slots: [asked(at('16:30'), { answeredAt: at('16:31') })] });
    expect(dueActions(s)).toEqual([{ type: 'ask', blockId: 'b1', slotAt: at('17:00'), final: true }]);
  });

  it('asks only the latest due slot when several are due', () => {
    const s = state({ now: at('17:05'), lastTickAt: at('17:04') });
    expect(dueActions(s)).toEqual([{ type: 'ask', blockId: 'b1', slotAt: at('17:00'), final: true }]);
  });

  it('stops asking once the block is done, skipped or moved', () => {
    for (const status of ['done', 'partial', 'skipped', 'moved', 'no_response'] as const) {
      expect(types(state({ blocks: [block({ status })] }))).toEqual([]);
    }
  });

  it('keeps asking for active blocks (answered "On it")', () => {
    expect(types(state({ blocks: [block({ status: 'active' })] }))).toEqual(['ask']);
  });

  it('does not ask before the first slot', () => {
    expect(types(state({ now: at('16:10'), lastTickAt: at('16:09') }))).toEqual([]);
  });
});

describe('dueActions — quiet times (FR4.6, FR6)', () => {
  it('never asks in off mode', () => {
    expect(types(state({ mode: 'off' }))).toEqual([]);
    expect(types(state({ mode: 'off', offUntil: at('18:00') }))).toEqual([]);
  });

  it('switches back on when off_until has passed, then asks', () => {
    expect(types(state({ mode: 'off', offUntil: at('16:00') }))).toEqual(['mode_on', 'ask']);
  });

  it('never asks during protected free time or sleep', () => {
    expect(types(state({ protectedTime: [{ start: at('16:15'), end: at('18:00') }] }))).toEqual([]);
    const late = block({ start: at('23:00'), end: at('23:59') });
    expect(types(state({ now: at('23:35'), lastTickAt: at('23:34'), blocks: [late] }))).toEqual([]);
    expect(isQuiet(state(), at('03:00'))).toBe(true);
  });

  it('does not send follow-ups during quiet time', () => {
    const s = state({
      now: at('16:50'),
      lastTickAt: at('16:49'),
      slots: [asked(at('16:30'))],
      protectedTime: [{ start: at('16:40'), end: at('18:00') }],
    });
    expect(types(s)).toEqual([]);
  });
});

describe('dueActions — no response (FR4.5)', () => {
  it('sends exactly one follow-up after 15 minutes', () => {
    const s = state({ now: at('16:45'), lastTickAt: at('16:44'), slots: [asked(at('16:30'))] });
    expect(dueActions(s)).toEqual([{ type: 'followup', blockId: 'b1', slotAt: at('16:30'), final: false }]);
    const after = state({ now: at('16:55'), lastTickAt: at('16:54'), slots: [asked(at('16:30'), { followupAt: at('16:45') })] });
    expect(types(after)).toEqual([]);
  });

  it('marks the block missed when the final check-in is ignored after the follow-up', () => {
    const slots = [asked(at('16:30'), { answeredAt: at('16:31') }), asked(at('17:00'), { followupAt: at('17:15') })];
    const s = state({ now: at('17:30'), lastTickAt: at('17:29'), slots });
    expect(dueActions(s)).toEqual([{ type: 'missed_block', blockId: 'b1', slotAt: at('17:00') }]);
  });

  it('does nothing more once a check-in is answered', () => {
    const s = state({ now: at('16:50'), lastTickAt: at('16:49'), slots: [asked(at('16:30'), { answeredAt: at('16:32') })] });
    expect(types(s)).toEqual([]);
  });
});

describe('dueActions — catch-up after the browser was closed (FR4.8)', () => {
  const blocks = [
    block({ id: 'a', start: at('13:00'), end: at('14:00') }),
    block({ id: 'b', start: at('14:30'), end: at('15:30') }),
    block({ id: 'c', start: at('16:00'), end: at('17:00') }),
  ];

  it('sends one catch-up for missed slots instead of a burst, and still asks the current one', () => {
    const s = state({ now: at('16:35'), lastTickAt: at('12:00'), blocks });
    const actions = dueActions(s);
    const catchup = actions.find((a) => a.type === 'catchup');
    expect(catchup && catchup.type === 'catchup' ? catchup.missed.map((m) => m.blockId) : []).toEqual(['a', 'a', 'b', 'b']);
    expect(actions.filter((a) => a.type === 'ask')).toEqual([{ type: 'ask', blockId: 'c', slotAt: at('16:30'), final: false }]);
  });

  it('shows the catch-up only once per gap', () => {
    const s = state({ now: at('16:35'), lastTickAt: at('12:00'), blocks, catchupShownAt: at('16:34') });
    expect(types(s)).not.toContain('catchup');
  });

  it('a short gap is not a catch-up', () => {
    const s = state({ now: at('16:35'), lastTickAt: at('16:35') - GAP_MS + MIN, blocks });
    expect(types(s)).not.toContain('catchup');
  });
});

describe('dueActions — going offline (FR6.3) and start of day', () => {
  const noBlocks = { blocks: [] as EngineBlock[] };

  it('asks 30 min before bedtime', () => {
    const s = state({ ...noBlocks, now: at('23:05'), lastTickAt: at('23:04') });
    expect(dueActions(s)).toEqual([{ type: 'ask_offline', reason: 'bedtime' }]);
  });

  it('asks in the evening after 60+ min without activity', () => {
    const s = state({ ...noBlocks, now: at('21:00'), lastTickAt: at('20:59'), lastActivityAt: at('19:55') });
    expect(dueActions(s)).toEqual([{ type: 'ask_offline', reason: 'idle' }]);
    expect(types(state({ ...noBlocks, now: at('21:00'), lastActivityAt: at('20:30') }))).toEqual([]);
  });

  it('asks at most once per day and respects snooze; never during a block', () => {
    expect(types(state({ ...noBlocks, now: at('23:05'), offlinePromptDay: '2026-11-16' }))).toEqual([]);
    expect(types(state({ ...noBlocks, now: at('23:05'), offlineSnoozedUntil: at('23:20') }))).toEqual([]);
    const evening = block({ start: at('22:30'), end: at('23:20') });
    expect(types(state({ now: at('23:05'), lastTickAt: at('23:04'), blocks: [evening] }))).not.toContain('ask_offline');
  });

  it('runs a start-of-day re-plan once per local day after waking', () => {
    expect(types(state({ ...noBlocks, now: at('06:31'), lastStartOfDay: '2026-11-15' }))).toEqual(['start_of_day']);
    expect(types(state({ ...noBlocks, now: at('03:00'), lastStartOfDay: '2026-11-15' }))).toEqual([]); // asleep
  });

  it('finds the next wake-up', () => {
    expect(nextWake(sleep, at('23:45'))).toBe(at('06:30', 1));
    expect(nextWake(sleep, at('12:00'))).toBe(at('06:30', 1));
    expect(nextWake([], at('12:00'))).toBeNull();
  });
});

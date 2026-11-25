import type {
  BlockPatch,
  CalendarAccountPatch,
  NewCalendarAccount,
  NewExternalEvent,
  NewStat,
  NewBlock,
  NewCheckin,
  NewMemory,
  NewMessage,
  NewProtected,
  NewRule,
  NewTask,
  NewInsight,
  NewUsage,
  ProfilePatch,
  Range,
  Repo,
  TaskPatch,
} from './repo';
import type {
  AvailabilityRuleRow,
  CalendarAccountRow,
  CheckinRow,
  ExternalEventRow,
  InsightRow,
  MessageRow,
  ProfileRow,
  ProtectedBlockRow,
  ScheduleBlockRow,
  StatsHourlyRow,
  TaskRow,
  UsageTotalRow,
  UserMemoryRow,
} from './schema';

const USER = '00000000-0000-4000-8000-000000000001';
let counter = 0;
const uuid = () => {
  counter++;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
};

const overlaps = (r: { start_at: string; end_at: string }, range: Range) =>
  Date.parse(r.start_at) < Date.parse(range.to) && Date.parse(r.end_at) > Date.parse(range.from);

/** In-memory Repo for tests (single user). Mirrors the DB constraints that matter. */
export class MemoryRepo implements Repo {
  profile: ProfileRow;
  tasks: TaskRow[] = [];
  blocks: ScheduleBlockRow[] = [];
  protectedBlocks: ProtectedBlockRow[] = [];
  rules: AvailabilityRuleRow[] = [];
  events: ExternalEventRow[] = [];
  accounts: CalendarAccountRow[] = [];
  checkins: CheckinRow[] = [];
  memory: UserMemoryRow[] = [];
  stats: StatsHourlyRow[] = [];
  messages: MessageRow[] = [];
  usage: (NewUsage & { created_at: string })[] = [];
  insights: InsightRow[] = [];

  constructor(
    private readonly clock: () => number = Date.now,
    timezone = 'Asia/Colombo',
  ) {
    this.profile = {
      user_id: USER,
      display_name: 'Test',
      timezone,
      mode: 'on',
      off_until: null,
      settings: {},
      created_at: new Date(0).toISOString(),
    };
  }

  private now() {
    return new Date(this.clock()).toISOString();
  }

  async getProfile() {
    return structuredClone(this.profile);
  }
  async updateProfile(patch: ProfilePatch) {
    this.profile = { ...this.profile, ...patch };
    return structuredClone(this.profile);
  }

  async listTasks(status?: TaskRow['status'][]) {
    return structuredClone(this.tasks.filter((t) => !status || status.includes(t.status)));
  }
  async getTask(id: string) {
    return structuredClone(this.tasks.find((t) => t.id === id) ?? null);
  }
  async insertTask(task: NewTask) {
    const row: TaskRow = { id: uuid(), user_id: USER, created_at: this.now(), status: 'open', ...task };
    this.tasks.push(row);
    return structuredClone(row);
  }
  async updateTask(id: string, patch: TaskPatch) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new Error('Task not found');
    Object.assign(t, patch);
    return structuredClone(t);
  }

  async listBlocks(range: Range) {
    return structuredClone(
      this.blocks.filter((b) => overlaps(b, range)).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at)),
    );
  }
  async getBlock(id: string) {
    return structuredClone(this.blocks.find((b) => b.id === id) ?? null);
  }
  async insertBlocks(blocks: NewBlock[]) {
    const created = blocks.map((b) => {
      if (!this.tasks.some((t) => t.id === b.task_id)) throw new Error('FK: task not found');
      return { ...b, id: b.id ?? uuid(), user_id: USER } as ScheduleBlockRow;
    });
    this.blocks.push(...created);
    return structuredClone(created);
  }
  async updateBlock(id: string, patch: BlockPatch) {
    const b = this.blocks.find((x) => x.id === id);
    if (!b) throw new Error('Block not found');
    Object.assign(b, patch);
    return structuredClone(b);
  }
  async deleteBlocks(ids: string[]) {
    this.blocks = this.blocks.filter((b) => !ids.includes(b.id));
    this.checkins = this.checkins.filter((c) => !ids.includes(c.block_id));
  }

  async listProtected(range: Range) {
    return structuredClone(this.protectedBlocks.filter((p) => p.rrule !== null || overlaps(p, range)));
  }
  async insertProtected(row: NewProtected) {
    const created = { ...row, id: uuid(), user_id: USER };
    this.protectedBlocks.push(created);
    return structuredClone(created);
  }
  async deleteProtected(id: string) {
    this.protectedBlocks = this.protectedBlocks.filter((p) => p.id !== id);
  }

  async listRules() {
    return structuredClone(this.rules);
  }
  async replaceRules(kinds: AvailabilityRuleRow['kind'][], rows: NewRule[]) {
    this.rules = [...this.rules.filter((r) => !kinds.includes(r.kind)), ...rows.map((r) => ({ ...r, id: uuid(), user_id: USER }))];
    return structuredClone(this.rules);
  }

  async listExternalEvents(range: Range) {
    return structuredClone(this.events.filter((e) => overlaps(e, range)));
  }

  async upsertExternalEvents(rows: NewExternalEvent[]) {
    for (const r of rows) {
      if (!this.accounts.some((a) => a.id === r.account_id)) throw new Error('FK: account not found');
      const existing = this.events.find((e) => e.account_id === r.account_id && e.provider_event_id === r.provider_event_id);
      if (existing) Object.assign(existing, r, { updated_at: this.now() });
      else this.events.push({ ...r, id: uuid(), user_id: USER, updated_at: this.now() });
    }
  }
  async deleteExternalEvents(ids: string[]) {
    this.events = this.events.filter((e) => !ids.includes(e.id));
  }

  async clearEventTitles() {
    for (const e of this.events) e.title = null;
  }

  async listCalendarAccounts() {
    return structuredClone([...this.accounts].sort((a, b) => a.email.localeCompare(b.email)));
  }
  async upsertCalendarAccount(row: NewCalendarAccount) {
    const existing = this.accounts.find((a) => a.provider === row.provider && a.email === row.email);
    if (existing) {
      Object.assign(existing, row);
      return structuredClone(existing);
    }
    const created: CalendarAccountRow = {
      id: uuid(),
      user_id: USER,
      is_primary: false,
      focuspilot_calendar_id: null,
      last_synced_at: null,
      ...row,
    };
    this.accounts.push(created);
    return structuredClone(created);
  }
  async updateCalendarAccount(id: string, patch: CalendarAccountPatch) {
    const a = this.accounts.find((x) => x.id === id);
    if (!a) throw new Error('Account not found');
    if (patch.is_primary && this.accounts.some((x) => x.id !== id && x.is_primary)) {
      throw new Error('unique violation: one primary account');
    }
    Object.assign(a, patch);
    return structuredClone(a);
  }
  async deleteCalendarAccount(id: string) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.events = this.events.filter((e) => e.account_id !== id);
  }

  async listCheckinsSince(iso: string) {
    return structuredClone(this.checkins.filter((c) => c.slot_at >= iso));
  }

  async listCheckins(blockIds: string[]) {
    return structuredClone(this.checkins.filter((c) => blockIds.includes(c.block_id)));
  }
  async upsertCheckin(row: NewCheckin) {
    const existing = this.checkins.find((c) => c.block_id === row.block_id && c.slot_at === row.slot_at);
    if (existing) {
      Object.assign(existing, row, { id: existing.id });
      return structuredClone(existing);
    }
    const created: CheckinRow = { ...row, id: row.id ?? uuid(), user_id: USER };
    this.checkins.push(created);
    return structuredClone(created);
  }

  async listMemory() {
    return structuredClone(this.memory);
  }
  async insertMemory(row: NewMemory) {
    const created = { ...row, id: uuid(), user_id: USER, created_at: this.now(), updated_at: this.now() };
    this.memory.push(created);
    return structuredClone(created);
  }
  async deleteMemory(id: string) {
    const before = this.memory.length;
    this.memory = this.memory.filter((m) => m.id !== id);
    return this.memory.length < before;
  }

  async listStats() {
    return structuredClone(this.stats);
  }

  async replaceStats(rows: NewStat[]) {
    this.stats = rows.map((r) => ({ ...r, user_id: USER, updated_at: this.now() }));
  }

  async insertMessage(row: NewMessage) {
    const created: MessageRow = { ...row, id: uuid(), user_id: USER, created_at: this.now() };
    this.messages.push(created);
    return structuredClone(created);
  }
  async listRecentMessages(limit: number) {
    return structuredClone(this.messages.slice(-limit));
  }
  async deleteMessagesBefore(iso: string) {
    this.messages = this.messages.filter((m) => m.created_at >= iso);
  }

  async insertUsage(row: NewUsage) {
    this.usage.push({ ...row, created_at: this.now() });
  }
  async usageTotals(sinceIso: string | null) {
    const out = new Map<string, UsageTotalRow>();
    for (const u of this.usage) {
      if (sinceIso && Date.parse(u.created_at) < Date.parse(sinceIso)) continue;
      const key = `${u.provider}\u0000${u.model}`;
      const row = out.get(key) ?? { provider: u.provider, model: u.model, prompt_tokens: 0, completion_tokens: 0, calls: 0 };
      row.prompt_tokens += u.prompt_tokens;
      row.completion_tokens += u.completion_tokens;
      row.calls += 1;
      out.set(key, row);
    }
    return [...out.values()];
  }

  async listInsights(limit: number) {
    return structuredClone([...this.insights].sort((a, b) => b.period_start.localeCompare(a.period_start)).slice(0, limit));
  }
  async upsertInsight(row: NewInsight) {
    const existing = this.insights.find((i) => i.period_start === row.period_start);
    if (existing) {
      Object.assign(existing, row, { created_at: this.now() });
      return structuredClone(existing);
    }
    const created: InsightRow = { ...row, id: uuid(), user_id: USER, created_at: this.now() };
    this.insights.push(created);
    return structuredClone(created);
  }
  async updateInsight(id: string, patch: Pick<InsightRow, 'content'>) {
    const row = this.insights.find((i) => i.id === id);
    if (!row) throw new Error('Could not save insight: not found');
    row.content = patch.content;
    return structuredClone(row);
  }

  deleted = false;
  async deleteMyAccount() {
    this.deleted = true;
    this.tasks = [];
    this.blocks = [];
    this.protectedBlocks = [];
    this.rules = [];
    this.events = [];
    this.accounts = [];
    this.checkins = [];
    this.memory = [];
    this.stats = [];
    this.messages = [];
    this.usage = [];
    this.insights = [];
  }
}

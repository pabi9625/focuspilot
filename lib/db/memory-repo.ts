import type {
  BlockPatch,
  NewBlock,
  NewCheckin,
  NewMemory,
  NewMessage,
  NewProtected,
  NewRule,
  NewTask,
  NewUsage,
  ProfilePatch,
  Range,
  Repo,
  TaskPatch,
} from './repo';
import type {
  AvailabilityRuleRow,
  CheckinRow,
  ExternalEventRow,
  MessageRow,
  ProfileRow,
  ProtectedBlockRow,
  ScheduleBlockRow,
  StatsHourlyRow,
  TaskRow,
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
  checkins: CheckinRow[] = [];
  memory: UserMemoryRow[] = [];
  stats: StatsHourlyRow[] = [];
  messages: MessageRow[] = [];
  usage: NewUsage[] = [];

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
    this.usage.push(row);
  }
}

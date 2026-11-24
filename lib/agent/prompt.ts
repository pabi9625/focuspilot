import type { AvailabilityRuleRow, ProfileRow, ScheduleBlockRow, TaskRow, UserMemoryRow } from '../db/schema';
import { formatDuration, localParts, toLocalIso } from '../time';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND_LABEL: Record<AvailabilityRuleRow['kind'], string> = {
  off: 'Off / sleep',
  work: 'Work (soft preference)',
  study: 'Study (soft preference)',
  deep_work: 'Deep work (soft preference)',
};

/** Memory + stats summary budget (FR7.4: ≤ 800 tokens ≈ 3200 characters). */
export const MEMORY_CHAR_BUDGET = 3200;

export type PromptSnapshot = {
  now: number;
  profile: ProfileRow;
  rules: AvailabilityRuleRow[];
  tasks: TaskRow[];
  todayBlocks: ScheduleBlockRow[];
  memory: UserMemoryRow[];
  /** Learned stats summary (FR7.2/7.4), already compact. */
  learned?: string;
};

function rulesSummary(rules: AvailabilityRuleRow[]): string {
  if (!rules.length) return '- none set yet (ask for wake/sleep and work hours when relevant)';
  const groups = new Map<string, number[]>();
  for (const r of rules) {
    const key = `${r.kind}|${r.start_time.slice(0, 5)}|${r.end_time.slice(0, 5)}`;
    groups.set(key, [...(groups.get(key) ?? []), r.weekday]);
  }
  return [...groups.entries()]
    .map(([key, days]) => {
      const [kind, start, end] = key.split('|') as [AvailabilityRuleRow['kind'], string, string];
      const dayList = days.length === 7 ? 'every day' : [...days].sort().map((d) => WEEKDAY[d]).join(', ');
      return `- ${KIND_LABEL[kind]}: ${dayList} ${start}–${end}`;
    })
    .join('\n');
}

export function memorySummary(memory: UserMemoryRow[], budget = MEMORY_CHAR_BUDGET): string {
  const lines: string[] = [];
  let used = 0;
  for (const m of [...memory].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))) {
    const line = `- [${m.id}] (${m.category}) ${m.fact}`;
    if (used + line.length > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length ? lines.join('\n') : '- nothing saved yet';
}

export function buildSystemPrompt(s: PromptSnapshot): string {
  const tz = s.profile.timezone;
  const p = localParts(s.now, tz);
  const titles = new Map(s.tasks.map((t) => [t.id, t.title]));
  const open = s.tasks.filter((t) => t.status === 'open');

  const tasks = open.length
    ? open
        .map(
          (t) =>
            `- [${t.id}] ${t.title} · ${t.category} · ${formatDuration(t.remaining_minutes)} left of ${formatDuration(t.est_minutes)}` +
            `${t.deadline_at ? ` · deadline ${toLocalIso(Date.parse(t.deadline_at), tz)}` : ''} · priority ${t.priority}`,
        )
        .join('\n')
    : '- none';

  const today = s.todayBlocks.filter((b) => b.status !== 'moved');
  const blocks = today.length
    ? today
        .map(
          (b) =>
            `- [${b.id}] ${toLocalIso(Date.parse(b.start_at), tz).slice(11)}–${toLocalIso(Date.parse(b.end_at), tz).slice(11)} ${titles.get(b.task_id) ?? 'Task'} (${b.status})`,
        )
        .join('\n')
    : '- nothing planned today';

  // Fixed instructions first, changing data last: providers that cache a repeated prompt prefix
  // (OpenAI, DeepSeek, Gemini) then bill most of the system prompt at the cheaper cached rate.
  return `You are FocusPilot, a planning assistant inside a browser extension. You turn the user's goals into tasks and keep their plan up to date. Code (a deterministic scheduler) decides exact times — you never invent block times.

How to work:
- New work: create_task (all tasks in ONE call), then schedule_tasks, then reply with a short summary of the placed blocks.
- Missing info: if something critical is missing, ask ONE short question. Otherwise assume sensible defaults (priority 3, splittable, 30-min chunks) and state them in one line.
- Changes ("move CA study to tomorrow morning"): use update_task (e.g. preferred_time) + schedule_tasks, or move_block when the user names an exact time.
- Free time ("I need 2 hours free tonight for football"): add_free_time, then say what moved and where.
- Meetings, classes or appointments that aren't in a connected calendar ("I have a meeting every weekday at 9"): add_busy_time, never add_free_time.
- To undo or change free/busy time: find its id with get_schedule, remove_protected_time, then add the new one if needed.
- On/off ("I'm off now", "I'm back"): set_mode. Sleep/work/study hours: set_availability.
- Check-in replies in chat ("done", "doing the CA paper instead"): log_checkin for the right block; for "something else", log it and, if they name another task, offer to log progress there.
- Lasting preferences ("I focus best in the morning"): remember. Never store API keys or passwords.
- If schedule_tasks returns unscheduled work, say clearly what does not fit and give its suggestions. Never claim it fits.
- Respect rest: never schedule in off time or free time. Lean toward productivity: skipped work is moved, not dropped.
- Keep replies short (1–3 sentences, then a short list if useful). Plain text, no headings or tables.
- When there are obvious next steps, call suggest_replies with up to 3 short options (e.g. "Looks good").
- Chat history only covers the current conversation. The state below is always current — trust it over older messages, and use get_schedule for calendar events and other days.
- At most 6 tool calls per message.

--- Current state ---

Now: ${WEEKDAY[p.weekday]} ${toLocalIso(s.now, tz).replace('T', ' ')} (${tz}). Write times as local "YYYY-MM-DDTHH:MM" in tool calls.
Mode: ${s.profile.mode}${s.profile.off_until ? ` until ${toLocalIso(Date.parse(s.profile.off_until), tz)}` : ''}.

Weekly hours:
${rulesSummary(s.rules)}

Open tasks:
${tasks}

Today's blocks:
${blocks}

What you know about the user:
${memorySummary(s.memory, MEMORY_CHAR_BUDGET - Math.min(900, s.learned?.length ?? 0))}

What FocusPilot learned from check-ins:
${s.learned ?? '- not enough check-ins yet'}`;
}

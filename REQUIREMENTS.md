# FocusPilot — AI Productivity Agent (Chrome Extension) — Requirements Spec v2

> Working name: **FocusPilot** (rename freely).
> Audience: Claude Code. Build phase by phase (Section 11). Do not start a phase until the previous phase's acceptance criteria pass.
> v2 changes: browser extension instead of an AWS server; Supabase (free plan) for data; bring-your-own-key (BYOK) for many AI providers.

---

## 1. Problem & Goal

Setting up a calendar by hand is tedious, so it usually doesn't get done. FocusPilot is a browser extension with an AI agent that:

1. Reads my existing calendars (multiple Google and Outlook accounts).
2. Takes my goals and to-dos through **chat** (things *not* in the calendar) and **schedules the work itself** around existing events, my preferences, and my ability.
3. **Checks in every 30 minutes** during work time: "Are you doing X?" I reply *done / not done / doing something else*.
4. Lets me ask for free time ("I need 2 hours for football this evening"). It stores that, reschedules work around it, and keeps checking.
5. Asks about **on/off time** ("Are you going offline for the night?") and never pings or schedules work during off time.
6. **Learns** from my replies (when I actually finish things, how long tasks really take). It respects rest but **leans toward keeping me productive**: skipped work is rescheduled, not dropped.
7. Shows a **dashboard** of how productive I am and how to improve.

---

## 2. Tech Stack (fixed decisions)

| Layer | Choice |
|---|---|
| Extension | **Chrome Manifest V3** (works in Chrome, Edge and Brave), **TypeScript**, built with **WXT** (Vite-based extension framework) |
| UI | **React + Tailwind**, charts with **Recharts** |
| AI | **BYOK, multi-provider**, through the **Vercel AI SDK** (`ai` + provider packages). Keys are stored only on the user's device. See Section 4. |
| Data | **Supabase (free plan)**: Postgres + Auth + Row Level Security. No Edge Functions needed for v1. |
| Local cache | IndexedDB (via `idb`) for an offline outbox and a cache of today's schedule |
| Calendars | Google Calendar API (Phase 2), Microsoft Graph / Outlook (Phase 3) |
| Validation | **Zod** for all tool arguments, LLM outputs and DB rows |
| Tests | **Vitest** (scheduler and agent tools), Playwright for a smoke test of the extension pages (optional) |
| Hosting | **None.** Load unpacked during development. Chrome Web Store publishing is optional and later. |

---

## 3. Extension Surfaces

| Surface | Purpose |
|---|---|
| **Side panel** | Main chat with the agent, today's timeline, quick check-in buttons |
| **Popup** (toolbar icon) | Current block, next block, On/Off toggle, "Open chat" |
| **Dashboard page** (full tab) | KPIs, charts, AI insights, task list, memory list |
| **Calendar page** (full tab) | Week/day view of how work is allocated around existing events (FR8.6) |
| **Settings page** | AI providers & keys, calendars, on/off hours, check-in interval, privacy |
| **Onboarding page** | First-run wizard: sign in → add AI key → wake/sleep/work hours → (optional) connect calendars |
| **Background service worker** | Alarms (check-ins, calendar sync, nightly stats), notifications, AI calls for check-in parsing |

---

## 4. AI Providers (BYOK, multi-provider)

### 4.1 Supported providers (v1)
| Provider | Adapter | Notes |
|---|---|---|
| **OpenRouter** | OpenAI-compatible | One key gives access to Claude, GPT, DeepSeek, Gemini, Llama, etc. Recommended default in onboarding. |
| **OpenAI (ChatGPT models)** | `@ai-sdk/openai` | |
| **Anthropic (Claude models)** | `@ai-sdk/anthropic` | Direct browser calls need the `anthropic-dangerous-direct-browser-access: true` header. Verify in Anthropic's docs and in the AI SDK provider options. |
| **DeepSeek** | OpenAI-compatible, base URL `https://api.deepseek.com` | |
| **Google Gemini** | `@ai-sdk/google` | |
| **Azure OpenAI** | `@ai-sdk/azure` | Needs resource name + deployment name |
| **Custom OpenAI-compatible** | `@ai-sdk/openai-compatible` | User enters base URL (e.g. Groq, Together, local Ollama at `http://localhost:11434/v1`) |

### 4.2 Requirements
- FR-AI1 The user can add **multiple providers**, each with: provider type, API key, optional base URL, and display name.
- FR-AI2 **Model selection**: fetch the provider's model list from its list-models endpoint where available. Otherwise the user types the model ID. **Never hard-code model names**; ship no default model IDs in code.
- FR-AI3 Two model roles, chosen in settings:
  - **Agent model**: chat + tool calling (must support tool/function calling)
  - **Insights model**: weekly report (can be a cheaper or reasoning model)
- FR-AI4 **Test on save**: send a tiny request (including one tool call) and show ✅ works / ⚠️ no tool-calling support / ❌ invalid key.
- FR-AI5 **Key storage**: `chrome.storage.local` only. Never `chrome.storage.sync`, never Supabase, never logs, never error reports. Show keys masked (`sk-••••1234`) with Change/Remove buttons.
- FR-AI6 **Host permissions**: list the known provider domains in `host_permissions`. For custom base URLs use `optional_host_permissions` and request permission at runtime when the user saves that provider.
- FR-AI7 All AI calls go through one module (`lib/llm/`), which returns a unified result (text + tool calls + token usage) whatever the provider.
- FR-AI8 Track token usage per call in Supabase (`llm_usage`: provider, model, tokens). No prompt contents, no keys.
- FR-AI9 Onboarding includes short "How to get an API key" guides for OpenRouter, OpenAI, Anthropic and DeepSeek (links to their key pages).

---

## 5. Core Design Principle

**The LLM understands. Code schedules.**
- The LLM converts natural language into structured actions through tool calls.
- A **deterministic scheduler** (pure TypeScript, no AI) places blocks into free slots. The LLM never invents times. It calls `schedule_tasks()`, which returns concrete blocks.
- This keeps scheduling testable, provider-independent, and cheap.

---

## 6. Functional Requirements

### FR1. Calendar connection (lower priority than FR2–FR6)
- FR1.1 Connect **multiple Google accounts** using `chrome.identity.launchWebAuthFlow` (Google OAuth client type: Chrome extension / web, redirect `https://<extension-id>.chromiumapp.org/`). Scope: calendar read, plus write for the FocusPilot calendar.
- FR1.2 Calendar tokens are stored in `chrome.storage.local` only. On expiry, retry silently (`interactive: false`). If that fails, show a "Reconnect <account>" notification.
- FR1.3 Sync events every 15 min (alarm) and on demand. Store a minimal copy in Supabase `external_events` (title optional per the privacy setting, FR9.2).
- FR1.4 Create one dedicated **"FocusPilot"** calendar in a primary Google account the user chooses. All AI blocks are written **only** there. Never modify other calendars.
- FR1.5 Existing events count as **busy** time for the scheduler.
- FR1.6 Phase 3: **Outlook / Microsoft 365** through Microsoft Graph. Entra app registration (SPA platform, PKCE, redirect `https://<extension-id>.chromiumapp.org/`), scopes `Calendars.Read offline_access User.Read`. Read-only in v1. Expect ~24h refresh-token lifetime for SPA apps, so handle silent re-auth and the "Reconnect" notification.

### FR2. Chat-based planning (side panel)
- FR2.1 I can type: "This week I need to finish the AWS course (5h), study for the CA exam (8h), and fix the PaperPal login bug (2h, before Thursday)."
- FR2.2 The agent extracts **tasks**: title, category, estimated minutes, deadline (optional), priority, preferred time-of-day (optional), splittable, min chunk length.
- FR2.3 If something critical is missing, the agent asks **one** short question. Otherwise it assumes defaults and states them.
- FR2.4 I can describe my work time: "Weekdays I'm at my internship 9–5, I study after 7pm."
- FR2.5 After planning, the agent replies with a short summary of the scheduled blocks. Follow-ups like "move CA study to tomorrow morning" adjust the plan.
- FR2.6 Responses stream into the side panel.

### FR3. Auto-scheduling (deterministic)
- FR3.1 Inputs: busy events, availability rules, protected free time, tasks, learned stats (FR7).
- FR3.2 Rules:
  - Never schedule in off time or protected free time.
  - Earliest deadline first, then priority.
  - Split splittable tasks into chunks between the minimum (default 30) and 120 minutes.
  - Buffer between blocks (default 10 min).
  - Prefer hours with the highest learned completion rate for that category.
  - Daily deep-work cap (default 6h).
- FR3.3 Re-plan triggers: new task, skipped/missed block, free-time request, calendar change, start of day.
- FR3.4 If work doesn't fit before a deadline, say so clearly and suggest what to drop or move. Never silently overbook.

### FR4. Check-ins (every 30 minutes)
- FR4.1 Background `chrome.alarms` tick every minute decides whether a check-in is due. Default interval **30 min** during an active block (configurable).
- FR4.2 `chrome.notifications` message: "🕐 You planned *AWS course – Module 3* (4:00–5:00). Are you on it?" with two buttons: **✅ On it / Done** and **❌ Not doing it**. Clicking the notification body opens the side panel with all options: **Done, Partly, Not doing it, Doing something else**, plus free text.
- FR4.3 Free-text replies ("doing the CA paper instead") are parsed by the agent model into a structured check-in.
- FR4.4 At block end, ask for the final status if it's still unknown.
- FR4.5 No reply within 15 min → `no_response`, with at most **one** follow-up. Never spam.
- FR4.6 **No check-ins during off time or protected free time.**
- FR4.7 When a block isn't done → mark it, re-plan the remaining work, and tell me where it moved.
- FR4.8 Browser closed → no check-ins (accepted limitation). When Chrome reopens, show **one** catch-up prompt: "You missed 3 check-ins. What did you get done?" Don't send a burst of notifications.
- FR4.9 Notification buttons can behave differently per OS. Always make the side panel the reliable fallback.

### FR5. Free time / extracurricular requests
- FR5.1 "I need 2 hours free this evening for football" → create a `protected_block` (type `free_time`, with a label), move any work blocks out of that window, and confirm.
- FR5.2 Recurring free time ("Every Saturday 4–6pm is gym").
- FR5.3 Respected by the scheduler and check-ins. Shown on the dashboard as **rest honored**, not as lost productivity.

### FR6. On / off time
- FR6.1 Onboarding asks: wake time, sleep time, work/internship hours, preferred deep-work time.
- FR6.2 Stored as weekly `availability_rules`. Can be changed by chat ("I sleep at 1am on weekends").
- FR6.3 Near end of day, or after 60+ min without activity in the evening, ask: "Are you going offline for the night?" On yes → `off` mode until the next wake time, plus a short day summary and tomorrow's first block.
- FR6.4 "I'm off now" / "I'm back on" via chat or the popup toggle at any time.

### FR7. Memory & learning
- FR7.1 **Explicit memory** (`user_memory`): preferences I state ("I focus best in the morning", "No study on Sunday mornings"). Created and updated by the agent through tools. Viewable and deletable on the dashboard.
- FR7.2 **Learned stats** (recomputed nightly by an alarm, or on next browser start if missed):
  - Completion rate per **category × hour × weekday**
  - Estimate accuracy per category (actual ÷ planned) → pads future estimates
  - Common skip reasons
- FR7.3 The scheduler uses the stats as soft weights. Bias toward productivity: skipped tasks are rescheduled with the same or higher priority, never auto-dropped. Repeated failure in a slot moves the task to a better slot instead of reducing the work.
- FR7.4 Every agent turn gets a compact summary of relevant memory and stats in the system prompt (≤ 800 tokens).

### FR8. Dashboard (full-tab extension page)
- FR8.1 **Today**: planned vs actual timeline, current block, next block.
- FR8.2 **KPIs**: completion rate (day/week), focus hours done vs planned, productive-day streak, rest hours honored.
- FR8.3 **Charts**: completion by category, best-hours heatmap (hour × weekday), 30-day planned vs done trend.
- FR8.4 **Weekly AI insights**: 3–5 bullets on what went well, where time leaked, and concrete suggestions. Generated with the insights model and stored in `insights`.
- FR8.5 Pages for tasks, memory, settings.
- FR8.6 **Calendar view** (week + day): shows external events (grey), AI-planned blocks (light blue), block status (done ✓ / partly ◐ / skipped ✕ dashed orange, re-planned), protected free time (teal), off time (striped grey), and a "now" line on today.
  - Clicking a block opens a **"Why this slot?"** panel with 2–4 plain-language reasons from the scheduler (e.g. moved after a free-time request, best completion hour, deadline, buffer before work), plus **Keep** / **Move…** buttons.
  - A side panel shows **this week's work**: hours planned vs. hours needed per task, with deadline notes, and the **rules used**.
  - The scheduler must return a short `reasons: string[]` for every block it places so this panel needs no extra AI call.
  - "Re-plan week" button runs `schedule_tasks` for the visible week.

### FR9. Privacy
- FR9.1 AI keys and calendar tokens never leave the device, except in requests to their own provider.
- FR9.2 Setting: **"Send event titles to AI"** (default ON). When OFF, send "Busy" instead of event titles, and store no titles in Supabase.
- FR9.3 Settings page shows clearly what is stored where (device vs Supabase vs AI provider).
- FR9.4 "Delete all my data" button: wipes the user's Supabase rows and local storage.

---

## 7. Agent Tools (function calling)

All scoped to the signed-in user. Arguments validated with Zod. Errors returned to the model as short messages, not stack traces. Max 6 tool calls per user message.

| Tool | Purpose |
|---|---|
| `get_schedule(from, to)` | Events + AI blocks + protected blocks |
| `create_task` / `update_task` / `complete_task` | Task CRUD |
| `schedule_tasks(task_ids?, horizon_days=7)` | Runs the deterministic scheduler, returns blocks |
| `move_block(block_id, new_start)` / `delete_block(block_id)` | Manual changes |
| `add_free_time(start, end, label, rrule?)` | FR5 |
| `set_availability(rules)` / `set_mode('on'\|'off')` | FR6 |
| `log_checkin(block_id, status, note?, actual_minutes?)` | FR4 |
| `remember(fact, category)` / `forget(memory_id)` | FR7.1 |
| `get_stats(period)` | "How did I do this week?" |

---

## 8. Data Model (Supabase Postgres)

Every table has `user_id uuid not null references auth.users(id)` and **RLS enabled** with policy `user_id = auth.uid()` for select/insert/update/delete. Times are stored as `timestamptz` (UTC). The user's timezone (default `Asia/Colombo`) is in `profiles`.

```
profiles(user_id PK, display_name, timezone, mode text check in ('on','off'), settings jsonb, created_at)
calendar_accounts(id, user_id, provider text check in ('google','microsoft'), email, is_primary, focuspilot_calendar_id, last_synced_at)   -- NO tokens here
external_events(id, user_id, account_id, provider_event_id, title NULL, start_at, end_at, is_all_day, is_busy, updated_at)
tasks(id, user_id, title, category, est_minutes, remaining_minutes, deadline_at, priority smallint, preferred_time text, splittable bool, min_chunk_minutes, status text check in ('open','done','dropped'), created_at)
schedule_blocks(id, user_id, task_id, start_at, end_at, status text check in ('planned','active','done','partial','skipped','no_response','moved'), google_event_id, created_by text check in ('ai','user'))
protected_blocks(id, user_id, type text check in ('free_time','off','other'), label, start_at, end_at, rrule NULL)
availability_rules(id, user_id, weekday smallint, start_time time, end_time time, kind text check in ('work','study','deep_work','off'))
checkins(id, user_id, block_id, slot_at, asked_at, answered_at, status, note, actual_minutes, unique(block_id, slot_at))
user_memory(id, user_id, category, fact, created_at, updated_at)
stats_hourly(user_id, category, weekday, hour, planned_count, done_count, completion_rate, updated_at, primary key(user_id, category, weekday, hour))
messages(id, user_id, role, content, tool_calls jsonb, created_at)   -- keep last 90 days
insights(id, user_id, period_start, period_end, content, created_at)
llm_usage(id, user_id, provider, model, prompt_tokens, completion_tokens, created_at)
```

- Migrations live in `supabase/migrations/` (Supabase CLI).
- **Auth**: Supabase Auth with Google sign-in through `chrome.identity.launchWebAuthFlow` (or email magic link as a fallback). The extension only contains the Supabase **URL + anon key**.
- **Offline**: writes go to an IndexedDB outbox first, then sync to Supabase. Today's schedule is cached locally so check-ins work offline.
- **Free-plan notes**: 500 MB database limit; the project pauses after 7 days with no requests (daily use keeps it awake). Keep `messages` trimmed to 90 days.

---

## 9. Non-Functional Requirements

- **Cost**: $0 hosting. AI cost is paid by each user's own key.
- **Single user first**, but RLS makes it multi-user safe from day one.
- **Security**: no secrets in the repo; `.env` holds only the Supabase URL + anon key. Strict Content Security Policy in the manifest. No remote code. Minimal permissions: `storage`, `alarms`, `notifications`, `sidePanel`, `identity`, plus host permissions for the providers.
- **Reliability**: alarm handlers are idempotent (unique `checkins(block_id, slot_at)`). The MV3 service worker can be killed at any time, so keep no in-memory state that matters.
- **Testing**: Vitest unit tests for the scheduler (deadlines, splitting, buffers, off time, free time, overbooking, timezone/DST edges) and for each agent tool using a fake LLM. The LLM module is tested with mocked provider responses.
- **Chrome Web Store readiness (later)**: privacy policy page, single-purpose description, justification for each permission.

---

## 10. Repo Layout (WXT)

```
focuspilot/
├─ entrypoints/
│  ├─ background.ts          # alarms, notifications, sync, nightly stats
│  ├─ sidepanel/             # chat + today timeline (React)
│  ├─ popup/                 # quick status + on/off
│  ├─ dashboard/             # full-tab dashboard
│  ├─ options/               # settings (providers, calendars, hours, privacy)
│  └─ onboarding/            # first-run wizard
├─ lib/
│  ├─ llm/                   # provider registry, AI SDK adapters, key storage, test-on-save
│  ├─ agent/                 # system prompt, tool definitions (Zod), agent loop
│  ├─ scheduler/             # pure scheduling engine + tests
│  ├─ calendars/             # google.ts, microsoft.ts
│  ├─ learning/              # stats computation, memory summarizer
│  ├─ db/                    # supabase client, typed queries, outbox (IndexedDB)
│  └─ time/                  # timezone helpers
├─ supabase/migrations/
├─ tests/
├─ wxt.config.ts
└─ .env.example              # VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, GOOGLE_CLIENT_ID, MS_CLIENT_ID
```

---

## 11. Build Phases & Acceptance Criteria

### Phase 0: Skeleton
- WXT + React + Tailwind project; side panel, popup, dashboard, options and onboarding pages render.
- Supabase project + all migrations + RLS policies; sign-in works.
- ✅ Extension loads unpacked in Chrome. I can sign in, and an RLS test shows user A can't read user B's rows.

### Phase 1: BYOK AI + chat + scheduler + check-ins (core MVP)
- Provider settings (all of Section 4.1), model list fetch, test-on-save, masked keys.
- Agent loop + tools (except calendar) with streaming chat in the side panel.
- Deterministic scheduler with full Vitest coverage.
- Alarms + notifications check-ins, no-response handling, catch-up prompt, re-plan on skip.
- On/off mode and onboarding hours (FR6); free-time requests (FR5).
- ✅ With an OpenRouter key **and** separately with an Anthropic or OpenAI key, I can plan my week in chat, get check-ins, reply, request 2h free time and see the plan adjust. No check-ins during off time.

### Phase 2: Google Calendar + memory/learning + dashboard
- Multi-account Google connect, sync, FocusPilot calendar, AI blocks written there.
- Memory tools + memory page; nightly stats; scheduler uses learned weights.
- Dashboard FR8.1–FR8.3, FR8.5; **Calendar view FR8.6**; privacy settings FR9.
- ✅ Events from 2+ Google accounts block time correctly, AI blocks appear in Google Calendar, and the dashboard shows real numbers from check-ins.

### Phase 3: Outlook + insights + polish
- Microsoft Graph read-only sync with reconnect handling.
- Weekly AI insights (FR8.4).
- "Delete all my data", permission review, Web Store checklist.
- ✅ An Outlook calendar blocks time correctly, and a weekly insight appears every Sunday evening.

---

## 12. UI Reference

The approved UI designs are in `docs/ui/`. Read `docs/ui/README.md` before building any screen.
- `docs/ui/screens/*.png`: exported screenshots (if present). Match these visually.
- `docs/ui/source/*.dc.html`: the design source for each screen (HTML + inline styles; sample data is in the `renderVals()` script). Use it for exact colors, spacing, sizes and copy. **Do not copy the file format.** Rebuild each screen as React + Tailwind components.
- Design tokens (colors, fonts, radii) are listed in `docs/ui/README.md`. Put them in `tailwind.config` once and reuse them.

## 13. Out of Scope (for now)
- Check-ins while the browser is closed (possible later: Supabase scheduled job + Telegram bot)
- Mobile app
- Team/shared scheduling, booking links
- Automatic activity tracking (screen time, tab tracking). Status comes from my replies only.
- A hosted "use our AI key" paid plan

## 14. Open Decisions (ask me before assuming otherwise)
- Publish on the Chrome Web Store, or keep it personal (unpacked)?
- Should Outlook also get a write-back FocusPilot calendar?
- Final product name

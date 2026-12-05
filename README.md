# FocusPilot

**An AI planning agent that lives in your browser.** Tell it what you need to get done this week, in plain language. It reads your Google and Outlook calendars, schedules the work around your real life, checks in every 30 minutes, and learns how you actually work.

> "This week I need to finish the AWS course (5h), study for the CA exam (8h), and fix the login bug (2h, before Thursday)."
>
> FocusPilot breaks that into tasks, finds free slots around your classes, meetings, sleep and football practice, and writes the blocks to a dedicated calendar.

<!-- Screenshots: add images to docs/ui/screens/ and uncomment
![Side panel chat](docs/ui/screens/sidepanel.png)
![Dashboard](docs/ui/screens/dashboard.png)
![Calendar view](docs/ui/screens/calendar.png)
-->

---

## Features

- **Chat-based planning.** Describe goals and deadlines in the side panel. The agent pulls out tasks (estimate, deadline, priority, whether a task can be split) and asks at most one clarifying question.
- **Deterministic auto-scheduling.** Work is placed around existing events, sleep, off time and protected free time. It applies earliest-deadline-first ordering, chunking, buffers and a daily deep-work cap. If something can't fit before its deadline, FocusPilot says so instead of quietly overbooking.
- **Check-ins.** A notification every 30 minutes during work blocks asks "Are you on it?". Missed or skipped work is re-planned, not dropped, and you're told where it moved. There are no check-ins during off time, and you never get a burst of them when the browser reopens.
- **Free time and on/off modes.** Say "I need 2 hours for football this evening" and the time is protected; work moves out of the way. "I'm off now" stops all pings until you're next awake.
- **Memory and learning.** FocusPilot remembers stated preferences ("I focus best in the morning"). Each night it works out your completion rate by category, hour and weekday, and how accurate your estimates are. The scheduler uses these to choose better slots.
- **Dashboard and calendar view.** See KPIs, completion by category, a best-hours heatmap, a 30-day planned-vs-done trend and weekly AI insights. A week/day calendar shows a **"Why this slot?"** explanation for every block.
- **Multiple calendars.** Connect several Google and Outlook / Microsoft 365 accounts. FocusPilot writes **only** to its own "FocusPilot" calendar and never touches your other calendars.
- **Bring your own AI key.** It works with OpenRouter, OpenAI, Anthropic, DeepSeek, Google Gemini, Azure OpenAI or any OpenAI-compatible endpoint (Groq, Together, local Ollama). You choose the model; none is hard-coded.

## How it works

### The LLM understands. Code schedules.

The language model never picks times. It turns natural language into structured **tool calls** (`create_task`, `add_free_time`, `log_checkin`, ...) whose arguments are validated with Zod. Placing blocks is the job of a **pure TypeScript scheduler** with no AI inside. That keeps scheduling:

- **Testable:** pure functions with full unit-test coverage
- **Provider-independent:** it behaves the same whichever model you plug in
- **Cheap and explainable:** every block comes with plain-language `reasons[]`, so "Why this slot?" needs no extra AI call

```
 You ──chat──▶ Agent (your LLM) ──tool calls──▶ Zod validation ──▶ Deterministic scheduler
                    ▲                                                     │
                    │                                                     ▼
              memory + stats ◀── nightly learning ◀── check-ins ◀── blocks on the FocusPilot calendar
```

### Architecture

| Layer | Choice |
|---|---|
| Extension | Chrome Manifest V3 (Chrome, Edge, Brave), TypeScript, [WXT](https://wxt.dev) |
| UI | React + Tailwind, Recharts |
| AI | [Vercel AI SDK](https://ai-sdk.dev) with multiple provider adapters, behind one module (`lib/llm/`) |
| Data | Supabase (Postgres + Auth + Row Level Security on every table) |
| Local | `chrome.storage.local` for secrets, IndexedDB for an offline outbox and a cache of today's schedule |
| Calendars | Google Calendar API, Microsoft Graph |
| Validation | Zod for tool arguments, LLM output, DB rows and settings |
| Tests | Vitest (277 tests), including RLS tests against a local Supabase |

**Extension surfaces:** a side panel (chat, today's timeline, quick check-ins), a toolbar popup (current/next block, on/off toggle), full-tab dashboard and calendar pages, a settings page, a first-run onboarding wizard, and a background service worker (alarms, sync, notifications).

### Engineering notes

- **No backend server.** Everything runs in the extension, and Supabase handles storage and auth.
- **MV3-safe.** Service workers can be killed at any moment, so no important state is kept in memory and every alarm handler is idempotent.
- **Times are stored as UTC** and converted with the user's timezone.
- **Re-planning is locked** so overlapping triggers (a check-in, a calendar sync, a chat edit) can't create duplicate blocks.

## Privacy

- **AI keys and calendar tokens never leave your device** except in requests to their own provider. They live only in `chrome.storage.local`, never in Supabase, sync storage or logs.
- Turning off the **"Send event titles to AI"** setting sends "Busy" instead of event titles and stores no titles in the database.
- Settings show what is stored where (device, Supabase or AI provider).
- **Delete all my data** wipes your Supabase rows and local storage in one click.
- Token usage is tracked per call (provider, model, token counts) without storing any prompt contents.

## Getting started

**Requirements:** Node.js 20+, a free [Supabase](https://supabase.com) project, and an API key from any supported AI provider.

```bash
git clone https://github.com/pabi9625/focuspilot.git
cd focuspilot
npm install
cp .env.example .env        # add your Supabase URL + anon key
supabase db push            # apply migrations to your project
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose `.output/chrome-mv3`. The onboarding wizard guides you through signing in, adding an AI key and setting your hours.

Connecting Google or Outlook calendars needs an OAuth client of your own. [SETUP.md](SETUP.md) has step-by-step instructions. Every build from this repo gets the same extension ID (from `extension-key.json`), so the OAuth redirect URL in those steps works for you too.

### Where your data lives

| Data | Stored in |
|---|---|
| AI API keys, calendar tokens | `chrome.storage.local`, on your device only |
| Today's schedule cache, offline outbox | IndexedDB, on your device |
| Account, tasks, blocks, check-ins, memory, stats | Supabase (your own project, cloud or local) |

FocusPilot needs a Supabase backend for sign-in and data. If `.env` has no Supabase URL and key, the extension shows a "Supabase is not configured" message.

### Run fully locally (Docker)

You can skip the Supabase cloud and run the whole backend on your machine. This needs [Docker](https://www.docker.com/products/docker-desktop/).

```bash
npx supabase start          # starts Postgres, Auth and the API, and applies the migrations
npx supabase status         # shows the local API URL and anon key
```

Put the local **API URL** and **anon key** from `supabase status` into `.env`, then run `npm run build` and load the extension as above. Your data then stays on your machine; only requests to your AI provider and calendars leave it.

Locally, signing up with email and password works straight away, with no confirmation email. If you sign in with an emailed code instead, the email isn't really sent. It arrives in Supabase's local mail viewer (Mailpit), whose URL `npx supabase status` lists.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev build with auto-reload |
| `npm run build` | Production build to `.output/chrome-mv3` |
| `npm test` | Unit tests (DB tests are skipped if local Supabase isn't running) |
| `npm run test:rls` | All tests including Row Level Security (needs `npx supabase start`) |
| `npm run test:coverage` | Coverage report |
| `npm run typecheck` | Type-check app and tests |

## Project structure

```
entrypoints/      background worker, side panel, popup, dashboard, options, onboarding
lib/
  agent/          tool definitions + agent loop
  scheduler/      pure, fully tested scheduling functions
  llm/            the only place AI providers are called (BYOK, key masking/redaction)
  calendars/      Google + Microsoft auth, sync, FocusPilot calendar write-back
  checkins/       check-in timing and parsing
  learning/       nightly completion and estimate-accuracy stats
  insights/       weekly AI insights
  planning/       re-planning, availability and on/off mode, locking
  db/             Supabase repositories (Zod-validated rows)
  ui/             React components, pages and design tokens
supabase/
  migrations/     schema + RLS policies
```

## Status

A personal project, built in phases: a core MVP (BYOK chat, scheduler and check-ins), then Google Calendar with learning and the dashboard, then Outlook, insights and polish. It is not yet published on the Chrome Web Store.

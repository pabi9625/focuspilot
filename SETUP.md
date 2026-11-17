# FocusPilot — Setup & Build Guide (with Claude Code)

## 1. Install the tools (once)

1. **Node.js 20+**: https://nodejs.org (LTS). Check with `node -v`.
2. **Git**: https://git-scm.com. Check with `git --version`.
3. **Claude Code**: open a terminal and run:
   - macOS / Linux / WSL: `curl -fsSL https://claude.ai/install.sh | bash`
   - Windows PowerShell: `irm https://claude.ai/install.ps1 | iex`
   - Then open a **new** terminal and check: `claude --version`
4. **Supabase CLI** (for database migrations): `npm install -g supabase`, or see https://supabase.com/docs/guides/cli
5. **Chrome** (or Edge/Brave).

## 2. Create the accounts & keys

| What | Where | Needed from |
|---|---|---|
| Supabase project (free) | https://supabase.com → New project. Copy **Project URL** and **anon key** (Settings → API) | Phase 0 |
| AI key (any one) | OpenRouter (recommended), OpenAI, Anthropic or DeepSeek | Phase 1 (entered in the extension's Settings page, not in `.env`) |
| Google OAuth client | Google Cloud Console → APIs & Services → enable **Google Calendar API** → OAuth consent screen (Testing, add your Gmail accounts as test users) → Credentials → OAuth client ID | Phase 2 |
| Microsoft app registration | Entra admin center → App registrations → SPA platform | Phase 3 |

### Google Calendar (Phase 2) — step by step

1. **Google Cloud Console** → create a project (or pick one) → **APIs & Services → Library** → enable **Google Calendar API**.
2. **APIs & Services → OAuth consent screen**: User type **External**, publishing status **Testing**. Under **Test users**, add every Gmail account you want to connect.
3. **Data access / Scopes** → add:
   - `.../auth/calendar.readonly` (read your events so work is planned around them)
   - `.../auth/calendar.app.created` (create the separate "FocusPilot" calendar and write only there)
   - `openid` and `email`
4. **Credentials → Create credentials → OAuth client ID** → Application type **Web application**.
   **Authorized redirect URIs** → add exactly: `https://jnmpcjgandcdbjbeoflimgeiblcmpehb.chromiumapp.org/`
   (this is FocusPilot's fixed extension ID — see `extension-key.json`).
5. Copy the **Client ID** (ends with `.apps.googleusercontent.com`) into `.env`: `GOOGLE_CLIENT_ID=...`
   It's a public ID, not a secret. No client secret is needed or used.
6. Rebuild (`npm run build`), reload the extension, then **Settings → Calendars → + Connect Google account**.
   Repeat for each account. The first account holds the FocusPilot calendar (change with **Manage**).

Notes: in Testing mode Google may ask you to reconnect about once a week; FocusPilot shows a
"Reconnect <account>" notification when that happens. Access tokens stay on this device only.

## 3. Set up the project folder

```bash
# unzip focuspilot-starter.zip, then:
mv focuspilot-starter focuspilot
cd focuspilot
git init
```

The folder should look like this:

```
focuspilot/
├─ CLAUDE.md            ← Claude Code reads this automatically every session
├─ REQUIREMENTS.md      ← full spec
├─ SETUP.md             ← this file
└─ docs/ui/
   ├─ README.md         ← screen list + design tokens
   ├─ source/*.dc.html  ← design source for each screen
   └─ screens/          ← put exported PNGs here (optional, recommended)
```

**Optional but recommended:** export each screen from the design canvas as a PNG and save it in `docs/ui/screens/` using the same names (`sidepanel.png`, `popup.png`, `notification.png`, `dashboard.png`, `calendar.png`, `settings.png`). Claude Code can read images, so this helps it match the look.

## 4. Start Claude Code

```bash
cd focuspilot
claude
```

Sign in when asked. Claude Code loads `CLAUDE.md`, which tells it to read `REQUIREMENTS.md` and `docs/ui/`.

## 5. Build phase by phase (copy these prompts)

**Phase 0: Skeleton**
```
Read REQUIREMENTS.md, CLAUDE.md and docs/ui/README.md.
Plan Phase 0 first and show me the plan before writing code.
Scaffold the WXT + React + Tailwind extension inside this folder (keep the existing files),
add the design tokens from docs/ui/README.md to the Tailwind config,
create the Supabase migrations with RLS, and the empty side panel, popup, dashboard, calendar,
options and onboarding pages. Stop when Phase 0 acceptance criteria pass.
```
Then create `.env` from `.env.example` with your Supabase URL + anon key, run `supabase link` and `supabase db push`, and do `npm run dev`.

**Load the extension in Chrome:** `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → choose `.output/chrome-mv3-dev` (dev) or `.output/chrome-mv3` (build). With `npm run dev`, WXT usually opens a Chrome window with it loaded automatically.

**Phase 1: AI + chat + scheduler + check-ins**
```
Build Phase 1 from REQUIREMENTS.md. Match docs/ui/source/sidepanel.dc.html, popup.dc.html,
notification.dc.html and settings.dc.html (AI providers section).
Write the scheduler tests first. Show me the plan before coding.
```

**Phase 2: Google Calendar + memory + dashboard + calendar view**
```
Build Phase 2. Match docs/ui/source/dashboard.dc.html and calendar.dc.html.
The scheduler must return reasons[] for every block (FR8.6).
```

**Phase 3: Outlook + insights + polish**
```
Build Phase 3 from REQUIREMENTS.md.
```

## 6. Tips for working with Claude Code

- **One phase per session.** Run `/clear` between phases so it starts fresh from `CLAUDE.md`.
- **Plan first.** Ask for a plan before code ("show me the plan first"), or use plan mode (**Shift+Tab** cycles modes).
- **Commit after each working step:** ask it to commit after tests pass, or run `git add -A && git commit -m "..."` yourself.
- **Visual check:** take a screenshot of what it built, drag the image into the Claude Code terminal and say "compare with docs/ui/screens/sidepanel.png and fix the differences".
- **When it's wrong, be specific:** "The check-in buttons should be a 2×2 grid, 44px tall, like sidepanel.dc.html."
- **Keep secrets out of git:** `.env` must be in `.gitignore`. AI keys are entered in the extension's Settings page, never in code.

Docs: https://code.claude.com/docs/en/quickstart

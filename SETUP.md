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
| Google OAuth client | Google Cloud Console → enable **Google Calendar API** → Google Auth Platform (see Google steps below) | Phase 2 |
| Microsoft app registration | Entra admin center → App registrations → SPA platform (see Outlook steps below) | Phase 3 |

### Google Calendar (Phase 2) — step by step

Google now calls the consent screen **Google Auth Platform** (left menu: Overview, Branding, Audience, Clients, Data Access).

1. **Google Cloud Console** → create a project (or pick one). Search **Google Calendar API** in the top bar → **Enable**.
2. **Google Auth Platform → Get started** (first-time wizard):
   App name `FocusPilot` · User support email = your Gmail · Audience **External** · Contact email = your Gmail · agree → **Create**.
3. **Audience**: leave publishing status **Testing**. Under **Test users → + Add users**, add every Gmail you'll connect.
   (Only Google accounts. A company email that lives in Outlook is connected with the Outlook steps below.)
4. **Data Access → Add or remove scopes → Manually add scopes**, paste one per line, **Add to table → Update → Save**:
   ```
   https://www.googleapis.com/auth/calendar.readonly
   https://www.googleapis.com/auth/calendar.app.created
   openid
   https://www.googleapis.com/auth/userinfo.email
   ```
   - `calendar.readonly`: read your events so work is planned around them (cannot change anything).
   - `calendar.app.created`: create the separate "FocusPilot" calendar and change events **only in calendars FocusPilot created**.
5. **Clients → + Create client** → Application type **Web application** → name `FocusPilot extension`.
   Leave *Authorized JavaScript origins* empty. **Authorized redirect URIs → + Add URI**, exactly:
   `https://jnmpcjgandcdbjbeoflimgeiblcmpehb.chromiumapp.org/` (FocusPilot's fixed extension ID — see `extension-key.json`).
   Leave "Use this client for an AI-powered agent" unticked → **Create**.
6. Copy the **Client ID** (ends with `.apps.googleusercontent.com`) into `.env`: `GOOGLE_CLIENT_ID=...`
   It's a public ID, not a secret. Ignore the client secret — FocusPilot doesn't use it.
7. `npm run build`, reload the extension, then **Settings → Calendars → + Connect Google account**. Tick **both** calendar
   checkboxes on Google's consent screen ("Google hasn't verified this app" → **Continue** is normal in Testing mode).
   Repeat for each account. The first account holds the FocusPilot calendar (change with **Manage**).

Notes: changes in Google Cloud can take 5 minutes to a few hours. In Testing mode Google may ask you to reconnect about once
a week; FocusPilot shows a "Reconnect <account>" notification when that happens. Access tokens stay on this device only.

### Outlook / Microsoft 365 (Phase 3) — step by step

FocusPilot only **reads** Outlook calendars (scopes `Calendars.Read User.Read offline_access openid`). Its own blocks stay in
the Google "FocusPilot" calendar.

1. Go to **https://entra.microsoft.com** and sign in. (With only a personal Outlook.com account, Microsoft may ask you to
   create a free directory/Azure account first — the free tier is enough; nothing here needs a paid plan.)
2. **Applications → App registrations → + New registration**:
   - Name: `FocusPilot`
   - Supported account types: **Accounts in any organizational directory and personal Microsoft accounts**
     (lets you connect both a company Microsoft 365 account and Outlook.com).
   - Redirect URI: platform **Single-page application (SPA)**, URI exactly
     `https://jnmpcjgandcdbjbeoflimgeiblcmpehb.chromiumapp.org/` → **Register**.
     (It must be the **SPA** platform, not "Web" — otherwise sign-in fails with a cross-origin / `invalid_request` error.)
3. **API permissions → + Add a permission → Microsoft Graph → Delegated permissions**: add **Calendars.Read**
   (User.Read is already there; `openid`/`offline_access` are requested automatically). No admin consent needed for
   personal accounts.
4. Do **not** create a client secret. Leave the implicit-grant checkboxes off.
5. **Overview** → copy **Application (client) ID** into `.env`: `MS_CLIENT_ID=...` (public ID, not a secret).
6. `npm run build`, reload the extension, then **Settings → Calendars → Outlook → Connect**, sign in and accept.

Notes:
- **Company accounts:** many organizations only let an admin approve new apps. If Microsoft says *"Need admin approval"*,
  ask your IT admin to approve FocusPilot (Calendars.Read), or keep using the Google workaround (publish your Outlook
  calendar as ICS and subscribe to it in Google Calendar).
- Microsoft limits browser-app sign-ins to **24 hours**. FocusPilot renews silently in the background each day; if that
  fails (e.g. you signed out of Microsoft in the browser) you'll get one "Reconnect <account>" notification.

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
Then create `.env` from `.env.example` with your Supabase URL + anon key, run `supabase link` and `supabase db push --remote` (after each phase that adds a migration), and do `npm run dev`.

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

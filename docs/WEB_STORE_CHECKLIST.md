# Chrome Web Store checklist (for later)

FocusPilot is **personal / loaded unpacked** for now (§14 decision, Phase 3). This list is what publishing would need.
Nothing here is required to use the extension yourself.

## 1. Permission review (done in Phase 3)

Every permission is used; nothing broader than needed.

| Permission | Why FocusPilot needs it | Where |
|---|---|---|
| `storage` | AI keys, calendar tokens, settings and the sign-in session in `chrome.storage.local` (never `sync`) | `lib/llm/keystore.ts`, `lib/calendars/*`, `lib/db/storage.ts` |
| `alarms` | 1-minute check-in tick, 15-minute calendar sync, debounced write-back | `entrypoints/background.ts` |
| `notifications` | Check-ins, "going offline?", reconnect prompts, weekly insights | `lib/background/notify.ts` |
| `sidePanel` | The chat + today timeline | `entrypoints/sidepanel/` |
| `identity` | Google and Microsoft sign-in via `launchWebAuthFlow` | `lib/calendars/google.ts`, `lib/calendars/microsoft.ts` |
| Host: AI provider APIs | Calls to the user's own provider with the user's key (FR-AI6) | `lib/llm/hosts.ts` |
| Host: `www.googleapis.com` | Google Calendar API + account email | `lib/calendars/google-api.ts` |
| Host: `graph.microsoft.com` | Outlook calendars, read-only | `lib/calendars/microsoft-api.ts` |
| Optional host: `https://*/*`, localhost | Only for a custom OpenAI-compatible base URL, requested at runtime when saved | `lib/ui/settings/ProviderForm.tsx` |

Not requested: `tabs`, `scripting`, `activeTab`, `history`, `cookies`, `webRequest`, content scripts.
`login.microsoftonline.com` is intentionally not a host permission (SPA token redemption must be a CORS request).
Supabase is reached with CORS and the public anon key only.

Before submitting, reconsider the optional `https://*/*`: the store review flags broad patterns. Alternatives: drop custom
providers from the store build, or keep it optional (it already is) and justify it.

## 2. Store listing

- **Single purpose:** "Plans your tasks around your calendar and checks in while you work."
- **Description:** what it does, BYOK (you pay your AI provider directly), what's stored where (copy from Settings → Privacy).
- **Screenshots:** side panel chat, dashboard, calendar view, settings (1280×800).
- **Icon:** 128×128 (exists in `public/icon/`).
- **Category:** Productivity.
- **Privacy practices tab:** declare *personal communications* (chat), *website content*: no; *authentication info*: yes
  (OAuth tokens, stored locally); *calendar data*: yes. Certify: not sold, not used for unrelated purposes, not used for
  creditworthiness.
- **Remote code:** none (strict CSP `script-src 'self'`, no `eval`, all code bundled).

## 3. Policies and accounts

- [ ] Privacy policy hosted at a public URL — draft in `docs/PRIVACY_POLICY.md`.
- [ ] Developer account ($5 one-time) with 2-step verification.
- [ ] Supabase project on a plan that doesn't pause after 7 days idle (free plan pauses), or accept the pause.
- [ ] **Google OAuth verification**: `calendar.readonly` and `calendar.app.created` are *sensitive* scopes. Publishing the
      consent screen needs Google's review (homepage, privacy policy, demo video). Without it: 100-user cap + warning screen.
- [ ] **Microsoft publisher verification** (optional but removes the "unverified" label): link a Microsoft Partner
      Network ID to the app registration.
- [ ] Production redirect URIs: the store assigns the same extension ID only if the `key` in `extension-key.json` is
      uploaded with the first submission; otherwise update both OAuth clients with the new `chromiumapp.org` URL.

## 4. Build & submit

- [ ] `npm run build` with production `.env`, then `npx wxt zip` → upload `.output/*-chrome.zip`.
- [ ] Bump `version` in `package.json` for every upload.
- [ ] Smoke-test the zipped build in a clean profile (onboarding → key → hours → connect calendars → chat → check-in).
- [ ] Permission justifications: paste from the table above.

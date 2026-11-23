# CLAUDE.md — FocusPilot (Chrome extension)

The full spec is in `REQUIREMENTS.md` (v2: extension + Supabase + BYOK multi-provider AI). Read it before doing any work.

## How to work
- Build **one phase at a time** (REQUIREMENTS.md §11). At the end of each phase, list which acceptance criteria pass and stop for my review.
- The LLM interprets; the **deterministic scheduler** places time blocks. Never let the LLM choose times directly.
- **Never hard-code model names or default model IDs.** Models come from the user's settings or the provider's list-models endpoint.
- All AI calls go through `lib/llm/`. Never call a provider SDK from anywhere else.
- **API keys and calendar tokens live only in `chrome.storage.local`.** Never write them to Supabase, `chrome.storage.sync`, logs or error messages.
- Every Supabase table has `user_id` + RLS (`user_id = auth.uid()`). Add the policy in the same migration as the table.
- MV3 service workers can be killed at any time: keep no important state in memory, and keep alarm handlers idempotent.
- Store times as UTC `timestamptz`. Convert with the user's timezone (default `Asia/Colombo`).
- Never write to any calendar except the dedicated "FocusPilot" calendar.
- When unsure about a provider's API details (headers, endpoints, tool-calling format), check its official docs and the Vercel AI SDK docs instead of guessing.
- If something in §14 (Open Decisions) comes up, ask me.

## UI
- Before building or changing any screen, read `docs/ui/README.md` and the matching file in `docs/ui/source/` (and `docs/ui/screens/` images if present).
- Match the designs' layout, copy and states. Visuals follow the "Flight plan" theme in `docs/ui/README.md` (it supersedes the `.dc.html` colours and fonts). Rebuild as React + Tailwind components. Never copy the `.dc.html` format or its `support.js` runtime.
- Use the design tokens from `docs/ui/README.md` via `tailwind.config`. No ad-hoc hex values in components.
- Sample data in the designs is only for illustration. Wire every screen to real data.

## Commands
- Dev (auto-reload extension): `npm run dev`
- Build: `npm run build` → load `.output/chrome-mv3` via chrome://extensions → Developer mode → Load unpacked
- Tests: `npm test` (DB tests skip if local Supabase is down) · `npm run test:rls` (all tests, needs `npx supabase start`) · `npm run test:coverage`
- DB migrations: `supabase db push`

## Code style
- TypeScript strict mode. Zod for every external input (tool args, LLM output, DB rows, settings).
- React function components + hooks, Tailwind for styling.
- Scheduler code must be pure functions with full Vitest coverage.

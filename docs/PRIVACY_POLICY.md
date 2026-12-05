# FocusPilot — Privacy Policy

> FocusPilot is currently a personal project and is not yet published on the Chrome Web Store.

_Last updated: 5 December 2026_

FocusPilot is a browser extension that plans your tasks around your calendar and checks in while you work.
It is built and maintained by Kumarathass Pabilan ([@pabi9625](https://github.com/pabi9625)).

## What FocusPilot stores, and where

**On your device only (`chrome.storage.local` and IndexedDB):**
- Your AI provider API keys and model choices.
- Google Calendar and Outlook access tokens.
- Your sign-in session, today's schedule cache, check-in state, and answers made offline until they sync.

These never leave your device, except that keys and tokens are sent to their own provider (your AI provider, Google,
Microsoft) when FocusPilot makes a request for you.

**In FocusPilot's database (Supabase, protected so each user can only access their own rows):**
- Tasks, planned blocks and the reasons for them, free time, working hours, check-in answers.
- Chat messages (kept for 90 days) and things you asked FocusPilot to remember.
- Learned statistics (when you usually finish work), weekly insights, and token-usage counts (no prompt text, no keys).
- The email addresses of connected calendar accounts, and a minimal copy of your calendar events (start, end, busy/free).
  Event **titles** are stored only if "Send calendar event titles to AI" is on.

**Sent to the AI provider you chose (with your own key):**
- When you chat: your message, recent chat, your open tasks, today's plan, your memories and learned statistics, and event
  titles only if the titles setting is on (otherwise "Busy").
- Once a week: that week's totals (hours planned and done, completion by day, category and time of day) to write insights.
  No event titles.
Your AI provider's own privacy policy applies to that data.

**Google and Microsoft calendars:** FocusPilot reads your events to plan around them. In Google it writes only to a separate
calendar it creates, named "FocusPilot". It never changes your other Google calendars and never writes to Outlook.

## What FocusPilot does not do

- No selling or sharing of data with third parties, no ads, no analytics or tracking.
- No reading of web pages, browsing history or tabs.
- No use of your data for anything other than planning your work and showing you your progress.

## Deleting your data

**Settings → Privacy → Delete all my data** permanently deletes your account and every row in the database, removes the
"FocusPilot" calendar from Google, and wipes keys, tokens and cached data from this device. You can also disconnect
calendar accounts individually in Settings → Calendars, and revoke access at
https://myaccount.google.com/permissions or https://account.microsoft.com/privacy/app-access.

## Contact

Questions or requests about your data: open an issue at https://github.com/pabi9625/focuspilot/issues.

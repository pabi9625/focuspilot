# FocusPilot — UI Reference

The `.dc.html` files define each screen's **layout, copy and behaviour**. Rebuild them as **React + Tailwind** components, but don't copy their format or runtime. Their visuals (colours, fonts, label styles) are superseded by the **"Flight plan" theme** below. Where they differ, follow this README.

## Screens → extension entrypoints

| Design file | Builds | Entrypoint | Size |
|---|---|---|---|
| `source/sidepanel.dc.html` | Side panel: current block + 4 check-in buttons, "Up next", chat thread, message box | `entrypoints/sidepanel/` | 400 × full height |
| `source/popup.dc.html` | Toolbar popup: On/Off toggle, current block, later today, 2 stats, Open chat / Dashboard | `entrypoints/popup/` | 360 × 540 |
| `source/notification.dc.html` | Check-in notification (title, body, 2 buttons) | `chrome.notifications` in `background.ts` | System UI: only title, message, icon and **max 2 buttons** are real. The design shows the content. |
| `source/dashboard.dc.html` | Dashboard: KPIs, planned vs done bars, best-hours heatmap, completion by category, AI insights, today list | `entrypoints/dashboard/` (route `/`) | Fluid page |
| `source/calendar.dc.html` | Calendar week view + "Why this slot?" panel + this week's work + rules used | `entrypoints/dashboard/` (route `/calendar`) | Fluid page |
| `source/settings.dc.html` | Settings: AI providers & keys, models, check-in interval & hours, calendars, privacy | `entrypoints/options/` (also linked from the dashboard nav) | Fluid page |

`screens/`: put exported PNGs of each screen here (same names, `.png`). Claude Code can look at them for visual matching.

## Design direction: "Flight plan"
FocusPilot keeps you on the plan you filed, so the UI borrows from air-traffic **flight-progress strips** (one strip per block, coloured by state, slotted into a rack) and from **departure-board times**.
- **The strip** (`lib/ui/Strip.tsx`) is the signature element: a coloured state edge on the left, a condensed time column, the title in the middle and an optional aside (category or status). Use it for the current block, up next, today lists and plan rows. Don't write "Now · 9:00–10:30" eyebrow strings; the time column carries the time.
- **Beacon amber is reserved for "now"**: the now-line, the live strip edge and progress bar, and the collapsed-bar check-in prompt. Its slow pulse is the only ambient motion, and it is disabled under `prefers-reduced-motion`.
- Labels are sentence case (`.label`: 12px/600). No ALL-CAPS tracked labels.
- No drop shadows or gradient washes. Elevation comes from `surface` on `bg` plus borders.

## Design tokens

Defined once in `lib/ui/tokens.ts`, which feeds `tailwind.config.ts`. Use the Tailwind names everywhere and never write ad-hoc hex values.

### Colors
| Token | Hex | Use |
|---|---|---|
| `ink` / `ink-2` / `ink-3` | `#16203A` / `#2B3550` / `#46506A` | Night-navy text: main, body, secondary |
| `muted` | `#4F5872` | Labels |
| `subtle` | `#5E6680` | Small grey text (4.98:1 on `bg`, 5.69:1 on white) |
| `bg` | `#EDF0F3` | Cool "sky" page background |
| `surface` | `#FFFFFF` | Strips, cards, panels |
| `line` / `line-2` | `#DCE1E8` / `#C9D0DB` | Borders, dividers / inputs and secondary buttons |
| `fill`, `track`, `divider`, `gridline` | `#E6EAF0`, `#E1E6ED`, `#E8ECF1`, `#EEF1F5` | Chips, progress tracks, row and grid lines |
| `primary` | `#1F3A8A` | Primary buttons, work, done |
| `primary-ink` / `primary-soft` | `#162B66` / `#E4E9F7` | Text on light blue / soft highlights |
| `planned` | `#DDE4F6` (line `#B7C4EA`) | AI-planned block (not done yet) |
| `partly` | `#C3CFF0` (line `#9DB0E6`) | Partly-done block |
| `beacon` | `#F2A516`, ink `#6B4500`, soft `#FFF3D6`, line `#F5CF7A` | **Now only** |
| `warn` | `#D2461C`, ink `#9A2F10`, soft `#FDEEE8`, line `#F1C2B1` | Skipped, "Not doing it", destructive |
| `free` | `#DCEEE3` (line `#B2D9C1`), ink `#23663F`, soft `#ECF6F0` | Protected free time |
| `event` | `#E7EAEE` (line `#D3D8DF`) | Events from Google/Outlook |
| `off` | stripes `#E4E8ED` / `#F1F3F6` at 135° | Off time |

### Block states (calendar blocks and strips)
| State | Look |
|---|---|
| External event | `event` fill, `line-2` edge |
| Planned (AI) | `planned` fill, `primary` edge, `primary-ink` text |
| Now | `primary` fill (calendar) or white strip, **`beacon` edge** |
| Done | `primary` fill, white text, `primary-ink` edge |
| Partly | `partly` fill, `primary-ink` text |
| Skipped, re-planned | white fill, **dashed** `warn` border and edge, `warn-ink` text |
| Free time | `free` fill, `free-ink` edge and text |
| Selected | 2px solid `ink` outline |

### Typography
- **Barlow Semi Condensed** 600–700: headings, times and numbers (`.figure` adds `tabular-nums`).
- **Barlow** 400 / 500 / 600: body and UI. Body is 15px.
- Scale: 12 (labels), 13, 15 (body), 17, 19–22 (section titles), 26–34 (page titles, KPIs, big times).

### Shape & spacing
- Radius: cards 12px, buttons 8px, inputs and strips 6px, pills 999px.
- Strip state edge: 4px (3px dashed for skipped). Calendar blocks use a 3px left border.
- Buttons and touch targets at least 44px tall in the side panel and popup.
- Global `:focus-visible` ring: 2px `primary`, 2px offset.
- Icons: simple stroke SVG (`lucide-react`), never emoji.

## Behaviour notes
- Check-in buttons in the side panel: **Done / On it**, **Partly**, **Not doing it**, **Something else**. The notification only has the first and third. Clicking the notification body opens the side panel.
- Calendar: the scheduler returns `reasons: string[]` per block → shown in "Why this slot?". No extra AI call.
- The dashboard and calendar pages share the left nav: Today, Calendar, Dashboard, Tasks, Memory, Settings. At phone width the nav stacks above the content.
- Every icon-only button needs an `aria-label`. All controls are real `<button>` / `<input>` / `<a>` elements.

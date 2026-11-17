# FocusPilot — UI Reference

These are the approved designs for every screen. Rebuild them as **React + Tailwind** components. The `.dc.html` files are design source only: read them for layout, spacing, colors and copy, but don't copy their format or runtime.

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

## Design tokens

Add these to `tailwind.config` and use them everywhere.

### Colors
| Token | Hex | Use |
|---|---|---|
| `ink` | `#15171A` | Main text |
| `ink-2` | `#2A2E35` | Body text in cards |
| `ink-3` | `#3D4250` | Secondary text |
| `muted` | `#4A4F57` | Labels |
| `subtle` | `#5F6368` | Small grey text (still passes 4.5:1 on white) |
| `bg` | `#F7F7F5` | Page background |
| `surface` | `#FFFFFF` | Cards, panels |
| `line` | `#E6E6E1` | Card borders, dividers |
| `line-2` | `#D9D9D3` | Input & secondary button borders |
| `fill` | `#F1F1EE` | Chips, segmented control background |
| `primary` | `#2F5BEA` | Primary buttons, AI work, done |
| `primary-ink` | `#1E3FAF` | Text on light-blue backgrounds |
| `primary-soft` | `#EEF2FE` | Selected nav, soft highlights |
| `planned` | `#DCE4FD` (border `#B9C8FA`) | AI-planned block (not done yet) |
| `partly` | `#C9D4FA` | Partly-done block |
| `warn` | `#E8590C` | "Now" line, skipped-block dashed border |
| `warn-ink` | `#A63F06` | "Not doing it" / destructive text |
| `warn-soft` | `#FFF4EC` (border `#F3C9AE`) | "Not doing it" button background |
| `free` | `#D5EEF1` (border `#A9DCE3`) | Protected free time |
| `free-ink` | `#0B6E7D` | Text on free-time blocks |
| `event` | `#E9E9E4` (border `#D6D6CF`) | Events from Google/Outlook |
| `off` | stripes `#EEEEEA` / `#F7F7F4` at 135° | Off time |

### Calendar block states
| State | Look |
|---|---|
| External event | `event` fill, dark text |
| Planned (AI) | `planned` fill, `primary-ink` text |
| Now | `primary` fill, white text, "●" prefix |
| Done | `primary` fill, white text, "✓" prefix |
| Partly | `partly` fill, `primary-ink` text, "◐" prefix |
| Skipped → re-planned | white fill, 1px **dashed** `warn` border, `warn-ink` text, "✕" prefix |
| Free time | `free` fill, `free-ink` text |
| Selected | 2px solid `ink` outline |

### Typography
- **Headings / numbers:** Space Grotesk 600–700
- **Body / UI:** Inter 400 / 500 / 600
- Sizes used: 11 (labels), 12, 13, 14 (body), 15–17 (card titles), 18–20 (section titles), 24–30 (page titles, KPI numbers)
- Small caps-style labels: 11–12px, 600 weight, letter-spacing 0.06em, uppercase

### Shape & spacing
- Radius: cards 14px, buttons/inputs 8–12px, chips/pills 999px
- Card padding 16–20px; gaps 8 / 12 / 14 / 20px
- Buttons and touch targets at least 44px tall in the side panel and popup
- Icons: simple stroke SVG (e.g. `lucide-react`), never emoji

## Behaviour notes
- Check-in buttons in the side panel: **Done / On it**, **Partly**, **Not doing it**, **Something else**. The notification only has the first and third. Clicking the notification body opens the side panel.
- Calendar: the scheduler returns `reasons: string[]` per block → shown in "Why this slot?". No extra AI call.
- The dashboard and calendar pages share the left nav: Today, Calendar, Dashboard, Tasks, Memory, Settings. At phone width the nav stacks above the content.
- Every icon-only button needs an `aria-label`. All controls are real `<button>` / `<input>` / `<a>` elements.

# Workbench Android UX audit — 2026-12-15

First UX audit of the Android companion app (`android/`, Jetpack Compose + Material 3, 16 tabs in `WbTab`). The web app had its audits on 2026-12-13 and 2026-12-14 ([first](ux-audit-2026-12-13.md), [re-audit](ux-audit-2026-12-14.md)).

- **Branch:** `android-ux-audit`, from `main` at `abb1958`.
- **Method:** a static scan of every Compose file for type, spacing, colour, semantics and state handling, then a screen-by-screen review against a mobile UI checklist. The checklist covered hierarchy, thumb-zone primary actions, empty, loading and error states, 48dp tap targets, TalkBack labels and the 60/30/10 colour split. Seven reviewers worked in parallel on separate files. Each fixed its findings in the same pass.
- **Scope:** every file under `ui/` and `MainActivity.kt`. Home-screen widgets (`widget/*`, Glance) were checked only for the 12sp font floor.
- **Checks run:** `./gradlew assembleDebug testDebugUnitTest` passes. `lintDebug` reports 4 errors, all pre-existing and outside this change: `NewApi` on `dynamicDarkColorScheme`/`dynamicLightColorScheme`, and 2× `StartActivityAndCollapseDeprecated` in the tile services.
- **On-device check:** a debug build on the Android 16 emulator (Medium Phone, 1080×2400), connected read-only to the host daemon, in dark and light. See "Verification" at the end.

## Root causes

| Area | Before | After |
|---|---|---|
| Type scale | 16 font sizes from 9 to 26sp, 52 uses below 11sp, 4 weights. `MaterialTheme.typography` was used once. | 4 sizes matching the web app: caption 12, body 14, heading 16, title 20. Two weights (Normal, SemiBold). A mono family for machine strings. Nothing below 12sp. The tokens are in `ui/Tokens.kt` (`WbType`) and are wired into `MaterialTheme(typography = WorkbenchTypography)`. |
| Spacing | Mostly off-grid values: 6dp ×193, 10dp ×145, 14dp ×51, plus 3, 5, 7, 9, 11, 13 and 15dp. | A 4/8 grid, `WbSpace` (2, 4, 8, 12, 16, 24, 32, 48), and radii `WbRadius` (8, 12, 16). |
| Headings | `SectionLabel` was 11sp ALL CAPS with letter spacing. Titles mixed Title Case and caps. | Sentence case at body/semibold, with heading semantics on section, screen and dialog titles. |
| States | `EmptyBox` was text only. `ErrorBanner` had no retry. | `EmptyBox(icon, actionLabel, onAction)` and `ErrorBanner(onRetry)`, used across screens. |
| Accent fills | `Color.White`, or the default content colour, on Indigo and Rose fills. | `OnAccent` on accent fills, and dark-on-rose for the badge and stop button. |
| Touch and TalkBack | Custom clickables under 48dp with no role. Generic labels ("Refresh", "Remove"). | `Modifier.wbTapTarget()`, `Role.*`, and labels specific to each action. |

## Summary

| Group | IDs | Fixed | Left |
|---|---|---|---|
| App shell, pairing, connection, banners (S) | 27 | 26 | 1 |
| Home, Inbox, dialogs, Schedules (H, A, D, SC) | 26 | 25 | 1 |
| Runs, Terminal, Web UI (R, T, W) | 22 | 18 | 4 |
| Ask, Markdown, Quick notes (K, M, Q) | 19 | 17 | 2 |
| Coordinator (C) | 14 | 12 | 2 |
| Projects, Issues, PRs, Flows, project summary (P, PR, PS) | 22 | 19 | 3 |
| Tasks, Docs, Slack, Skills, VibeXP, Make, Settings (TK, N, SL, SK, V, MK, ST) | 29 | 23 | 6 |
| On-device verification pass (X) | 5 | 5 | 0 |
| **Total** | **164** | **145** | **19** |

The "left" rows say why each item was left. Most need new state plumbing or a layout redesign, which was out of scope for a no-behaviour-change pass. Each table also ends with one row summarising the mechanical token migration for its files.

### Behaviour changes worth knowing

- **T-02:** terminal text went from 10.5sp to 12sp, so the terminal grid has about 14% fewer columns and rows on the same screen.
- **H-01:** Home now opens with a stats row (Running / Needs input / Total runs).
- **PR-01 / PR-03:** PR rows show "CI failing (N)" and "Merge conflicts" pills. On PR detail, Squash merge is the single filled primary button and Approve is outlined.
- **Widgets:** text in the Attention and Runs widgets and in `StatusNote` went from 11 to 12sp. The 1×1 count widget keeps one 10sp label (lint `SmallSp`), because it has no room for anything larger.

## App shell, pairing, connection, banners (S)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| S-01 | Update banner | 36dp dismiss button, below 48dp. | Size override removed. | fixed |
| S-02 | Update banner | Retry / Restart now 12sp, no weight. | Caption / Strong. | fixed |
| S-03 | Update restart dialog | No type tokens. | Heading title, Body text. | fixed |
| S-04 | Dictation banner | 11sp; off-grid padding. | Caption; WbSpace/WbRadius. | fixed |
| S-05 | Voice dictation stop button | `Color.White` on Rose400 (≈2.6:1 in dark). | Dark-on-rose content colour (same as S-10). | fixed (lead) |
| S-07 | Offline banner / snapshot card | 11–13sp; titles looked like labels. | Caption/Body, Strong titles. | fixed |
| S-08 | Tab titles | Title Case in drawer and top bar. | Sentence case ("Command center", "PR review"). | fixed |
| S-09 | Top bar title | Not a heading. | `heading()`. | fixed |
| S-10 | Top bar attention badge | `Color.White` on Rose400; description had no count. | Zinc950 content; "Needs attention, N open". | fixed |
| S-11 | Project pill | Icon held the label; no role; 11sp Medium, 96dp cap. | `Role.Button` + onClickLabel; Caption Strong; 112dp cap. | fixed |
| S-12 | Route status pill | 10sp mono; clickable with no role/label. | Caption; `Role.Button`, "Connection details". | fixed |
| S-13 | Bottom nav | Icon description duplicated label; labels 10sp. | Decorative icon; Caption label. | fixed |
| S-14 | Drawer project selector | No tap target/role; 9sp "Active Project". | `wbTapTarget`, `Role.Button`; "Active project" Caption; name Body Strong. | fixed |
| S-15 | Drawer items | 13sp. | Body. | fixed |
| S-16 | Pairing screen | 24sp Bold title; "SAVED WORKBENCHES" 11sp caps; 46dp secondary button. | Title + heading; "Saved workbenches"; 52/48dp buttons; sentence case. | fixed |
| S-17 | Pairing saved rows | No role; delete labelled "Remove". | `Role.Button`; "Remove <name>". | fixed |
| S-18 | Connecting/offline screen | Title Case, 18sp, no headings. | Title size + heading, sentence case. | fixed |
| S-19 | Connecting/offline screen | Failed state actions. | Retry, Scan QR, Switch server already present. | left |
| S-20 | Connection sheet | "Not connected" shown in green. | Amber when not connected, green only when connected. | fixed |
| S-21 | Connection sheet switches | Switch not tied to its label; small tap area. | Whole row `toggleable(role = Switch)`, ≥48dp. | fixed |
| S-22 | Connection sheet | "(SSE)" jargon; Title Case CTA. | "Background run alerts"; "Scan new QR code". | fixed |
| S-23 | Route probe row | "ACTIVE" 9sp caps; cryptic "401". | "Active" Caption; "401 rejected". | fixed |
| S-24 | Manual pairing dialog | Title Case; 12sp body. | Sentence case; Body/Caption. | fixed |
| S-25 | Project switcher | Bare "No matching projects". | `EmptyBox` with "Clear search" or "Rescan projects". | fixed |
| S-26 | Project switcher | Uppercase 10sp group headers; Zinc500 10–11sp meta. | Sentence case Caption Strong + heading; Zinc400 Caption. | fixed |
| S-27 | Project switcher rows | No tap target/role; vague Rescan label. | `wbTapTarget`, `Role.Button`; "Rescan projects". | fixed |
| S-28 | "Jump to" chips | Trailing colon. | Removed. | fixed |
| — | MainActivity + 3 small files | Mechanical | ~90 font + ~70 spacing values (MainActivity), ~27 in the others. | fixed |

## Home, Inbox, dialogs, Schedules (H, A, D, SC)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| H-01 | Home | No key counts; overview had no strongest element. | Stats row (Running / Needs input / Total runs): Title-size status-coloured value, Caption label. | fixed |
| H-02 | Home error | Separate Retry button under the banner. | `ErrorBanner(msg, onRetry = refresh)`. | fixed |
| H-03 | Home refresh | IconButton forced size with 16dp icon. | Default size, 20dp icon. | fixed |
| H-04 | Home recent runs | Empty state with no icon or action. | Icon + "Refresh". | fixed |
| H-05 | Home pinned actions | Play icon labelled only "Run". | "Run <title>"; Indigo400. | fixed |
| H-06 | Home quick launch | Run button default content colour; light label. | `OnAccent`, Strong label. | fixed |
| H-07 | Home headings | Title Case section strings. | Sentence case. | fixed |
| H-08 | Home run rows | Primary titles Medium weight. | Strong. | fixed |
| A-01 | Inbox card header | Uppercase 10sp letter-spaced kind label. | Sentence case, Caption, Strong. | fixed |
| A-02 | Inbox meta / snoozed | 10–11sp Zinc500. | Caption, Zinc400. | fixed |
| A-03 | Inbox error | No retry. | `onRetry` reloads. | fixed |
| A-04 | Inbox empty | No icon/explanation; "All clear" had no next step. | Icons, Snoozed subtitle, "Refresh now". | fixed |
| A-05 | Inbox refresh | "Refresh now". | "Refresh inbox". | fixed |
| A-06 | Inbox ActionChip | No `Role.Button`. | Added (already 48dp). | fixed |
| A-07 | Inbox item title | 14sp SemiBold literal. | Body / Strong. | fixed |
| D-01 | End-done dialog rows | ~40dp rows, no role. | 48dp + `Role.Checkbox`. | fixed |
| D-02 | End-done dialog empty | Terse. | Says what appears there. | fixed |
| D-03 | End-done dialog error | No retry. | No reload lambda in scope. | left |
| D-04 | End-done dialog | jev verdict 11sp. | Caption / Strong. | fixed |
| D-05 | Start-issue flow | Start/Next default content colour on Indigo. | `OnAccent`. | fixed |
| D-06 | Start-issue project picker | Empty list showed a 1dp spacer. | Hint "No projects yet. Add one in the Projects tab first." | fixed |
| SC-01 | Schedules error | No retry. | `onRetry` reloads. | fixed |
| SC-02 | Schedules empty | Bare "No scheduled routines". | Empty vs filtered, icon, subtitle, "Refresh" / "Show all". | fixed |
| SC-03 | Schedules switch | No a11y label. | "Pause <name>" / "Resume <name>". | fixed |
| SC-04 | Schedules meta | 11sp Zinc500. | Caption, Zinc400. | fixed |
| SC-05 | Schedules refresh | "Refresh". | "Refresh schedules". | fixed |
| — | 5 files | Mechanical | ~47 font sizes, ~56 spacing/radius values migrated. | fixed |

## Runs, Terminal, Web UI (R, T, W)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| R-01 | Runs tab switcher | Selected tab text `Color.White` on Indigo (2.9:1 risk in dark). | `OnAccent` + `Role.Tab`. | fixed |
| R-02 | Composer / terminal send / multi-select submit | `Color.White` or no content colour on Indigo. | `OnAccent`. | fixed |
| R-03 | Runs list | Error banner had no retry. | `onRetry = fetchRuns()`. | fixed |
| R-04 | Run detail | Error banner had no retry. | `onRetry = fetchDetail()`. | fixed |
| R-05 | Terminal sessions | Error banner had no retry. | `onRetry = loadSessions()`. | fixed |
| R-06 | Runs list empty | One generic "No matching sessions", no action. | "No sessions yet" + Refresh, or "No matching sessions" + filter hint when filtered. | fixed |
| R-07 | Run detail empty / two-pane placeholder | No icon. | Terminal icon. | fixed |
| R-08 | Terminal empty | Pointed at chips, no action. | "Start shell" action (shared `startSession`). | fixed |
| R-09 | Terminal "+ Shell / Claude / Agy / Qwen" chips | Small, no role. | `wbTapTarget()` + `Role.Button`. | fixed |
| R-10 | Pending question options | Rows under 48dp, no role. | `wbTapTarget()`; Checkbox / Button roles. | fixed |
| R-11 | Session list card | Clickable without role. | `Role.Button`. | fixed |
| R-12 | Run detail header | Title not a heading. | `heading()`. | fixed |
| R-13 | Labels/buttons | ALL-CAPS labels; Title Case buttons ("Submit Selection", "Cancel Session"). | Sentence case; button labels Body. | fixed |
| R-14 | Task-notification log level badge | Uppercase token. | It is a log-level token, not a label. | left |
| R-15 | Runs segmented control | 3dp inset. | Container inset; changing it shifts layout. | left |
| T-01 | TerminalEmulator.kt | ANSI bold uses `FontWeight.Bold`. | Nerd mono ships Normal + Bold only. | left |
| T-02 | Terminal grid | Text 10.5sp, below 12sp floor. | 12sp; cell metrics 7.0→8.0 wide, 14.8→16.9 tall. Terminal gets ~14% fewer cols/rows. | fixed |
| T-03 | Terminal key chips / status | 10–11sp. | 12sp; chips already 48dp. | fixed |
| W-01 | Web UI title | Not a heading. | `heading()`. | fixed |
| W-02 | Web UI retry | `Zinc100` on Indigo600. | `OnAccent`. | fixed |
| W-03 | Web UI reload | Description "Reload". | "Reload page". | fixed |
| W-04 | Web UI invalid address | No retry. | Policy/address error; reload cannot fix it. | left |
| — | RunsScreen / WebUiScreen | Mechanical | ~150 / ~6 values migrated to tokens. | fixed |

## Ask, Markdown, Quick notes (K, M, Q)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| K-01 | Ask composer | Send and Stop buttons were 40dp, below the 48dp target. | Both 48dp; composer already at bottom (thumb zone). | fixed |
| K-02 | Ask approvals | Approve, Deny, Approve all, Deny all, Retry with Claude under 48dp tall. | `heightIn(min = 48.dp)` on each. | fixed |
| K-03 | Ask dialogs/sheets | Handoff "Start run", Hermes "Use Claude", engine sheet "Done" under 48dp. | 48dp minimum height. | fixed |
| K-04 | Ask rows | Slash-command rows, empty-state recipes, tool-step rows, "Show details", "New chat", history rows under 48dp. | `wbTapTarget()`. | fixed |
| K-05 | Ask a11y | 16 `contentDescription = null` icons. | Reviewed: all decorative, beside text, or inside a labelled clickable. | left (correct) |
| K-07 | Ask error row | Inline error has Dismiss but no retry. | No reload lambda in scope. | left |
| K-08 | Ask bubbles | Literal 20dp/6dp corners. | `WbRadius.lg` / `WbRadius.sm`. | fixed |
| M-01 | Markdown headings | Heading sizes 18/16/14/13sp. | h1 Title, h2 Heading, h3+ Body Strong. | fixed |
| M-02 | Markdown headings | No heading semantics. | `semantics { heading() }`. | fixed |
| M-03 | Markdown code | Code text 10–11sp. | `WbMono` 12sp. | fixed |
| M-04 | Markdown body | 13sp / 19sp line. | Body 14sp / BodyLine. | fixed |
| M-06 | Markdown details | `<details>` toggle under 48dp, no role. | `Role.Button` + `wbTapTarget()`. | fixed |
| Q-01 | Quick notes | Error banner had no retry. | `onRetry = { load() }`. | fixed |
| Q-02 | Quick notes | Generic empty state, no action. | Per-view title + icon; All/Pinned offer "New note". | fixed |
| Q-03 | Quick notes a11y | Pin/Archive/Trash descriptions static. | State-aware (Pin/Unpin, Archive/Unarchive, Restore/Move to trash). | fixed |
| Q-04 | Quick notes checklist | Icon announced Checked/Unchecked inside clickable row. | Row is `toggleable(role = Checkbox)`; icon decorative. | fixed |
| Q-05 | Quick notes editor | Color swatches: no role, lowercase names, 11sp. | `Role.RadioButton`, capitalised, Caption. | fixed |
| Q-06 | Quick notes editor | "New note" button 40dp; icon default-tinted. | 48dp; icon and Save text `OnAccent`. | fixed |
| Q-07 | Quick notes editor | Title Case dialog title, no heading. | Sentence case + `heading()`. | fixed |
| — | AskScreen / MarkdownText / QuickNotes | Mechanical | ~220 / ~30 / ~60 sizes, weights, spacing, radii migrated to tokens. | fixed |

## Coordinator (C)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| C-01 | List empty state | Plain text, no action. | `EmptyBox`: no runs → icon + "New run"; filtered → "Clear search". | fixed |
| C-02 | List error | No retry. | `onRetry = fetchRuns`. | fixed |
| C-03 | Detail errors | Page error / run-not-found had no retry. | `onRetry = fetchAll`. | fixed |
| C-04 | Section headers (Queued, Blocked, Push queue, Timeline, Decisions…) | Tiny ALL-CAPS letter-spaced labels, no heading role. | Sentence case, Body, `heading()`. | fixed |
| C-05 | Top bar, dialogs | Titles not headings. | `heading()` on repo title, Pause, Delete, New run dialogs. | fixed |
| C-06 | Clickables (cards, toggles, show-all, links, pause-mode cards) | No role; some under 48dp. | `Role.Button` / `Role.Checkbox`; `wbTapTarget()`. | fixed |
| C-07 | Resume / Attach / New / Create | Resume was a green fill; `Color.White` on Indigo; default content colours. | Indigo600 + `OnAccent` for all primary actions; Pause stays amber outline. | fixed |
| C-08 | New run dialog footer | Preview/Create 40dp. | 48dp min height. | fixed |
| C-09 | StageBar | Colour-only progress. | `contentDescription = "Stage N of 5"`. | fixed |
| C-10 | Icon descriptions | Generic "Clear", "Refresh", "Delete". | "Clear search", "Refresh coordinators", "Refresh run", "Delete attachment". | fixed |
| C-11 | 12 null contentDescriptions | Reviewed: decorative beside text. | — | left (correct) |
| C-12 | Timeline empty | Bare "No events." | `EmptyBox` with explanation. | fixed |
| C-13 | Issue card title | Primary text at 12sp caption. | Body; meta stays Caption. | fixed |
| C-16 | Proxy decisions empty | Inline line inside a card. | Nested; full EmptyBox would be heavy. | left |
| — | CoordinatorScreen | Mechanical | ~130 font sizes + spacing/radii migrated. | fixed |

## Projects, Issues, PRs, Flows, project summary (P, PR, PS)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| PR-01 | PR list row | Failing CI invisible on the list. | Text pills "CI failing (N)" (rose) and "Merge conflicts" (amber). | fixed |
| PR-02 | PR detail actions | Horizontally scrolling row hid Update branch / Rerun CI off-screen. | Wrapping `FlowRow`. | fixed |
| PR-03 | PR detail actions | Approve and Squash merge both filled: no single primary. | Approve outlined emerald; Squash merge the one filled primary; Body, sentence case, `OnAccent`. | fixed |
| PR-04 | PR detail checks / files | Expand state shown only by ▸/▾ glyph. | `stateDescription` Expanded/Collapsed. | fixed |
| PR-05 | PR detail | Title not heading; merge dialog confirm "Merge". | `heading()`; "Squash merge". | fixed |
| PR-06 | PR comment | Comment button under 48dp. | 48dp min height. | fixed |
| PR-07 | PR list/detail | Error banners without retry. | Retry bumps refresh ticks. | fixed |
| PR-08 | PR list empty | Bare "No open pull requests". | Subtitle, icon, Refresh. | fixed |
| PR-09 | PR section labels | Title Case. | "CI checks", "Changed files", "Post comment". | fixed |
| P-01 | Projects | Nothing shown with no projects. | `EmptyBox` + "Scan for projects". | fixed |
| P-02 | Issues list | Bare empty text; error without retry. | Context-aware empty state + Refresh; retry. | fixed |
| P-03 | Issue detail | Run disabled for claimed issues with no reason. | "Claimed by coordinator" pill. | fixed |
| P-04 | Issue detail | Title not heading; error without retry. | `heading()`; retry `load()`. | fixed |
| P-06 | Flows | `error` set but never shown; empty states without action. | `ErrorBanner` with retry; subtitle, icon, Refresh. | fixed |
| PS-01 | Summary card titles | No heading semantics; Title Case. | `heading()`, sentence case. | fixed |
| PS-02 | Epics | Error without retry; rows without role; vague icon label. | Retry; `Role.Button`; "Open epic #N details". | fixed |
| PS-03 | Git repo card | Tiny "Release →" link; "Prune WTs" abbreviation. | `wbTapTarget()`; "Prune worktrees". | fixed |
| PS-04 | Summary actions | 11–12sp button text. | Body; `OnAccent`. | fixed |
| PS-05 | Summary dialogs | Titles not headings; Launch without `OnAccent`; branch rows no role. | Fixed all three. | fixed |
| PS-06 | Cleanup dialog | Error without retry. | No reload in scope. | left |
| PS-07 | Git chips | Fetch/Pull/Switch silently no-op while busy. | `FilterChipPill` has no `enabled`. | left |
| PS-08 | Epics empty | Plain text in card. | Avoids nested cards. | left |
| — | Both files | Mechanical | ~125 font sizes, ~40 weights, ~110 spacing values; markdown bodies 12–13sp → 14sp. | fixed |

## Tasks, Docs, Slack, Skills, VibeXP, Make, Settings (TK, N, SL, SK, V, MK, ST)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| TK-01 | Tasks list | Error banner had no retry. | `onRetry = load`. | fixed |
| TK-02 | Tasks list | Bare "No tasks found". | `EmptyBox` with icon, explanation, "New task". | fixed |
| TK-03 | Tasks list | Create button labelled "Task", 12sp. | "New task", Body. | fixed |
| TK-04 | New-task sheet | Title not a heading. | "New task" + `heading()`. | fixed |
| TK-05 | Task detail | Error banner had no retry. | `onRetry = load()`. | fixed |
| TK-06 | Task detail | Step rows / send-to-agent row small, no role. | `wbTapTarget()` + `Role.Checkbox`. | fixed |
| TK-07 | Project picker | No role; chevron description duplicated label. | `Role.Button`; chevron decorative. | fixed |
| TK-08 | Task detail | Dispatch / "Send Reply" Caption size, Title Case. | Body, "Send reply". | fixed |
| TK-09 | Task detail | Approve button hardcoded `Color(0xFF059669)`. | `Emerald400` with `Zinc950` content. | fixed |
| TK-10 | Task detail | Title not a heading. | Shared header row. | left |
| N-01 | Docs list | Bare empty state; no retry or reload hook. | `reloadTick`; context-aware `EmptyBox` (Refresh / Clear search); retry. | fixed |
| N-02 | Note viewer | File name not a heading; read error no retry. | `heading()`; retry reopens file. | fixed |
| N-03 | Docs | "Project Docs" chip. | "Project docs". | fixed |
| SL-01 | Slack | Title Case headings. | Sentence case. | fixed |
| SL-02 | Slack | Templates/history hidden when empty. | Send form is the primary content. | left |
| SK-01 | Skills list | No empty state. | `EmptyBox` with Refresh / Clear search. | fixed |
| SK-02 | Skill detail | Title not heading; "Launch Skill" not clearly primary. | `heading()`; "Launch skill" Body Strong. | fixed |
| SK-03 | Skills | `load()` swallows failures — no error state. | Needs state plumbing. | left |
| V-01 | VibeXP list | Bare empty state; no retry. | Context-aware `EmptyBox`; `onRetry`. | fixed |
| V-02 | VibeXP | Detail / picker titles not headings. | `heading()`. | fixed |
| V-03 | VibeXP picker | Rows/buttons no role. | `Role.Button`. | fixed |
| V-04 | VibeXP | Title Case labels. | Sentence case. | fixed |
| V-05 | VibeXP detail | Load error, no retry. | Effect keyed on inputs, no reload hook. | left |
| MK-01 | Make | No empty state for targets. | `EmptyBox`. | fixed |
| MK-02 | Make | "Recent Jobs". | "Recent jobs". | fixed |
| MK-03 | Make | Load errors swallowed. | Needs state plumbing. | left |
| ST-01 | Settings | Load failure no inline retry; Retry Caption-size. | `ErrorBanner(onRetry = load)`; Body. | fixed |
| ST-02 | Settings | Title Case labels ("Default Engine", "Save Settings"…). | Sentence case. | fixed |
| ST-03 | Settings | Save button at bottom of long scroll. | Layout redesign; out of scope. | left |
| — | TasksScreen / MoreScreens | Mechanical | ~68 / ~93 font+weight, ~55 / ~90 spacing values. | fixed |

## Verification

- `./gradlew assembleDebug testDebugUnitTest`: pass.
- `./gradlew lintDebug`: the only errors are the 4 pre-existing ones listed above. The only `SmallSp` warning left is the count widget's label, which predates this change (see above).
- Emulator walk (debug build, dark then light): Home, Inbox, Runs, Ask, Quick notes, Tasks, PR review, navigation drawer, connecting screen. No action was sent to the daemon.

## Found in the on-device pass (X)

| ID | Screen/area | Finding | Fix | Status |
|---|---|---|---|---|
| X-01 | Top bar (phone) | Larger project and route pills squeezed the screen title down to "Co…", "Ru…" and "P…". | On phones the bar shows the short tab name ("Home", "PRs"). The project pill cap is back to 96dp. | fixed |
| X-02 | Top bar route pill (phone) | "TS-IP · 1279ms" was the widest element in the bar. | Phones show only the route ("TS"). The latency is still in the connection sheet, and tablets still show it in the pill. | fixed |
| X-03 | Home stats | "Total runs 100" was the size of a recent-runs page, not a total. | The third stat is now "Failed" (failed runs in the recent window), in rose when above 0. | fixed |
| X-04 | PR list | Each row had an empty grey pill: `reviewDecision` was "" rather than null, so the pill had no text. This predates the change. | A blank review decision now falls back to the PR state. | fixed |
| X-05 | Status pills | Server states showed in caps ("OPEN") next to lower-case pills. | `StatusPill` lower-cases text that is entirely upper case. | fixed |

# PRD — Web UX audit fixes

**Status:** Approved · **Date:** 2026-12-13 · **Slug:** `ux-audit-fixes` · **Owner:** Masnun Siam · **Priority:** high · **Repo:** masnun-siam/workbench

Status is `Draft`, `In review` or `Approved`. This document is the source of truth for this change, from request to delivery: the tasks and every issue are derived from it, and a decision that is not written here has not been made. Once `Approved` it is locked; a later change is a new PRD or task. What is live afterwards is in the business documentation (`docs/business/`).

## Journeys served

This product has no business documentation yet (`docs/business/README.md` does not exist; `/blubird:collect-docs` would create it). Until it does, these journeys are named here and are to be added to that index as `planned`, with this PRD's link, when it is created:

- **Operate agents from any device** — launch, watch and answer agent runs, PRs, Slack and Make targets from the web app on a desktop, a tablet or a phone (the installed PWA).
- **Capture and find knowledge** — Quick Notes, Notes & Meetings, the vault and the Ask front door.
- **Configure Workbench** — Settings, connection and remote access.

## Overview

Workbench's web app (the React PWA served by the local daemon) was audited on 2026-12-13 at 1440, 768 and 390px wide: 303 findings (5 Critical, 42 High, 143 Medium, 113 Low) in [`docs/ux-audit-2026-12-13.md`](../../ux-audit-2026-12-13.md). This PRD fixes every one of them. It does so mainly through the audit's seven root causes, plus shared building blocks: a responsive shell, a dialog primitive, a confirmation policy, a type-and-color token system with a light theme, one status and date helper, and URL state.

Today:
- The app has 14 pages behind a `?tab=` query parameter. Only the tab, the selected run and the selected quick note go into the URL, and navigation uses buttons, not links.
- The 240px sidebar stays open from 768px up. The phone layout (top bar, bottom nav and drawer) applies only below 768px.
- Modals are written one by one. Only a few set `role="dialog"`, none trap focus, and 12 confirmations use the browser's native `window.confirm`.
- Text sizes and colors are arbitrary utility classes: about 600 uses of 9–11px text and about 1,750 zinc color classes. The app is dark only (`color-scheme: dark`, theme color `#09090b`).
- Run status pills (the shared status badge) treat interactive and handed-off runs that are working as "Running" and blocked ones as "Needs you". Page counters use their own, narrower rules.
- Outward actions requested by agents through MCP already wait for a server-enforced confirmation card. Actions clicked in the web UI mostly do not.
- The closest existing pattern is the phone list→detail layout with a Back button (Runs, Flows, Quick Notes and Notes below 768px). The Project switcher (⌘P) sets the pattern for a single global selection.
- The web app has no automated tests: `make test` runs the Rust tests and only builds the web app.

## Problem

On a tablet, five master/detail pages cannot be used (Flows, Projects, Runs, PR Review and Notes). One tap fires real, outward actions with no confirmation, often in Bypass permission mode: merges, agent runs, Slack posts, Make targets including `android-publish`, and deletes. Keyboard and screen-reader users lose focus in every modal. Small, low-contrast text fails WCAG AA. Counters contradict the status shown next to them. Reloading or sharing a page loses what was selected. Empty and error states mislead, for example a search with no results reported as a configuration error. The cost is mis-fired actions, missed "needs you" runs and an app that is hard to use away from the desktop.

## Users

One role: the Workbench owner, who is the authenticated bearer-token holder. They use the web app on a desktop browser, a tablet and the installed Android PWA, over localhost, the LAN or Tailscale. There are no other roles and no tenants. The native Android app (Kotlin/Compose, no WebView) is not affected.

## Goals

- Every page works at 390, 768 and 1440px with nothing clipped or unreachable.
- No outward or destructive action fires from one accidental tap or key press.
- The app is operable by keyboard alone and meets WCAG 2.1 AA (the org default for frontend) in both themes.
- What a counter says matches what the list shows.
- Any view can be reloaded, bookmarked or shared and opens in the same state.
- Every one of the 303 findings is closed, each traceable to a requirement below.

## Non-goals

- Any change to the native Android app (`android/`).
- Changing the stored default permission mode, or the server's validation of it. Bypass stays selectable and remains the owner's current default (decision 2026-12-13).
- Merging duplicate projects automatically, or any migration of project data.
- Continuing an existing Ask chat on the other engine.
- Hiding individual meetings or notes server-side. A full vault folder tree that replaces the flat list.
- A server-stored theme that syncs across devices.
- A new full-text search engine for Meetings or Project notes. The content-search toggle uses only the existing vault semantic index, for Obsidian.
- Auditing the areas the audit did not exercise (its "Not exercised" lists, B-48 MiniDock). They get a follow-up audit, not fixes here; see FR-24.
- Redesigning page information architecture beyond what a finding asks for.

## Requirements

Every finding ID is listed under exactly one requirement in "Finding coverage" below. A finding is fixed as its row in the audit recommends, unless a requirement or decision here says otherwise. The audit is the source material: its "Evidence" and "Recommendation" columns are the detail behind each ID.

- **FR-1 Responsive shell.** Below 1024px, the sidebar collapses to an icon rail of about 64px that shows icons with accessible names, and it expands as an overlay on demand. At 1024px and up, it is expanded by default and has a collapse toggle; the collapsed or expanded choice is stored per device. Below 768px, the existing phone shell is unchanged except as FR-2 says. Below 1024px, every page with a list and a detail (Flows, Projects & Issues, Runs, PR Review, Notes & Meetings, Quick Notes) shows the list, then the detail with a Back control, as phones do today. The Settings section nav becomes a dropdown below 1024px. Fixed-width inner panes (the PR file tree, the PR list, the Notes comment rail and the Flows list) are collapsible at all widths. The Notes comment rail is hidden when there are no comments.
  - Acceptance: at 768×1024 and 1023×800, every tab has no element whose content is wider than its container (an `scrollWidth > clientWidth` check on panes, as the audit measured), and the detail pane of each master/detail page is at least 600px wide. At 1440, the collapse toggle state survives a reload.
- **FR-2 Mobile chrome.** On phones the top bar shows the page title in full, using a second line if needed, so it is never truncated to "Co…". Secondary icons (quick note, Ask, search) move into the "More" sheet. The hamburger is removed, and "More" opens a bottom sheet listing the sections not in the bottom nav. The drawer and the sheet scroll as one, with an overflow fade. A page title repeated in the page body below the top bar is dropped on phones.
  - Acceptance: at 390×844, the top-bar title of every tab is fully visible, and there is exactly one control that opens the section list.
- **FR-3 Touch targets.** On touch layouts (below 768px, or any `pointer: coarse` device) every interactive control has a hit area of at least 44×44px. On desktop, icon-only buttons are at least 32×32px. Controls revealed only on hover are always visible on touch devices.
  - Acceptance: an automated check at 390×844 finds no visible interactive element whose hit area is under 44×44 on any tab. At 1440, no icon-only button is under 32×32.
- **FR-4 Type scale and contrast.** A small set of named text sizes replaces arbitrary sizes. A lint check in `make test` rejects new text-size utilities under 12px and, once a page has been migrated, raw palette color classes on that page. The smallest size is 12px, and 11px is allowed only for keyboard-hint chips. All text, including placeholders, meets WCAG AA contrast against its actual background in both themes: 4.5:1, or 3:1 for text of 18px or more. Color is never the only carrier of meaning: status, tier and danger also have an icon or text.
  - Acceptance: axe-core reports no `color-contrast` violations on any tab in either theme at 1440 and 390. A source check finds no text-size utility under 12px outside keyboard-hint chips.
- **FR-5 Themes.** Settings › General offers Dark, Light and System, defaulting to System (which follows `prefers-color-scheme`). The choice is stored per browser or device and applied before first paint, with no flash of the wrong theme. The `<meta name="theme-color">` and `color-scheme` follow the active theme. The installed PWA manifest's `theme_color` is static and stays dark, which only affects the splash screen. Every surface, including the terminal (xterm), code highlighting, Mermaid diagrams, diffs and Block Kit previews, has a light variant.
  - Acceptance: with the OS in light mode and no stored choice, the app renders light, with no dark frame on load. Switching in Settings changes the theme immediately and survives a reload on that device only. A screenshot pass of every tab in light mode shows no dark-only surface.
- **FR-6 Keyboard, focus and landmarks.** Every focusable element shows the same visible focus ring under `:focus-visible`, at least 2px in the accent color with an offset, and no bare `outline: none` remains. A "Skip to main content" link is the first tab stop. The active sidebar item has `aria-current="page"`. The two navs and two asides have distinct accessible names. The hidden drawer is `inert` when closed. `document.title` is "‹Page› · ‹project› — Workbench", with the waiting-run count prefixed when it is above 0. Every page has exactly one `h1` (visually hidden where the design has none), and headings inside rendered markdown are demoted below the page's own.
  - Acceptance: on every tab, the first Tab press focuses the skip link, and Enter moves focus to the main region. axe-core reports no `landmark-unique`, `page-has-heading-one`, `heading-order` or `focus-order-semantics` violations. Each tab's title is distinct.
- **FR-7 One dialog and drawer primitive.** Every modal, drawer, sheet, popover menu and the command palette uses one shared behaviour. On open, focus moves into it: to the first field, or to the close button when there is none. Tab is trapped inside, the rest of the app is `inert`, and it has `role="dialog"` with `aria-modal="true"` and a label. Escape closes only the innermost layer, so an open dropdown inside a modal closes first. On close, focus returns to the element that opened it. A drawer tied to a view closes when that view changes, as the VibeXP memory drawer does on a tab switch (C-49). On phones, sheets have a sticky footer for their primary actions.
  - Acceptance: a component test for the primitive proves each behaviour. An end-to-end test opens each of the app's modals and drawers (listed in the technical design) and asserts focus inside on open, Tab staying inside, Escape closing it and focus back on the opener.
- **FR-8 Confirmation policy.** One in-app confirmation dialog replaces all 12 native `window.confirm` calls and every unconfirmed outward or destructive click. The dialog names the action and its target, says what happens, puts the danger button last, and closes on Escape. Enter activates its default button. The tiers are:
  - **Always confirm** (outward or destructive): merging a PR, posting or sending to Slack (templates, custom messages, channel or thread composer, "send now" on schedules), deleting anything (chats, Slack templates and schedules, quick notes forever, Empty Trash, workspace roots, Proxy-owner attachments), project Remove, End session, Clear Hermes memory, clearing a stored API key, every Make target that is not read-only (all except `help`, `status`, `url` and `logs`, including `android-publish`), proxy disconnect, VibeXP Wrap and Consolidate, and sending note comments to an agent.
  - **Agent launches** (Quick prompt, routine Run now, Flows Run, Run Skill, issue Implement, Reproduce and Refine, pinned-action Run, Task Dispatch): confirm only when the effective permission mode is Bypass or Auto, showing the skill or prompt, arguments, repo, engine and mode. Otherwise they start at once and show a toast reading "Started ‹title› — Open run · Cancel".
  - **Reversible actions** (Move to Trash, Unpin, Archive, toggling a schedule): no confirmation; an Undo toast stays for 8 seconds.
  - Acceptance: a source search finds no `window.confirm`. For each item in the "Always confirm" list, an end-to-end test with the API mocked asserts that no request is sent until the dialog is confirmed, and none is sent on Cancel or Escape. An agent launch in Plan mode sends its request at once and shows the toast. In Bypass mode it shows the dialog first.
- **FR-9 Permission mode visibility.** Every control that launches an agent shows the effective permission mode as a chip next to the button, in amber for Auto and red for Bypass. The mode labels are "Accept edits", "Auto", "Plan" and "Bypass permissions", and each has a one-line help text in the select. Settings › General shows a warning under the default-mode select while Bypass is selected, saying what it bypasses. The stored value and its server validation do not change.
  - Acceptance: with the default set to Bypass, the Home prompt, Run Skill, Flows, schedules, issue actions and pinned actions each show a red "Bypass permissions" chip. No label reads "YOLO".
- **FR-10 One status and count rule.** One shared rule maps a run to its display state and is used by every badge, counter, filter and title:
  - Live: queued, running, or interactive or handed off with activity working.
  - Needs you: waiting for input, or interactive or handed off with a pending question or activity blocked.
  - Done: completed. Failed: failed. Cancelled: cancelled, with its own color and icon, distinct from Done.
  - Counters and filters count with this rule. The Runs filter chips are Live, Needs you, Done, Failed, Cancelled and All, where All includes finished runs, and the sub-tab count equals the number in "All". A coordinator run shows one status, taking the monitor state when it has one, for example "Paused · session attached". A run in a final state shows its pending question greyed out with "Run ended", and its actions are limited to those valid in that state. Lists cut off by a fetch limit show "N+" (the issues badge) or "Showing N of M" with a link to the full list (Pulse cards, Slack channel chips, the free-model chain, Open Epics).
  - Acceptance: unit tests cover the rule for every combination of status and activity. With an interactive working run present, Home's "live" count is at least 1. With an interactive run that has a pending question, the Waiting banner and the Pulse "Waiting Runs" card both show it.
- **FR-11 URL state and real links.** The selected project and each page's view state are in the query string: Ask `sub` and `chat`; Flows `flow`; Projects `view` and `issue`; Runs `view` and `run`; PR Review `pr`, `view` and `file`; Notes `source`, `path`, `q` and `folder`; Quick Notes `note`; Settings `section`. A user action pushes a history entry; an automatic selection replaces the current one. Back steps back through view states, including detail→list on phones. Sidebar items, bottom-nav items and list rows that navigate are `<a href>` links whose plain click is handled in the app, so middle-click, ⌘-click and "copy link" work. Opening a URL whose PR, run, note or issue no longer exists shows that page's not-found state and does not auto-select something else.
  - The new keys are additive. Every link shape that works today keeps working: `?tab=…&run=`, `?tab=pr-review&project=&pr=`, `?tab=projects&project=`, `?tab=notes&path=`, the path forms `/runs/<id>` and the hash forms `#/runs/<id>` (the shapes the server's MCP tools and notifications generate). Link clicks and the existing deep-link parsing share one handler. One push-versus-replace rule replaces today's heuristic: a user action pushes, while first load and automatic selection replace.
  - Acceptance: an end-to-end test opens each legacy link shape above and lands on the same view as today. It also opens a deep link for each page's state, reloads, and asserts the same view. On a phone viewport, Back from a detail returns to the list without leaving the page. PR Review opened with no `pr` parameter selects nothing on desktop.
- **FR-12 One global project.** The global project switcher is the only project selection. Pages that had their own selector (Home prompt, Flows "Product", Tasks, Quick Notes filter, Run Skill target) show the global project as a read-only label with a "Change" link that opens the switcher, or offer an explicit "This project / All projects" scope toggle that never changes the global project (Pulse, Tasks, Quick Notes). Choosing a project in the Projects list sets the global project, and a toast confirms it. The project is in the URL (FR-11).
  - Acceptance: changing the scope toggle on Tasks or Pulse leaves the sidebar project unchanged. No page selector changes the global project without an explicit action and a toast.
- **FR-13 Empty, loading and error states.** Every list and search has three distinct states: loading (skeleton rows, with the previous selection kept), empty because there is no data (copy that says what the thing is, plus a primary action), and no match for a filter (`No results for "x"` plus a Clear button). Configuration problems get their own message only when the configuration is actually missing. Backend errors are shown in plain language with a Retry button, never as raw CLI text. The Unlock screen shows "Token rejected" when the token fails and keeps the typed value. Specific copy fixes are in the coverage rows.
  - Acceptance: an end-to-end test searches a nonsense string on Skills, Make, Notes (each source), Slack channels, Projects and Ask history and gets a "No results" state with Clear. A wrong token shows the inline error. The Slack channel search with no match returns an empty list, not a 502 (see API).
- **FR-14 Dates and numbers.** One formatter is used everywhere. Times under 7 days are relative ("5m ago", "3h ago", "Yesterday 18:29"). Older ones read "13 Dec 18:29", with the year added when it is not the current year. All use a 24-hour clock in the browser's time zone. Hovering, or long-pressing on touch, shows the full form, "13 Dec 2026, 18:29:07 (Asia/Dhaka)". Numbers use grouping separators. Durations read as "7 days" or "1h 30m". Run, job and task rows show a relative start time and a duration.
  - Acceptance: unit tests pin the formatter with a fixed clock. A source search finds no other date formatting (`toLocaleString`, `toLocaleDateString` or hand-built dates) in the web app.
- **FR-15 Forms.** Every input, select and textarea has a programmatic label, visible unless the context makes it obvious, and placeholders are examples, not labels. A required field is marked and validated inline: on submit, the first invalid field gets `aria-invalid`, an error under it and focus. A disabled submit button says why. Native `<select>`, checkbox and number controls are replaced by the shared Select, Switch and unit-aware number input. Each Settings control says whether it saves immediately or with the save bar, and the save bar stays visible while anything is unsaved.
  - Acceptance: axe-core reports no `label` or `select-name` violations on any tab with every modal open. Submitting New Schedule with an empty Name focuses the Name field and shows the error under it.
- **FR-16 Accessible names and roles.** Repeated controls carry their item in their name, for example "Run Day-End Reconcile now", "Select #6676", "Run /vibexp:help" and "Open message to #engineers in Slack". Tab bars use `tablist`, `tab` and `aria-selected` with arrow keys. Toggles and segmented controls use `aria-pressed` or `radiogroup`. Disclosure controls use `aria-expanded` and show a chevron. Usage bars are `progressbar` with a value and a label. Clickable rows are buttons or links that work by keyboard. Icon-only controls have an accessible name and a visible tooltip on desktop; on touch, either a long-press tooltip or a visible label.
  - Acceptance: axe-core reports no `button-name`, `link-name`, `aria-*` or `nested-interactive` violations on any tab. Quick Notes rows open with Enter and Space.
- **FR-17 Safe defaults for specific flows.**
  - The ⌘K drawer chips fill the input and focus it; they do not send.
  - New schedules start paused.
  - In the slash picker, Enter with no matching skill does nothing, and the picker says "No skill matches — Esc to type plain text".
  - Slack Send stays disabled while any `{{placeholder}}` is unfilled and lists the missing names. A "Send with placeholders anyway" checkbox enables it.
  - When a PR's checks are failing or pending, Merge (PR Review and Pulse) is a red-outline secondary button, and the merge dialog needs "Merge with N failing checks" ticked before Confirm is enabled.
  - On an existing Ask chat the engine is a static badge, and "New chat" offers Hermes or Claude.
  - The Slack channel and thread composer sends through the FR-8 dialog.
  - Acceptance: an end-to-end test checks each bullet with the API mocked: tapping a chip sends no request, a new schedule's toggle is off, Send stays disabled with `{{yesterday}}` present, Confirm stays disabled until the box is ticked, and clicking the other engine on an open chat keeps the chat open.
- **FR-18 Secrets on screen.**
  - When a bearer token is configured, the server replaces every occurrence of it in Make job output, raw or URL-encoded, with `••••••` plus its last 4 characters. For a token shorter than 16 characters, it uses `••••••` alone. This covers every path the output leaves by: the web routes, the MCP `job`/`jobs` tools and the diagnosis and "fix with agent" text. After a job has recorded its exit code, the server rewrites its log without the token, and logs left from before this change are swept once at daemon start. When no token is configured (local-only mode), output is unchanged. `make url` stays a read-only target with no confirmation, and its output is masked like every other job's.
  - Settings › Remote access shows the token masked, with Reveal and Copy buttons.
  - The Connect Android QR code is blurred until "Reveal" is pressed, and the warning sits above it in amber.
  - The Unlock screen has a visible label, a show/hide toggle, `autocomplete="current-password"` with a hidden username, and help that names `make url` and Connect Android.
  - The Hermes "search the vault" setting shows its cloud-exposure notice as a warning callout.
  - Acceptance: an API test runs a job that prints the token, raw and URL-encoded. It asserts that the job view, the MCP `job` tool and the diagnosis contain only the masked form, and that the log file no longer contains the token once the exit code is recorded. A job still running keeps its log unmodified but is masked on read. A pre-existing log containing the token is clean after a daemon restart. In the browser, Reveal shows the token and Copy puts it on the clipboard.
- **FR-19 Notes lists and search.**
  - Obsidian and Project lists always exclude dot-folders, on top of the excluded folders set in Settings. A folder filter lists the top-level folders. Rows show the file name first and the folder as a muted breadcrumb truncated from the start.
  - Meetings rows show the frontmatter `title` when it exists, otherwise the file name. Meetings are grouped by month.
  - The search field says what it searches ("Search file names"). On Obsidian, a "Search contents" toggle searches the existing vault semantic index and lists the matching notes, best first.
  - Search is debounced, shows a spinner and keeps the open document open.
  - Frontmatter renders as a collapsed "Properties" block. Code blocks get a language label, highlighting and a Copy button. Mermaid blocks get expand and copy-source.
  - The tip banner shows once and can be dismissed.
  - Content search returns one row per note: the vault search's chunk hits are grouped by file, ranked by each file's best hit, and limited to 50 notes. A row shows the best snippet. When the embedding service is down, search falls back to keyword (full-text) mode, as the vault search already does, and the list labels it "Keyword results".
  - Acceptance: `.stversions/` files never appear. With the vault index holding a note that contains "mermaid", searching "mermaid" with "Search contents" on lists that note at least once and lists no note twice. When the vault index is disabled or holds no notes, the toggle is disabled and names that reason.
- **FR-20 Blank quick notes.** A quick note that was never edited and still has an empty title and body is deleted permanently, not trashed, when the user selects another note, creates another, or leaves the page. A note with any content, or one ever edited, is never deleted this way, including when another device edited it in the meantime.
  - "Never edited" means the note's `updated_at` still equals its `created_at`, which creation sets to the same instant. Any later write, including append, checkbox, tag extraction, trash or promotion, changes `updated_at`, so the note is kept.
  - Acceptance: an API test shows the conditional delete removes a blank, never-edited note, together with its search entry and orphan assets, as the existing permanent delete does. It refuses with `409 {"error":"note not blank"}` once the note has content or any update. A second delete returns 404, which the web app treats as success. In the browser, New followed by selecting another note leaves no "Untitled note".
- **FR-21 Projects list.** The project list has a filter box. A project whose GitHub repository matches another project's shows a "Same repo as ‹name›" badge, and its Remove action stays the existing two-step remove. Remove moves into an overflow menu, apart from Rename and Pin. Each subtitle is `owner/repo`, falling back to the path. Nothing is merged automatically.
  - Acceptance: with two projects on the same repo, both show the badge, and typing in the filter narrows the list.
- **FR-22 Per-page polish.** Every finding listed under FR-22 in "Finding coverage" is fixed as its audit row recommends. Where a recommendation offers alternatives, the first one is used unless the coverage row names another.
  - Acceptance: each task's pull request shows, for each of its IDs, the audit's evidence re-checked at the audit's viewport (a screenshot or measurement) with the issue gone. The follow-up audit (FR-24) confirms them all.
- **FR-23 Regression guard.** The web app gains Vitest with Testing Library for unit and component tests, and Playwright with axe-core for end-to-end tests. They run against a mocked API at 390×844, 768×1024 and 1440×900, in both themes. `make test` runs them. The Playwright suite checks every tab for document- and pane-level horizontal overflow (FR-1), touch-target size (FR-3), axe serious or critical violations (FR-4, FR-6, FR-15, FR-16), and the flows in FR-7, FR-8, FR-11, FR-13 and FR-17. The same Playwright browsers replace the outdated agent-browser Chromium for these checks (G-36).
  - The tests run locally through `make test`, and before each pull request through local verification; there is no CI (decision 2026-12-13). `make setup` installs the Playwright browsers. See "Test harness" under Technical design.
  - Acceptance: `make test` runs the Rust tests, Vitest and Playwright on a clean checkout after `make setup`, and passes. Breaking any one of the checks above on purpose makes it fail.
- **FR-24 Close-out audit.** Once every other requirement is merged, the audit is re-run with the same method and viewports. It records the outcome of each of the 303 IDs as fixed, or not fixed with a reason, in a new dated audit file. It also exercises the areas the first audit left untouched, read-only, and files anything new as separate issues.
  - Acceptance: the re-audit file lists all 303 IDs, and none is "not fixed" without an open issue that links it.

### Finding coverage

Each audit ID appears once. A finding listed under a shared requirement is closed by that requirement; any extra, page-specific part of its recommendation is done in the same task.

| FR | Finding IDs |
|---|---|
| FR-1 | G-37, G-38, A-57, A-64, A-65, A-68, B-01, B-02, B-25, B-26, B-46, B-62, B-69, C-21, C-28, C-31, D-14, D-24, D-30, D-41, D-63 |
| FR-2 | G-04, G-06, G-07, G-08, A-42, A-66, A-72, B-22, B-60, C-18, C-20, C-45, C-53, D-09, D-36, D-40, D-65 |
| FR-3 | G-05, A-23, A-33, A-56, A-67, B-06, B-37, B-59, C-54, D-02, D-05, D-26, D-42, D-66 |
| FR-4 | G-19, G-20, A-10, A-71, B-23, B-65, B-70, C-25, C-55, C-56, D-10, D-61 |
| FR-5 | G-34 |
| FR-6 | G-14, G-15, G-17, G-21, G-33, A-32, A-69, A-70, B-07, B-68, B-71, B-72, C-36, C-52, C-57, D-32, D-64 |
| FR-7 | G-09, G-10, A-52, B-05, B-50, C-04, C-05, C-06, C-24, C-49, C-58 |
| FR-8 | G-22, A-21, A-26, A-40, A-58, B-13, B-15, B-33, B-43, B-61, C-01, C-48, D-07, D-31, D-43, D-57 |
| FR-9 | A-11, A-15, B-49, D-56 |
| FR-10 | A-01, A-02, A-04, A-28, B-14, B-16, B-27, B-28, B-29, B-32, B-39, B-44, C-17, D-44 |
| FR-11 | G-16, G-18, A-36, A-59, B-20, B-38, C-22, D-13, D-35, D-62 |
| FR-12 | A-16, A-62, B-21, C-38 |
| FR-13 | G-01, G-12, B-08, B-17, B-53, B-63, C-03, C-29, C-35, C-37, C-39, D-03, D-17, D-18, D-21 |
| FR-14 | A-19, A-41, B-30, B-31, B-41, B-66, C-14, C-44, D-54, D-55 |
| FR-15 | G-02, A-14, A-24, A-43, A-63, B-04, B-51, B-67, C-07, C-09, C-10, C-40, D-39, D-46, D-47, D-49, D-51 |
| FR-16 | A-08, A-17, A-20, A-37, A-47, A-49, B-03, B-56, C-16, C-30, C-34, C-46, D-01, D-11, D-12, G-23 |
| FR-17 | A-03, A-12, A-25, A-35, A-51, C-02, C-08, C-23 |
| FR-18 | G-03, G-26, B-64, D-52, D-58 |
| FR-19 | D-15, D-16, D-19, D-20, D-22, D-23, D-27, D-28, D-29, D-33, D-34, D-38 |
| FR-20 | D-04 |
| FR-21 | B-24 |
| FR-22 | G-11, G-13, G-24, G-25, G-27, G-28, G-32, G-35, A-05, A-06, A-07, A-09, A-13, A-18, A-22, A-27, A-29, A-30, A-31, A-34, A-38, A-39, A-44, A-45, A-46, A-48, A-50, A-53, A-54, A-55, A-60, A-61, B-09, B-10, B-11, B-12, B-18, B-19, B-34, B-35, B-36, B-40, B-42, B-45, B-47, B-52, B-54, B-55, B-57, B-58, C-11, C-12, C-13, C-15, C-19, C-26, C-27, C-32, C-33, C-41, C-42, C-43, C-47, C-50, C-51, D-06, D-08, D-25, D-37, D-45, D-48, D-50, D-53, D-59, D-60 |
| FR-23 | G-36 |
| FR-24 | B-48, C-59 |

Notes on rows whose recommendation offered alternatives, or that a decision changed:
- A-29 (Quick Slack cards): the preview is rendered as formatted Slack text with unresolved placeholders shown as named chips. The card's action reads "Send to ‹target›…" and opens the FR-8 flow.
- A-39 (Ask history): search and Today, Yesterday, This week and Older groups. A chat whose first message is an error gets the title "Untitled chat".
- A-46 (Ask activity): clients are grouped as "External" and "Front door" and shown with their chat title. There is a status filter, and each row links to its chat.
- A-54 (shortcuts): ⌘J means Quick Note everywhere. Chat history inside the drawer moves to ⌘⇧J. A "?" key opens one shortcuts help listing every shortcut.
- B-11, B-12 (issue rows): board status uses Title-case neutral chips and GitHub labels use outlined chips, in one fixed row layout. Implement is indigo and needs-prep actions are amber, explained in a legend.
- B-19: one "Start release" label for both entry points.
- C-12: indigo is the only primary button color. Green is kept only for a final outward Send.
- C-50 (VibeXP feed): a scope label plus a "This project / All" toggle, as in FR-12.
- D-25 (Notes toolbar): "+ tsk" becomes "Add to tsk" and "Create task" becomes "Create GitHub issue". The less-used actions move into a "More" menu.
- D-59: Android updates get their own "App updates" section in Settings, with a "Check now" button. Installing stays on the device; the section only shows status.
- D-60: Diagnostics shows each CLI's version only, a one-line description and a Re-check button. The sidebar "Local CLIs" chips are removed in favour of a link to Diagnostics.
- G-35: Shiki is limited to the languages the app renders (the existing language set as found in notes, diffs and transcripts) and loaded on demand; the shell is the only eager chunk.

## Edge cases

- **Concurrency.** The blank-note delete (FR-20) is conditional on the server, so a note edited on another device after this device saw it blank is kept (409). The confirmation dialog disables its confirm button after the first press, so a double-click sends one request. Undo toasts cancel the pending reversible action; if the request was already sent, Undo sends the inverse (Restore, Pin) instead.
- **Empty states.** Each list has the three states of FR-13. Pulse cards with 0 items collapse to one line on phones (A-09).
- **Limits reached.** Truncated lists say so ("50+", "Showing 6 of 16") and link to the full list (FR-10).
- **Stale deep links.** A URL naming a deleted run, PR, note, issue or chat shows a not-found state for that item and selects nothing else (FR-11). An unknown `tab` falls back to Home, as it does today.
- **Theme before load.** The stored theme is applied before first paint. If storage is unavailable (private mode), the app follows System.
- **Storage.** Theme and sidebar state live in browser storage per device; losing it only resets them to defaults.
- **Access and data isolation.** Single-user app; nothing new is exposed. The token reveal (FR-18) uses the existing authenticated connection-info response, which already returns the token to authenticated clients. Nothing about the token reaches an unauthenticated client. Masked Make output never contains the full token.
- **Existing data.** No schema migration. Make job logs written before this change are scrubbed the next time they are read. Existing schedules keep their enabled state; only new ones default to paused. The stored default permission mode is untouched. Blank quick notes that already exist are not swept; only notes created after the change and left blank are deleted.

## Technical design

### Data

- **Not affected:** SQLite schema (`server/migrations` 0001–0018). No new tables or columns.
- **Browser storage (per device):** the theme choice (`dark`, `light` or `system`), the sidebar collapsed flag, and the dismissed Notes tip. Classification: internal. Safe to lose.
- **Make job logs** (files under the daemon state directory, one `output.log` per job): the bearer token is scrubbed in place once a job has ended (FR-18). The file stays readable only by the user, as today.

### API

Changes are backward-compatible: new optional query parameters and new optional response fields, plus one changed error. The native Android app and MCP clients keep working unchanged.

- `GET /api/slack/search?kind=channels&q=` — when the CLI exits 0 with empty or non-JSON output, the response is `200 []` instead of `502`. A CLI that exits non-zero, times out or reports it is not signed in stays `502`, with a plain-language `error`. MCP Slack tools that call the same search get the same behaviour. Tests cover both the empty result and a silent crash with a non-zero exit (FR-13, C-03).
- `GET /api/make/jobs`, `GET /api/make/jobs/{id}`, `GET /api/make/jobs/{id}/diagnosis` — `output`, and any text passed on to diagnosis or "fix with agent", has every occurrence of the configured bearer token replaced by `wb_…‹last4›` (FR-18).
- `GET /api/notes/tree` — dot-folders are always excluded. New optional `folder` (a path relative to the source root) limits results to that subtree. New optional `scope=content` (Obsidian only) answers `q` from the vault semantic index and returns the matching files in rank order; it returns `409 {error:"vault index unavailable"}` when the index is off or empty. Meeting entries gain an optional `title` taken from frontmatter. New optional response field `folders` lists the top-level folders, for the filter (FR-19).
- `DELETE /api/quick-notes/{id}?if_blank=true` — deletes permanently only if the note's title and body are empty and it has never been updated since it was created; otherwise `409`. Without the parameter, behaviour is unchanged (FR-20).
- `GET /api/projects/{id}/issues` — adds the response header `X-Result-Truncated: true` when any repository hit the per-repository fetch cap (50 today). The body is unchanged. The header is added by the HTTP route only; the MCP tools that call the same handler keep their current result (FR-10, B-14).
- `GET /api/mcp/calls` — new optional `status` filter (`ok`, `error` or `pending`) (A-46).
- `GET /api/projects` (the existing list) — new optional field `duplicate_of`, the id of the earliest-created other project with the same primary GitHub repository. A project's primary repository is its own git remote's `owner/name`, lower-cased and without `.git`. Projects with no GitHub remote never match. The MCP `projects_list` tool gets the same field (FR-21).
- Everything else the web app calls is unchanged. Schedule creation already accepts `enabled`, and the web app now sends `false` by default (FR-17).

### Backend

- **Slack search:** the CLI wrapper treats "no JSON" output for a search as an empty result; other failures keep their error (C-03).
- **Make output masking:** masking is done where a job is loaded with its output, which is the single point that the web routes, the MCP tools and diagnosis all read through. A log is rewritten only after the job's exit code is recorded, by writing a scrubbed copy and renaming it over the original, so a descendant still appending cannot corrupt it. Jobs reported as `lost` (no exit code) are masked on read only. A one-time sweep at daemon start scrubs logs from earlier jobs. A rewrite that fails is logged and retried at the next read or start; reads are masked either way.
- **Notes tree:** dot-folder exclusion, the `folder` filter, frontmatter `title` for meetings, and `scope=content` backed by the existing vault-RAG search, grouped by file.
- **Quick notes:** the conditional delete is a single statement guarded on blank content and an unchanged update time, so it cannot race an edit.
- **Projects:** `duplicate_of` is computed when listing, from each project's resolved GitHub repository.
- **MCP calls:** a status filter in the list query.
- Concurrency and failure: no new background work. The log scrub is idempotent, since rewriting an already-masked file changes nothing.

### Frontend

Shared building blocks, built first:

1. **Design tokens and themes (FR-4, FR-5):** first, the Tailwind v4 theme remaps the zinc and accent palette for each theme from one stylesheet, so the whole app renders correctly in light mode in one change. Then semantic tokens (surface, raised, border, text, text-muted, accent, danger, warning, success) are introduced, and each page moves to them as its task touches it. The lint blocks new raw palette classes on pages that have been migrated. Also a named type scale with a 12px floor, and an inline script in the page head that applies the stored or system theme before first paint.
2. **Shell (FR-1, FR-2, FR-6):** the icon rail below 1024px and a collapsible sidebar above it, the phone "More" sheet, the skip link, landmark names, and per-page `document.title`.
3. **Dialog primitive (FR-7):** used by every overlay. The current overlays to migrate: the mobile drawer, Command Palette, Project switcher, Needs Attention drawer, ⌘K Front-door drawer, Ask chat switcher, Connect Android, Issue drawer, Run Skill, New/Edit Schedule, Send Slack and Compose, Slack template editor, Slack schedule modal, Slack recipient picker, PR Merge dialog, PR Review popover, PR Run-agent menu, PR shortcuts help, Coordinator controls, End-done modal, Quick Capture, the VibeXP memory drawer, and the Select and SearchableSelect dropdowns (for Escape order).
4. **ConfirmDialog and toasts (FR-8):** confirm, info and Undo toasts with a single queue.
5. **Status rule, formatter and URL state (FR-10, FR-11, FR-14):** one run-display-state rule, one date and number formatter, and one URL-state layer that extends today's tab, run and note sync with per-page keys and the push-versus-replace rule.
6. **Controls (FR-3, FR-15, FR-16):** Switch, a labelled field wrapper, a unit-aware number input, Tabs, a segmented control with `aria-pressed`, Tooltip (long-press on touch) and Skeleton.

Then each page adopts them and fixes its own coverage rows. Every list states its loading, empty, no-match and error states (FR-13).

### Test harness

- Vitest with Testing Library and jsdom runs unit and component tests. Playwright with `@axe-core/playwright` runs end-to-end tests against `vite preview` of the production build.
- The API is mocked in the browser by intercepting every `/api/**` request with per-page fixtures. SSE and streamed responses are served from fixture event lists. The bearer token is seeded into browser storage, matching how the app stores it. The service worker is not registered under test.
- The suite runs the three viewports × two themes. A smoke project (one theme, all tabs) runs by default, and the full matrix runs with `make test-full`, so `make test` stays fast enough to run before each pull request.
- `make test` runs `cargo test`, then the web build, Vitest and the Playwright smoke project. `make setup` installs the Playwright Chromium. This needs Node 20 or later, which `make setup` already requires.
- The FR-5 no-flash check reads the background color of the first painted frame, not a visual screenshot diff.

### Realtime and other components

- The existing SSE run transcripts and polling are unchanged. The status rule (FR-10) reads the same run fields the badge reads today. Grouping in the run transcript stays stable once rendered (B-47): a group that has rendered is not regrouped by later events.
- No other service writes the affected data. The native Android app does not use the web UI.

### Scale and load

Local single-user app. Measured volumes: about 100 runs, 100 Ask chats, 133 MCP calls listed (capped at 200), 68 meetings, 539 indexed vault notes and 32 projects. No change in request rates. Meetings grouping (D-38) and the Ask history groups render the whole list; virtualization is not needed at 10× these numbers (assumption: under 1,000 rows). Content search reuses the vault-RAG query, so its cost is unchanged.

### Failure and recovery

- Content search: when the index is unavailable, the toggle is disabled with the reason, and file-name search still works.
- Every mutation from a confirmation dialog shows the server's error in the dialog and stays open for Retry. Nothing is retried automatically.
- Undo toasts: if the inverse request fails, the toast turns into an error with Retry.
- Log scrub failure: masked on read regardless, and logged at warn level with the job id (never the token).

### Non-functional

- WCAG 2.1 AA in both themes (org default).
- First load: the shell chunk only. Mermaid, ELK, Shiki and xterm load on demand (G-35). Acceptance for G-35: on a cold load of Home, the network log shows no Mermaid, ELK, xterm or Shiki-language chunk, and the main chunk is no larger than today's 915 KB. The theme applies before first paint (no flash).
- Works in current Chrome, Safari (iOS PWA) and Firefox. Respects `prefers-reduced-motion`, as today.

### Threats and mitigations

- **Bearer token exposure:** the token is printed in the Make output, shown in the QR code, and becomes revealable in Settings. Mitigations: masking on the server and scrubbing the log (FR-18), the QR blurred until revealed, Reveal and Copy only for an authenticated session, and never logging the token.
- **Accidental outward actions:** the tiered confirmation policy (FR-8), FR-9 and FR-17. These are client-side guards against mis-clicks: an authenticated API client can still call the endpoints directly. Actions agents request through MCP keep their server-enforced confirmation, which is unchanged.
- **Cloud exposure of vault excerpts through Hermes:** the setting stays as it is and the notice is shown as a warning (FR-18).

### Testing

| Requirement | Test |
|---|---|
| FR-1, FR-2, FR-3 | Playwright: every tab at 390, 768 and 1440 — overflow, pane width and hit-area checks |
| FR-4, FR-6, FR-15, FR-16 | Playwright + axe-core: every tab, both themes, with each modal open; a source check for text under 12px |
| FR-5 | Playwright: system-light with no stored choice, switch and reload, no dark frame (screenshot of the first frame) |
| FR-7 | Vitest + Testing Library on the primitive; Playwright over every listed overlay |
| FR-8, FR-17 | Playwright with the API mocked: no request before Confirm; none on Cancel or Escape; Plan versus Bypass launch |
| FR-9 | Playwright: the mode chip shows on every launch surface |
| FR-10, FR-14 | Vitest: the status rule over every status and activity; the formatter with a fixed clock |
| FR-11, FR-12 | Playwright: deep link, reload and Back per page; the scope toggle leaves the global project unchanged |
| FR-13 | Playwright: a nonsense search on each list; a wrong token on Unlock |
| FR-18, FR-19, FR-20, FR-21 + API changes | Rust API tests in the existing `cargo test` suite (Slack empty search, masking and scrub, notes tree parameters, conditional delete with 409, `duplicate_of`, the calls status filter, the truncation header) |
| FR-22 | Each task's own check against its audit evidence; confirmed in FR-24 |
| FR-24 | Manual re-audit with agent-browser |

## Rollout and cost

- Everyone (the single owner) at once. Each pull request ships when merged; there is no feature flag. Rollback is reverting the pull request.
- Order: the shared building blocks (Frontend 1–6) and the API changes first, then pages in parallel, with FR-24 last.
- No provider cost. Content search uses the local vault index.
- Operations: after upgrading, run `make test` once to install the Playwright browsers (through `make setup`).
- Watch after release: the browser console for errors, and the Ask and Make pages on the phone.

## Success metrics

- The FR-24 re-audit: 303 of 303 IDs fixed, or each one left open has its own issue.
- Zero axe serious or critical violations and zero overflow failures in the Playwright suite at three widths and in both themes.

## Epics

- **E1 Web UX audit fixes** — covers FR-1 to FR-24. Issue: #1

## Decisions

- 2026-12-13 Run this PRD with `main` as the base branch and this repository as its own Documentation Repo (monorepo); there is no `staging` branch. This goes against the workflow's staging rule. Decided by: Masnun Siam, "Proceed on main".
- 2026-12-13 One PRD and one epic for all 303 findings, with tasks grouped by root cause and page — simplest board, and it stays under GitHub's 100-sub-issue limit. Decided by: Masnun Siam, "1 PRD, 1 epic (Recommended)".
- 2026-12-13 Tiered confirmations: outward or destructive actions always confirm; agent launches confirm only in Bypass or Auto mode, otherwise they start with a toast; reversible actions get Undo. This balances safety against friction on the most common action (FR-8). Decided by: Masnun Siam, "Tiered (Recommended)".
- 2026-12-13 Keep the stored default permission mode (Bypass) but make the mode visible on every launch surface, and rename "YOLO" to "Bypass permissions". It is the owner's own setting, and no behaviour changes that the owner did not choose (FR-9). Decided by: Masnun Siam, "Keep, but make visible (Recommended)".
- 2026-12-13 Add Vitest with Testing Library, and Playwright with axe-core, to the web app, run by `make test` — the web app has no tests, and viewport and accessibility regressions are the main risk (FR-23). Decided by: Masnun Siam, "Vitest + Playwright (Recommended)".
- 2026-12-13 Stack facts used in this design: Rust with axum, Tokio and sqlx on SQLite (`server/Cargo.toml`, `server/migrations`); React 19, Vite 6, Tailwind CSS v4, TanStack Query 5, Shiki 3, Mermaid 12 and xterm 5 (`web/package.json`); Node 20 or later (`scripts/setup.sh`); no CI (`.github/` is absent); `make test` runs `cargo test` and `npm run build` (`Makefile`). Decided by: Claude (verified in code), recorded for review.
- 2026-12-13 Move to the token system by remapping the palette first, then semantic tokens page by page, with a lint — the light theme ships in one change and the migration is incremental. Decided by: Masnun Siam, "Remap first, then semantic (Recommended)".
- 2026-12-13 Run the new test suites locally through `make test` only; add no CI, matching how the Rust tests run today. Decided by: Masnun Siam, "Local `make test` only (Recommended)".
- 2026-12-13 Technical choices made after the design review: mask Make output at the single point where it is loaded; scrub logs by writing a copy and renaming it, after the exit code is recorded; the truncation signal is an HTTP-only header; content search groups hits by note; all legacy link shapes keep working. Decided by: Claude, after the challenger review; open for the owner to change in review.
- 2026-12-13 Tablet layout: an icon rail below 1024px and list→detail with Back below 1024px on master/detail pages — this fixes all 5 Criticals with the pattern phones already use (FR-1). Decided by: Masnun Siam, "Icon rail + list→detail (Recommended)".
- 2026-12-13 Build a full light theme (G-34), not just a note that the app is dark only (FR-5). Decided by: Masnun Siam, "Yes, full light theme".
- 2026-12-13 Theme options are Dark, Light and System, defaulting to System and stored per device — phone and desktop can differ, and no server change is needed. Decided by: Masnun Siam, "System, per device (Recommended)".
- 2026-12-13 Notes search: label the scope as file names, and add a "Search contents" toggle on Obsidian backed by the existing vault semantic index, reusing the existing backend (FR-19). Decided by: Masnun Siam, "Label scope + full-text toggle (Recommended)".
- 2026-12-13 Priority high; ship each pull request when merged, with no feature flag, because there are 5 Criticals and safety issues in a single-user app with no flag system. Decided by: Masnun Siam, "High, ship as merged (Recommended)".
- 2026-12-13 Mask the bearer token on the server in all Make job output, and scrub stored logs, so that nothing secret persists in job history (FR-18). Decided by: Masnun Siam, "Mask server-side (Recommended)".
- 2026-12-13 Delete never-edited blank quick notes permanently when the user leaves them (FR-20). Decided by: Masnun Siam, "Auto-delete on leave (Recommended)".
- 2026-12-13 The Ask engine is read-only on existing chats, and "New chat" offers the engine — no surprise navigation (FR-17). Decided by: Masnun Siam, "Read-only on existing chats (Recommended)".
- 2026-12-13 One global project; page scopes are explicit toggles that never change it (FR-12). Decided by: Masnun Siam, "One global project (Recommended)".
- 2026-12-13 Dates are relative under 7 days, absolute after that, on a 24-hour clock in the browser's time zone, with the full form on hover (FR-14). Decided by: Masnun Siam, "Relative + absolute (Recommended)".
- 2026-12-13 Duplicate projects are flagged with a badge, never merged automatically (FR-21). Decided by: Masnun Siam, "Flag, don't merge (Recommended)".
- 2026-12-13 Note lists: always hide dot-folders, add a folder filter, and show the frontmatter title for meetings; no per-item hide (FR-19). Decided by: Masnun Siam, "Hide dot-folders + folder filter (Recommended)".
- 2026-12-13 The ⌘K chips fill the input and the user sends — no accidental quota use (FR-17). Decided by: Masnun Siam, "Prefill, user sends (Recommended)".
- 2026-12-13 New schedules start paused (FR-17). Decided by: Masnun Siam, "Paused by default (Recommended)".
- 2026-12-13 Slack Send is blocked while placeholders are unfilled, with an explicit override checkbox (FR-17). Decided by: Masnun Siam, "Block until filled (Recommended)".
- 2026-12-13 With failing or pending checks, Merge becomes a red-outline secondary button that needs a "merge anyway" tick, in PR Review and Pulse (FR-17). Decided by: Masnun Siam, "Outline button + 'merge anyway' (Recommended)".

## Open questions

None.

## Related

- Source: [`docs/ux-audit-2026-12-13.md`](../../ux-audit-2026-12-13.md) (303 findings, 2026-12-13).
- Business docs: none exist yet; see "Journeys served".

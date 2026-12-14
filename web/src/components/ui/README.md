# Design system (`components/ui`, `lib/`)

Shared tokens, primitives and helpers from issue #5 (epic #1, PRD `docs/prds/web/ux-audit-fixes.md`). Pages adopt them as their own tasks touch them.

## Theme and tokens

| What | Where | Use |
| :--- | :--- | :--- |
| Theme choice (Dark / Light / System, `wb.theme`) | `lib/theme.ts` | `useThemeChoice()` → `[choice, setChoice]`, `useResolvedTheme()`, `getThemeChoice`/`setThemeChoice` |
| Pre-paint | `index.html` `#theme-boot` script + `<style>` | sets `data-theme`, `color-scheme`, both `<meta>`s before the bundle loads; `theme.test.ts` keeps it equal to `theme.ts` |
| Palette remap | `index.css` | `:root[data-theme="light"]` redefines the zinc and accent steps, so existing `zinc-*` classes work in both themes with no page edit; ratios asserted in `lib/palette.test.ts` |
| Semantic colours | `index.css` `@theme` | `surface`, `raised`, `line`, `fg`, `fg-muted`, `accent`, `danger`, `warning`, `success` (`bg-surface`, `text-fg-muted`, `border-line`…) |
| Type scale | `index.css` `@theme` | `text-hint` (11px, `<kbd>` only), `text-caption` (12px, the smallest for any other text), `text-body` (14px) |
| Touch target | `index.css` `@utility hit-target` | 32×32, 44×44 under `(max-width: 767px), (pointer: coarse)` |
| Control height | `index.css` `@utility control` | Every single-line control (button, text input, select trigger, segmented control, toolbar link): a fixed 32px, 44px on touch, so a row of controls always lines up. Don't add `py-*`/`h-*`/`min-h-*` to it — `check-styles.mjs` fails on that. `hit-target` stays for icon-only and inline targets |
| Prompt-box action | `index.css` `@utility control-lg` | The button beside a multi-line prompt box (Launch, Send, Reply): a fixed 44px, the box's resting height (`min-h-11`), so the pair lines up |
| Focus ring | `index.css` base layer | 2px `accent` outline, 2px offset, on every `:focus-visible` without its own override |

Put `// @ui-tokens` on the first line of a file to opt in to the style lint (`web/scripts/check-styles.mjs`, run by `make test`): no raw palette classes, nothing under 12px (except `<kbd>`), no `window.confirm`, no `toLocale*` / `Intl.DateTimeFormat`. Every file in `components/ui/` opts in.

## Primitives

| Need | Use |
| :--- | :--- |
| Modal, drawer or phone sheet | `Dialog` (`variant`, `initialFocusRef`, `viewKey`, `footer`): focus in and trapped, background `inert`, innermost Escape, focus return |
| A popover, menu or tooltip in the Escape order | `useDialogLayer(open, { onEscape, modal: false })`; mark portaled panels `data-layer-popover` so a `Dialog` leaves them usable. The hook only orders Escape: inert and the focus trap come from `Dialog`, which ref-counts inert so nested dialogs can close in any order |
| Overflow menu | `Menu` |
| Confirm an action | `useConfirm()(opts)` from `lib/confirm.tsx`: one queued dialog, error + Retry, `danger`, `requireTick` |
| Toast, Undo, error with Retry | `useToast()` from `lib/toast.tsx`: `info`, `error`, `undo` |
| Launch an agent | `useAgentLaunch()` from `lib/agentLaunch.tsx`: confirms Bypass/Auto, otherwise starts with a "Started" toast (Open run · Cancel) |
| Permission mode | `PERMISSION_MODES` (`lib/permissionMode.ts`), `PermissionModeChip`, `PermissionModeSelect` |
| Run state | `runDisplayState()`, `RUN_FILTERS` (`lib/runDisplayState.ts`); `StatusBadge` renders from it |
| Times, durations, numbers | `formatTime`, `formatFullTime`, `formatDuration`, `formatLongDate`, `formatNumber` (`lib/format.ts`), `<Time value>` |
| Code highlighting | `highlightCode(code, lang, theme)` from `lib/shiki.ts`, the only Shiki import |
| Controls | `Switch`, `Field`, `NumberInput`, `TagInput` (chips; Enter/comma add, paste splits, `max` counter), `Tabs`, `SegmentedControl`, `Tooltip`, `IconButton` (label required) |
| List states | `ListSkeleton`, `Skeleton` (`Skeleton.tsx`); `EmptyState`, `NoResults`, `ErrorState` (`ListState.tsx`) |

Heavy libraries load on demand: `PtyTerminal` is a wrapper that imports `PtyTerminalImpl` (xterm) on first mount, Mermaid loads when a diagram renders, Shiki grammars when a file of that language is highlighted. `e2e/lazy-chunks.spec.ts` fails if any of them reaches the cold load of Home or the entry chunk grows past 915,364 bytes.

## App shell and URL state (#6)

| Need | Use |
| :--- | :--- |
| Read or set a view key in the URL | `useUrlParam(key)` → `[value, set]` (`lib/urlState.ts`); `set(v)` pushes (a user action), `set(v, { push: false })` replaces (an automatic pick). Page keys are scoped by the page's `<TabScope>` (the shell wraps every page); a hidden page reads and writes its own in-memory copy and never touches history. Keys per tab: `TAB_KEYS` |
| Open a tab or view | `navigate(tab, params?)` (no `params`: the tab's last selection comes back); `closeView(key)` for Back/"Back to list" (steps back when the layer pushed the entry); `hrefFor(tab, params?)` |
| An in-app link | `AppLink` (`<a href>`; plain click in-app, middle/cmd-click a new tab). Parsing is `parseDeepLink` (`lib/deepLink.ts`), the only parser |
| The global project | `useGlobalProject()` (`ProjectScope.tsx`): `{ project, projectId, setProjectId(id, { toast }), openSwitcher }`, kept in `?project=`; `ProjectLabel`, `ProjectScopeToggle` |
| Master/detail page | `ListDetail` (one pane below 1024px with Back, side by side from 1024px, `collapsible={{ key }}`), `CollapsiblePane` for inner panes, `DetailNotFound` for a stale URL id |
| The page title and its `h1` | `PageHeader` (renders the only `h1`, calls `usePageTitle`); the shell builds `document.title` as "(N) ‹Page› · ‹project› — Workbench" and shows a fallback `h1` until the page has its own |
| Section list | `NAV_ITEMS`, `BOTTOM_TABS` (`lib/navItems.ts`): sidebar, rail, More sheet and palette |
| Breakpoint in JS | `useMediaQuery(query)` (`lib/useMediaQuery.ts`) |
| Screen-reader-only text | `visually-hidden` (keeps its width; Tailwind's 1px `sr-only` trips the e2e overflow check) |

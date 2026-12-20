# Multi-host runs

Status: approved 2026-12-19 (design interview). Implement directly from this spec.

Workbench stays **one hub** (UI, DB, Slack, mail, MCP). Other machines are **hc machines**
(`hc machine add <ssh-target>`). A run can be launched on any connected, healthy machine where
its project exists. There is no Workbench node daemon: hc is the remote layer (SSH transport,
remote terminals that outlive everything, attach/send/keys, `hc exec`, `hc file`).

The hub can be this Mac (primary target) or a Linux box (Debian first) — see "Linux hub".

## Verified hc facts (hc 0.1.23)

| Need | hc command | Notes |
|---|---|---|
| list machines | `hc machine ls --json` | `{"machines":[{"id","name","host","target","state":"connected",…}]}` — `id` is stable, `name` can be renamed |
| launch | `hc run --bg --no-parent --outlive-parent --on <name> --label … --cwd <remote path> --json --name … -- argv` | returns `{"address":"homelab/t3",…}` |
| list terminals | `hc ls --json` (one call, local + remote) | remote addresses are `<machine>/tN`; response also has `"machines":[{"name","state"}]`; `--label` filters work on remote terminals |
| attach / send / keys / kill / rm / interrupt | same commands with `<machine>/tN` | existing `PtyManager` code works unchanged on remote addresses |
| run a program | `hc exec --on <name> [--cwd P] [--timeout S] -- argv` | no shell — use `-- sh -c '…'`; prints exactly what it wrote; exit code passes through |
| write a file | `… \| hc file write --on <name> <abs path>` | makes missing folders; file is created 0664 → `chmod` after via `hc exec` |
| read a file | `hc file read --on <name> <path> [--offset L --limit N]` | line-based; for byte offsets use `hc exec -- tail -c +N` |

Existing machine: `homelab` (Debian 13 x86_64, `/home/siam`, has `hc` + `git`, no `claude`/`gh` yet).

## Scope (v1)

In: launching/resuming/attaching agent runs on remote machines, live activity, Pretty view for
Claude, idle nudge / auto-end / send / interrupt (free via hc addresses), remote project
discovery, machine health, per-machine parallel limits, UI + MCP + Android badge.

Out (stay hub-local, later features): git panel/actions, Make, PR actions, coordinator, worktree
creation, provisioning tools/skills on a machine, a UI for adding machines (use `hc machine add`).

## Data model — migration `0031_hosts.sql`

```sql
CREATE TABLE hosts (
  id TEXT PRIMARY KEY,              -- hc machine id
  name TEXT NOT NULL,               -- last seen hc name (used for --on / addresses)
  enabled INTEGER NOT NULL DEFAULT 1,
  workspace_roots_json TEXT NOT NULL DEFAULT '[]',  -- absolute remote paths
  max_parallel INTEGER NOT NULL DEFAULT 2,
  default_engine TEXT,
  home TEXT,                        -- remote $HOME, cached from health check
  os TEXT,                          -- `uname -s`
  health_json TEXT,                 -- last HostHealth
  last_seen_at TEXT,
  last_scanned_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE project_locations (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,               -- canonical remote path (`realpath`)
  last_scanned_at TEXT NOT NULL,
  PRIMARY KEY (project_id, host_id)
);
ALTER TABLE runs ADD COLUMN host_id TEXT;            -- NULL = local (hub)
ALTER TABLE projects ADD COLUMN default_host_id TEXT; -- NULL = local; last used machine
```

- `NULL` host everywhere means the hub itself. The local checkout stays in `projects.path`
  (unchanged, still UNIQUE). A project that exists **only** remotely gets a `projects` row whose
  `path` is a synthetic, unique `hc://<host_id><remote path>` and `discovered_auto = 1`;
  `prune_removed_projects` and every local-path consumer (git status, make, summary, mentions on
  local) must skip `hc://` paths. Helper: `projects::is_remote_only(&ProjectRecord)`.
- Matching across machines (scan): normalized `github_repo` (existing `duplicate_map`
  normalization) first; projects without a remote match on folder name **and** kind.
- `runs.repo_path` keeps the path **on the run's machine** (remote path for remote runs).
- `hosts` rows are upserted from `hc machine ls` (name refreshed). Machines removed from hc are
  kept but shown as "removed" and are not launchable. Settings key `max_parallel` remains the hub's
  own limit.

Rust: `HostRecord` and `ProjectLocation` in `models.rs`; `RunRecord.host_id: Option<String>`
(`#[sqlx(default)]`); `ProjectRecord.default_host_id`. Serialize run responses with `host_id` and
a resolved `host_name` (null = local) so web/Android/MCP can badge without extra calls.

## `services/hosts.rs` (new)

- `sync_machines(pool) -> Vec<HostRecord>`: `hc machine ls --json`, upsert rows, return all with
  live `state`.
- `HostHealth { state, reachable, home, os, tools: {claude,gh,git,opencode,agy,qwen,hc: bool},
  claude_logged_in: bool, skills_dir: bool, checked_at }` from one
  `hc exec --on <name> --timeout 20 -- sh -c '…'` that prints `KEY=VALUE` lines
  (`HOME`, `uname -s`, `command -v` per tool, `test -f ~/.claude/.credentials.json || test -n "$ANTHROPIC_API_KEY"`,
  `test -d ~/.claude/skills -o -d ~/.claude/plugins`). Stored in `hosts.health_json`, `home`, `os`.
- `check_launchable(host, engine) -> Result<(), String>`: enabled, connected, engine binary
  present, and for claude `claude_logged_in`. The error string is the greyed-out reason in the
  picker and the 4xx message from `create_run`.
- Health refresh: on Settings/Machines open, on picker open (if older than 60s), on machine
  connect transition, and on demand. Background loop every 60s only refreshes `state` from
  `hc machine ls` (cheap, no exec).
- `remote_exec(name, cwd, argv, timeout)`, `remote_write(name, path, bytes, mode)` (write + chmod),
  `remote_read_bytes_from(name, path, offset, max)` (`tail -c +{offset+1} path | head -c max`).
  All go through one module so tests can stub hc (`WORKBENCH_HC_BIN` override, also honored by
  `PtyManager::hc_bin`).

## Launch path

`CreateRunRequest` (and MCP `run_start`, `dispatch`, schedules, pinned actions, tsk launches) gets
optional `host: Option<String>` — host id, hc name, or `"local"`.

Resolution in `routes::runs::create_run`:
1. explicit `host` → that machine (or local);
2. else project's `default_host_id` if the project has a location there;
3. else local if `projects.path` is a real local dir;
4. else the only remote location.
Path on that machine: `projects.path` for local, `project_locations.path` for remote. An explicit
`repo_path` with a remote host is taken as a remote path, checked with `hc exec test -d`.
After a successful launch from the web picker, set `projects.default_host_id` to the chosen host.

Replace every `Path::is_dir()` check on `repo_path` (`routes/runs.rs`, `runner.rs::start_run`,
`mcp/exec.rs`) with `hosts::dir_exists(host, path)`. `check_launchable` runs before insert.
Worktree-creating launches (tsk assignee launch, coordinator / proxy runs, `handoff` into a new
worktree) with a remote host → 400 `"<kind> runs are local-only for now"`.

`runner.rs::open_terminal_with` for a remote run:
- `adapter.prepare_launch(local_run_dir)` and inline `skill.md` still write to the hub's
  `~/.workbench/runs/<id>/`; then **mirror** every file of that dir to
  `<remote home>/.workbench/runs/<id>/` (dir 0700, files keep 0700/0600), and rewrite argv
  strings that start with the local run dir prefix to the remote prefix. Same for the
  "Read and follow <path>" prompt.
- Env (`adapter.extra_env`): write `launch.sh` remotely (same body as `write_launch_script`, 0700)
  and launch it; after the terminal is up (`hc run` returned), delete the remote `launch.sh`
  (the script `exec`s, so deletion is safe) and the hub copy.
- `pty.launch(...)` gets `on: Option<&str>` (hc machine name) → adds `--on <name>`. The local
  `portable-pty` fallback is never used for a remote host (error if hc missing).
- `transcript_end` / `poll` get the host: `PollCtx`/adapter calls carry `host: Option<&HostCtx>`
  (`name`, `home`). Claude remote transcript path =
  `<home>/.claude/projects/<repo_path with non-alphanumerics → '-'>/<sid>.jsonl` (no local
  canonicalize; `repo_path` is already canonical from `realpath` at scan). `poll` reads new bytes
  with `remote_read_bytes_from(…, cursor, 4 MiB)`, keeps the whole-line logic. Non-Claude
  adapters return `Ok(None)` for remote runs (terminal-only).
- Remote Claude polling runs at most every ~3s per run (track last poll time per run in
  `RunManager`; the 1.2s watcher tick skips remote runs polled < 3s ago). Activity still comes
  from the single `hc ls` per tick.
- `ingest_transcript` on completion uses the same remote read.

## Offline machines and reconcile

`PtyManager::list_sessions` also returns the `machines` array from `hc ls --json`
(`list_sessions_with_machines`). In `reconcile_terminals` and `sync_live_runs`, a run whose host
is not `connected` is **skipped** (no completion, no activity change); its API response carries
`host_state: "offline"` and the UI shows "machine offline". The queue does not start runs for an
offline/disabled machine (they stay queued).

## Queue: per-machine parallel limits

`dispatch_next_eligible`: count active runs per host (`active_count_for(host_id)`), cap with
`settings.max_parallel` for local and `hosts.max_parallel` for remote. Scan the queue in order,
skipping candidates whose host is full/offline (existing batch cap logic unchanged).

## Remote project discovery

`POST /api/hosts/{id}/scan` (and once on a disconnected→connected transition, and as part of
`POST /api/projects/scan` with `include_hosts=true`, which the Projects page Scan button sends):
one `hc exec --on <name> --timeout 120 -- sh -c '…'` per root that prints, for each directory up to
depth 3 containing `.git` or `.blubird/repos.json` (pruning `.git node_modules target .worktrees
dist build .venv vendor`): `realpath`, kind, and `git -C <dir> remote get-url origin`. Parse,
match (see data model), upsert `project_locations`, delete locations of that host not seen in the
scan, create remote-only projects for unmatched ones, set `hosts.last_scanned_at`.

## Mentions and attachments on remote runs

- `mentions::resolve_root` returns an enum `MentionRoot::Local(PathBuf) | Remote{host, path}`.
  Remote suggest = `hc exec --on <m> --cwd <path> -- git ls-files` (fallback `find . -type f
  -maxdepth 4`), cached 30s per (host, path), ranked by the existing `rank`. `file_blocks` reads
  via `hc file read --on`.
- Any hub-local file path Workbench injects into a remote run's prompt (frontdoor / quick-note
  assets, spilled `handoff.md`) is copied to `<remote home>/.workbench/runs/<id>/attachments/`
  and the path in the prompt rewritten. One helper: `hosts::ship_files(host, run_id, &[PathBuf])
  -> Vec<String>`.

## API

- `GET /api/hosts` → `[{id, name, state, enabled, workspace_roots, max_parallel, default_engine,
  os, home, health, last_seen_at, last_scanned_at, removed}]` plus a synthetic `{id:"local",…}`
  first entry for the hub.
- `PATCH /api/hosts/{id}` → enabled, workspace_roots, max_parallel, default_engine.
- `POST /api/hosts/{id}/health` → refresh and return health.
- `POST /api/hosts/{id}/scan` → scan result counts.
- `GET /api/projects/{id}` and list include `locations: [{host_id, host_name, path,
  last_scanned_at}]` (local first, from `projects.path` unless `hc://`) and `default_host_id`.
- Runs: `host_id`, `host_name`, `host_state` on every run response; `GET /api/runs?host=` filter.
- Add the new routes to `mcp/coverage.rs` as the conventions tests require.

## MCP

`run_start` / `dispatch`: optional `host`. `runs_list` / `run_get`: return `host_name`,
`host_state`; `runs_list` accepts `host` filter. `projects_list` / `project_get`: `locations`.
New read tool or mode: `workbench_info` includes the machines list with health summary.
Follow `docs/mcp-frontdoor.md` conventions (catalog + coverage tests).

## Web

- Launch dialog (wherever a run is started for a project — `NewRun`/launch surfaces, pinned
  action launch, dispatch): machine picker shown when the project has >1 location; options show
  machine name, health dot, and the `check_launchable` reason when disabled; preselect project
  default. Single location → no picker, small "on homelab" note if remote.
- Machine badge (`HostBadge`, hidden for local) on run rows, run detail header, MiniDock entries,
  Needs Attention items; "machine offline" state when `host_state = offline`.
- Runs page: machine filter (All / This machine / each host).
- Projects: "Locations" list per project (machine, path, last scanned) in project detail; remote-only
  projects show a "remote" badge and hide git/make/summary actions.
- Settings → Machines section: rows from `GET /api/hosts` with state, health (tools ✓/✗, claude
  login, skills), enabled toggle, workspace roots editor, parallel limit, default engine,
  "Check now", "Scan projects". Empty state explains `hc machine add <ssh-target>`.
- Types in `web/src/types.ts`, client in `web/src/api.ts`. Keyboard shortcuts only via
  `web/src/lib/shortcuts/`.

## Android

Run models gain `hostName`/`hostState`; show a small machine chip on run list rows and run
detail when non-null. No picker; Android launches send no `host` (project default applies).

## Linux hub

The server must `cargo build` and run on Linux:
- Gate macOS-only code at runtime by `cfg!(target_os = "macos")` (or `#[cfg]` where it doesn't
  compile): Apple Mail (`amail.rs`, `osascript`), macOS `security` keychain reads
  (`agent_usage.rs`, `qwen.rs` — fall back to file/env), anything under `/Users/`.
- Those features report `available: false, reason: "macOS only"` in their status/health endpoints,
  and the web hides/labels them (Settings health list, Mail tab).
- Parakeet dictation and Obsidian/vault paths stay as they are if they compile; they are simply
  unconfigured on Linux.
- `hc` exists for Linux (homelab runs it), so terminals work.

## Tests

- Unit: host resolution order; remote transcript path; queue per-host caps; reconcile skips
  offline hosts; scan output parser + matching; argv run-dir rewrite; `check_launchable` reasons.
- Integration with a stub `hc` (`WORKBENCH_HC_BIN` pointing at a test script that answers
  `machine ls`, `ls`, `run --on`, `exec`, `file write`) for create_run → remote launch.
- Manual on homelab after installing `claude` there: launch a Claude run on homelab from the web,
  attach terminal, see Pretty view, send a message, kill; take homelab offline (stop hc there) and
  confirm runs show offline and are not completed.

## Implementation order

1. Migration, models, `services/hosts.rs`, hc bin override.
2. `PtyManager` `--on`, machines in `list_sessions`; runner launch/resume/mirror/env; adapter
   host-aware transcript (claude), others terminal-only; reconcile/sync offline skip; queue caps.
3. Routes: hosts API, create_run host resolution + checks, project locations + remote scan,
   mentions; MCP.
4. Web UI. 5. Android badge. 6. Linux build gating.

## Project transfer (copy / move to another machine)

Approved 2026-12-20. Per project, in the Projects tab: "Copy / move to machine…".

Decisions:
- **Method**: git clone from the project's remote on the target, check out the same branch, then carry
  local work: commits not on any remote (git bundle), uncommitted changes (binary diff vs HEAD,
  applied unstaged), and untracked + ignored files. No remote → full copy of the working tree
  including `.git`.
- **Ignored files**: copied, except generated folders anywhere in the tree: `node_modules target dist
  build out .next .nuxt .svelte-kit .turbo .cache .parcel-cache coverage .venv venv __pycache__
  .pytest_cache .mypy_cache .gradle .dart_tool .expo Pods DerivedData .worktrees`.
- **Directions**: any → any (hub↔machine, machine↔machine streamed through the hub). Default
  destination = source path relative to the source machine's matching workspace root, placed under
  the target's first workspace root (fallback `<target home>/<folder name>`); editable.
- **Move** = copy + verify + set `projects.default_host_id` to the target, then *offer* to delete the
  original. Delete is refused while the original has commits on no remote
  (`git rev-list HEAD --not --remotes` non-empty) or active runs; the copy is never auto-deleted.

Rules:
- Refuse to start when the destination exists and is non-empty, when the source location has active
  runs (`status` running/interactive/handed_off with activity not done/idle) and mode is move, or when a
  machine is offline / not reached over plain ssh (`hc machine ls` `via` set or no `target`).
- Bulk bytes go over **ssh** to the machine's hc `target` (like `scripts/sync-skills.sh`), as tar
  streams (`tar -czf - … | ssh target 'tar -xzf - -C D'`); hub-local ends run tar locally. Small
  commands may use `hc exec`. macOS tar: `COPYFILE_DISABLE=1 tar --no-xattrs`.
- Clone on the target uses its own git credentials; if `git clone` fails (auth), fall back to the
  full-copy path and record a warning in the transfer log.
- Verify: target `git rev-parse HEAD` equals the source HEAD, and target `git status --porcelain`
  count equals the source's (warn, not fail, on a count mismatch).
- Register: upsert `project_locations` for a remote target. A hub-local target of a remote-only
  (`hc://`) project replaces `projects.path` with the real local path. Deleting a hub-local original
  of a project that still has remote locations turns `projects.path` into the `hc://` form of its
  default host's location. Deleting a remote original removes that `project_locations` row.
- Delete safety: only a path that is exactly a recorded location of this project, absolute, not `/`,
  not a home dir, not a workspace root, and containing `.git` (or `.blubird/repos.json`).

Data — migration `0032_project_transfers.sql`:
`project_transfers(id, project_id, from_host_id NULL=hub, to_host_id NULL=hub, source_path, dest_path,
mode copy|move, status queued|running|done|failed, step, log TEXT, warnings_json, error,
source_head, source_deletable INTEGER, source_deleted INTEGER, created_at, finished_at)`.
Transfers run as background tokio tasks; at most one running transfer per project.

API:
- `GET /api/projects/{id}/transfer-preview?from=<host|local>&to=<host|local>` →
  `{source_path, dest_path, has_remote, remote_url, branch, head, dirty_files, untracked_files,
  unpushed_commits, active_runs, blockers: [string]}`.
- `POST /api/projects/{id}/transfers` `{from, to, dest_path?, mode}` → transfer record (202).
- `GET /api/projects/{id}/transfers` (latest first), `GET /api/transfers/{id}`.
- `POST /api/transfers/{id}/delete-source` → refuses unless done, mode move, `source_deletable`.
- All UI-only: list them as exclusions in `mcp/coverage.rs`.

Web: project actions menu/button "Copy / move to machine…" → dialog: from (project locations), to
(machines without a location for this project, connected and enabled), destination path (prefilled
from preview), preview summary (branch, dirty/untracked/unpushed counts, blockers), Copy and Move
buttons; then live step/log polling (`GET /api/transfers/{id}` every 1.5s) and, after a verified
move, "Delete original at <path>" (disabled with the reason when not deletable). Recent transfers
listed under the project's Locations.

Tests: dest-path derivation, ignored-folder exclusion filter, delete-safety guard, blockers,
registration rules (hub↔remote, remote-only), and a stub-hc/ssh transfer flow where possible
(make the ssh/tar runner injectable like `hc_stub`).

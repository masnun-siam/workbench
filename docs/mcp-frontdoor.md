# MCP server + front-door agent — spec

Agreed design (grill session 2026-12-10). Source of truth for the backend and frontend work.

## 1. MCP server (`/mcp`)

- Streamable HTTP MCP endpoint mounted on the existing Axum router at `/mcp`, behind the existing `bearer_auth_middleware` (same token, same port 4173). Use the `rmcp` crate (server + streamable-http transport, axum integration). Server name `workbench`.
- Tools call the existing `services::*` / state directly — never HTTP back into the daemon. No duplicated business logic; if a handler holds logic inline, extract it into a service fn both the route and the tool call.
- ~24 task-level tools (names below; `.` may become `_` if the SDK requires, e.g. `pr_get`). Each tool has a clear description and JSON-schema input; outputs are compact JSON text (trim huge fields, cap lists, include Workbench deep links where an item has a page).

| Tier | Tools |
|---|---|
| **read** | `projects_list`, `project_get` (git-status + flow-context), `issues_list`, `issue_get` (body/comments), `prs_list`, `pr_get` (CI/comments/reviews), `runs_list`, `run_get` (record + recent events), `make_list` (sources/targets/jobs/job), `notes_find` (tree/read file/search), `notes_comments`, `slack_read` (search/history), `vibexp_find` (status/teams/projects/scope/search/get/list/feed items), `tasks_list` (list/get/checks), `coordinator_status` (coordinator runs, defaults, dispatch batches), `skills_list` (list/get/meta), `meetings_list`, `workbench_info` (health, settings, github viewer, pinned actions) |
| **local** (write, runs freely, audited) | `notes_write` (write file / move / add-edit-delete comment), `tasks_update` (create/edit/status/reply/steps), `run_start`, `run_control` (reply/cancel), `projects_scan` (scan/add), `pr_rerun_failed`, `skills_refresh`, `pinned_actions_update` |
| **outward** (needs confirmation) | `pr_act` (merge/ready/review/comment/update-branch), `slack_send`, `dispatch` (batch / tsk task dispatch / notes comment dispatch), `coordinator_control` (create/pause/resume/stop), `make_run`, `settings_update` |

Excluded from MCP (listed in the coverage exclusion list): PTY session routes + `/ws/pty/{id}`, `/api/health` (covered via workbench_info — still fine to list it as covered), runs `/stream`, `/open-terminal`, static/manifest. Anything else uncovered is a test failure.

### Tier rules
- `make_run`: outward, **except** targets in setting `mcp_make_allowlist` (default `["build","test","status"]`) which are local.
- `run_start`: local, **but** `permission_mode` is forced to the project default (`acceptEdits` if none); requesting `bypassPermissions`/`bypass`/`auto` makes that call outward.

### Confirmation tokens (server-enforced)
- Outward call without `confirm_token` → nothing executes. Server stores a pending confirmation `{token (uuid), tool, args_json, summary (human sentence of exactly what will happen), client, chat_id?, created_at, expires_at = +5 min, status: pending|approved|denied|expired|executed}` and returns `{"needs_confirmation": true, "token": "...", "summary": "...", "expires_at": "..."}`.
- Redeem = same tool + same args + `confirm_token`. Token is single-use, must be unexpired, args must match exactly (canonical JSON compare).
- **Client identity** via request header `X-Workbench-Client`: `frontdoor:<chat_id>` for the front-door agent, absent/anything else = `external`.
- Tokens created by a `frontdoor:*` client can **only** be redeemed through the UI approve endpoint (`POST /api/mcp/confirmations/{token}/approve`), never via MCP — the agent must not approve itself. External clients (other Claude Code sessions) may redeem via MCP (Claude Code's own permission prompt + the model asking the user is the human gate).

### Audit log
New migration `0005_mcp.sql`:
- `mcp_calls(id, client, chat_id, tool, args_json, tier, confirmed INTEGER, status TEXT /* ok|error|needs_confirmation|denied */, error TEXT, duration_ms INTEGER, created_at)` — every tool call, any client.
- `mcp_confirmations(...)` as above.

## 2. Front-door agent

Headless per-message process (NOT the PTY runner path):

```
claude -p <message+context> --output-format stream-json --verbose \
  --model <haiku|sonnet|opus> \
  --mcp-config <generated json: {"mcpServers":{"workbench":{"type":"http","url":"http://127.0.0.1:<port>/mcp","headers":{"Authorization":"Bearer <token if set>","X-Workbench-Client":"frontdoor:<chat_id>"}}}}> \
  --strict-mcp-config --allowedTools mcp__workbench --disallowedTools Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,Task \
  --append-system-prompt <front-door system prompt> \
  [--resume <provider_session_id>]
```

- cwd: `~/.workbench/frontdoor/` (create it). Parse stdout with existing `services::adapters::claude::parse_line`.
- A chat is a row in `runs` with `mode = 'frontdoor'` (engine `claude`), `title` = first message truncated, `provider_session_id` from the init event. Events go to `run_events` + the run broadcast channel so the existing `/api/runs/{id}/events` and `/api/runs/{id}/stream` SSE work unchanged. Insert a `user_message` event `{text, context}` for each user turn. Store the model in the event payload / run record.
- Existing run lists (Runs page, active counts, reconcile/sync of terminals) must **exclude** `mode='frontdoor'`.
- One turn at a time per chat (409 if busy). Cancel kills the process.
- System prompt essentials: you are Workbench's front door; only use workbench tools; answer in concise markdown; link items with Workbench deep links; for outward tools you'll get `needs_confirmation` — stop, state the summary, and tell the user to press Approve; never retry with a token; for code-level work use `run_start`.
- Page context: prepended to the prompt as a short block: `[context] page=prs project=bop-bd pr=123` etc.

### REST (frontend contract)
- `POST /api/frontdoor/chats` `{message, model?: "auto"|"haiku"|"sonnet"|"opus", context?: object}` → `{chat: RunRecord}` (starts the first turn)
- `POST /api/frontdoor/chats/{id}/messages` `{message, model?, context?}` → `202 {ok:true}`; 409 if a turn is running
- `GET /api/frontdoor/chats?limit=` → `RunRecord[]` (mode=frontdoor, newest first)
- `POST /api/frontdoor/chats/{id}/cancel`
- `DELETE /api/frontdoor/chats/{id}`
- Live/history: existing `GET /api/runs/{id}/events`, `GET /api/runs/{id}/stream` (SSE).
- `GET /api/mcp/confirmations?chat_id=&status=pending` → `Confirmation[]`
- `POST /api/mcp/confirmations/{token}/approve` → executes the tool server-side, marks executed, logs to `mcp_calls` (confirmed=1), returns `{result}`; if the confirmation has a chat_id, automatically sends a follow-up turn to that chat: `Approved and executed: <summary>. Result: <compact result>` (skip if a turn is running; then just return).
- `POST /api/mcp/confirmations/{token}/deny` → marks denied; same follow-up with "Denied: <summary>".
- `GET /api/mcp/calls?limit=&client=&chat_id=&status=` → audit rows. `status` is `ok`, `error`, `denied` or `needs_confirmation` (`pending` is an alias of `needs_confirmation`); anything else is `400`.
- `mcp_make_allowlist` is part of existing `/api/settings`.

Types:
```ts
type Confirmation = { token: string; tool: string; args: unknown; summary: string; client: string; chat_id: string | null; status: "pending"|"approved"|"denied"|"expired"|"executed"; created_at: string; expires_at: string };
type McpCall = { id: string; client: string; chat_id: string | null; tool: string; args: unknown; tier: "read"|"local"|"outward"; confirmed: boolean; status: string; error: string | null; duration_ms: number; created_at: string };
```
Event payloads come from `parse_line` (types `init`, `assistant`/text, `tool_use`, `tool_result`, `result`, …) plus `user_message`.

## 3. Web UI
- Global ⌘K / Ctrl+K opens a right-side chat drawer from any page (works on mobile PWA; a visible button too). Drawer: message list (markdown, tool calls collapsed into small chips), input, model toggle (Sonnet default / Opus), "new chat", pending confirmation cards with Approve / Deny, sends page context automatically (current page id + selected project/PR/run/note when available).
- New **Ask** page in the sidebar: tabs **History** (chat list → open a chat full-width, continue it) and **Activity** (mcp_calls table, filter by client).
- Deep links: answers link to Workbench routes; make sure those links navigate in-app.

## 4. Coverage + registration
- Rust test: every route registered in `routes::router()` is either mapped to an MCP tool (a static `ROUTE_COVERAGE: &[(&str route, &str tool)]` table) or in `ROUTE_EXCLUSIONS`; fails listing uncovered routes.
- Register `/mcp` in user-scope Claude Code config: `claude mcp add --scope user --transport http workbench http://127.0.0.1:4173/mcp --header "Authorization: Bearer <token>"`.

## Verification rule
Never restart/stop the running daemon on :4173 (the user's sessions run inside it). Verify with an isolated instance: `HOME=<tmp> ./target/debug/workbench-server --host 127.0.0.1 --port 4199 --static-dir ../web/dist`.

## Frontend notes
- Keyboard: the existing command palette owned ⌘K; it moved to ⇧⌘K so ⌘K/Ctrl+K opens the chat drawer as specified.
- Deep links the UI navigates in-app (same-origin or relative): `/?tab=<page>&run=<run_id>&project=<project_id>&pr=<n>`, or `/<page>/<id>` (e.g. `/runs/<id>`). Pages: `home, ask, flows, projects, runs, skills, slack, pr-review (alias prs), notes, tasks, vibexp, make, settings`. The server/system prompt should emit links in this form. `pr=` currently only switches to the PR Review page (no PR preselect yet).
- Context sent with each message: `{page, project (name), project_id, run?, pr?, note? (absolute path)}`; `page` is the UI tab id (`pr-review`, not `prs`).
- UI relies on: `GET /api/runs/{id}` + `/events` + `/stream` (status events) for chats; run `status` of `running|queued` = turn in progress; a failed turn should emit a `result` event with `is_error: true` (shown as an error row).
- Empty-body responses (cancel/delete) are tolerated; `/api/settings` PUT sends `mcp_make_allowlist: string[]`.

## Backend deviations / notes
- Tool count is 31 (spec table lists 17 read + 8 local + 6 outward). Names use `_`. Extra actions beyond the spec's sub-lists: `tasks_update` action `check`, `pr_act` action `reply`, `coordinator_control` `stop` = pause with mode `all`.
- Tools call the existing route handler fns directly (they are plain async fns over `AppState`), not HTTP.
- `run_start`: there is no per-project permission default, so omitted `permission_mode` becomes `accept-edits` (never the global default, which may be `auto`). `accept-edits`/`acceptEdits`/`plan` are local; `auto`/`bypass`/`bypassPermissions` and any unknown value are outward.
- Front-door turn status: `running` during a turn, then `completed` / `failed` / `cancelled` with a status event on the run stream; a failed turn without a `result` event gets a synthesized `result` with `is_error: true`.
- A pending identical outward call from the same client re-uses its existing token instead of creating a duplicate.
- Approve on an expired/used token returns 409. If the executed tool errors, approve still returns 200 with `{result: {error}}` and the follow-up says "Approved but failed".
- Front-door cwd is `<db dir>/frontdoor` (= `~/.workbench/frontdoor` by default).
- Route coverage test reads route registrations from `routes/mod.rs` source (axum can't list routes); table keyed `"METHOD /path"`. Extra exclusions beyond the spec: project PATCH/DELETE, make job cancel, the new front-door/confirmation/calls REST routes.
- Deep links: `/?tab=<page>&run=<id>&project=<id>&pr=<n>` (also `&path=` for notes, `&task=` for tasks).

## jev routing (per turn)
- One `jev eval` per turn (purpose `frontdoor.route`, cached 1 h) asks an `area` choice over the tool groups in `services/frontdoor.rs` (`TOOL_GROUPS`: projects, github, runs, coordination, notes, slack, tasks, vibexp, make, skills, settings, plus `general` and `other`) and, when the model is `auto`, the model choice. State: message, page context, previous user message.
- Every group with probability ≥ 0.10 is offered, plus `CORE_TOOLS` (projects_list, workbench_info, run_start). Unchosen workbench tools go into `--disallowedTools`, which also keeps their schemas out of the context.
- All tools are offered when jev is off/fails, `other` ≥ 0.10, or nothing reaches the threshold. `general` alone → core tools only.
- Sticky groups: groups of any tool the chat called (`mcp_calls.chat_id`) in its last 3 turns stay offered, so a misrouted follow-up ("send it" → mail) keeps the Slack tools. `tools_reason` then reads e.g. `tools: mail + slack (used in recent turns)`.
- Hermes: the selection only narrows `list_tools`. Hermes lists tools once per warm MCP session, so `call_tool` never refuses a tool for being outside the turn's selection (that refusal made `slack_draft`/`slack_send` fail with "not enabled for this turn" on 2026-12-16). `hidden_for_client` and outward confirmation still apply.
- The choice is stored on the `user_message` event (`tools`, `tools_reason`) and shown under the message in the chat.
- A test fails if a catalog tool is in no group (or in two): new MCP tools must be added to a group.

# Hermes front-door agent + free-model router — spec

Agreed design (grill session 2026-12-12). Source of truth for the backend, Hermes integration, and frontend work. Extends [mcp-frontdoor.md](mcp-frontdoor.md).

## 1. Goals & engine coexistence

- **Hermes Agent** (Nous Research) becomes the **default** front-door engine (`runs.engine = 'hermes'`, `mode = 'frontdoor'`), giving the user a zero-thought "just ask and get it done" experience backed by free models across OpenRouter and other providers.
- **Claude** remains wired in as an **optional escape hatch** (`runs.engine = 'claude'`, with its existing `auto|haiku|sonnet|opus` + `jev` routing).
- **Engine is locked per chat**: a chat stays on the engine it was created with. Switching the `Hermes | Claude` toggle in the chat panel starts a fresh chat; reopening a past chat continues it on its original engine.
- **Follow-ups after confirmation Approve/Deny** (`frontdoor::follow_up`) resume on the chat's own engine (Hermes for Hermes chats, Claude for Claude chats).

## 2. Hermes runtime & isolation

- **Native macOS install**, discovered via `PATH` (or an optional `hermes_bin` override in `~/.workbench/config.toml` / Settings).
- **Graceful degradation**: if `hermes` is missing or fails to start, Workbench stays healthy, shows a clear setup/status banner in Settings and the chat panel, and lets the user use Claude seamlessly.
- **Isolated `HERMES_HOME`**: Workbench owns `<db_dir>/hermes` (`~/.workbench/hermes` by default) and sets `HERMES_HOME` when launching Hermes so it never touches the user's personal `~/.hermes/`.
- **Workbench-supervised `api_server`**:
  - Workbench spawns and supervises a single local Hermes `api_server` bound to loopback only (e.g. `127.0.0.1:8642` or configured port, protected by a generated internal `API_SERVER_KEY`).
  - Why persistent `api_server` instead of per-turn CLI: no Python cold-boot latency per message, warm MCP connection, native OpenAI-compatible SSE streaming (tokens, reasoning, tool progress), per-chat SQLite sessions via `X-Hermes-Session-Id: <chat_id>`, and **in-memory rate-limit cooldowns persist across turns** so a 429'd model stays benched instead of being slammed again on the next message.
  - Auto-restarts on unexpected exit with backoff; cleanly stopped when Workbench shuts down; reloaded only when no Hermes turn is in flight.

## 3. Tool, memory & confirmation boundary

- **Allowed capabilities** (enforced via `~/.workbench/hermes/config.yaml` `agent.disabled_toolsets`):
  - **Enabled**: Workbench MCP tools, Hermes persistent memory (`MEMORY.md` / `USER.md`), Hermes skills, and read-only web search/fetch (`web`).
  - **Disabled**: `terminal`, `file`, `browser` (or any local shell/file-write toolsets) so local/code work still goes through `run_start` and outward actions stay audited and confirmation-gated through Workbench.
- **Cross-chat persistent memory**: enabled by default under `~/.workbench/hermes/`. Expose a **View / Clear Hermes memory** control in Settings.
- **Per-turn `jev` tool-group filtering (on Hermes turns too)**:
  - Keep `jev` `area` routing (`TOOL_GROUPS` + `CORE_TOOLS`, threshold `≥ 0.10`) on Hermes turns just like Claude turns, storing `tools` and `tools_reason` on the `user_message` event.
  - Mechanism (verify exact Hermes `api_server` support on the installed version during implementation):
    1. Prefer Hermes `api_server`'s request-time toolset narrowing (`intersect`-only) by registering Workbench's MCP server per tool group (or filtering via Hermes request payload) so only the `jev`-selected groups + `CORE_TOOLS` + Hermes memory/web are offered on that turn.
    2. Fallback if the installed Hermes version lacks per-request MCP tool narrowing: dynamically scope `WorkbenchMcp::list_tools` per active turn (with `notifications/tools/list_changed`) or pass tool allowlist via a lightweight per-turn MCP route.
  - Fails soft to all Workbench tools when `jev` is off/fails/unsure, matching existing behavior.
- **Confirmation gating & `chat_id` binding**:
  - Hermes connects to Workbench's `/mcp` with `Authorization: Bearer <token if set>` and `X-Workbench-Client: frontdoor:hermes`.
  - Because `pipeline::redeem` blocks any client starting with `frontdoor:`, Hermes can never self-approve outward tokens.
  - While a Hermes turn is running, Workbench tracks the active Hermes `chat_id` (serializing Hermes turns or binding per-turn) so outward confirmations created by `frontdoor:hermes` are attached to that exact `chat_id` and render Approve / Deny cards inside the right chat.

## 4. Free-model routing, speed optimization & rate-limit resilience

- **Architecture**: Hermes's native `fallback_providers` + `credential_pools` paired with **per-turn `jev` tier routing**, **zero-restart dynamic `config.yaml` ordering**, **passive SQLite latency telemetry**, and **TTFT stall auto-failover**.
- **Per-turn `jev` routing** (added to the existing `frontdoor.route` `jev eval` call — zero extra round-trip):
  - `tier`: `fast | balanced | strong` (default `balanced` when `jev` is off or confidence `< 0.6`).
  - `needs_reasoning`: `noul` (`≥ 0.5`).
  - Mapped to Hermes `agent.reasoning_effort` per turn: `fast` or `needs_reasoning < 0.5` → `none`; `balanced` + reasoning → `low`; `strong` + reasoning → `medium`.
- **Tier classification & speed-first ordering**:
  - `fast`: Cerebras `qwen-3.8-27b`, Groq `qwen3.8-27b`, Gemini `flash-lite`, OpenRouter `:free` fast/mini/nano/lightning models.
  - `balanced` *(default)*: Cerebras `gpt-oss-120b`, Groq `gpt-oss-120b`, Gemini `3.8-flash` / `flash-latest`, OpenRouter `:free` mid-tier models.
  - `strong`: OpenRouter `:free` flagship/large models (`nemotron-3-ultra`, `deepseek`, `glm-5.3`, large `qwen3`), backed by `balanced` right behind them.
  - Under `hermes_turn_lock`, Workbench atomically rewrites `~/.workbench/hermes/config.yaml` right before `POST /v1/runs` with the chosen tier's fastest healthy model as `model.default`, remaining tier models (interleaved across providers) + adjacent tiers + `openrouter/free` as `fallback_providers`, and `agent.reasoning_effort`. Hermes's mtime-cached config loader picks it up immediately with no daemon restart.
- **Passive telemetry & TTFT stall failover**:
  - Rolling 20-turn window per `(provider, model)` in SQLite (`hermes_model_stats`: EMA TTFT, EMA tok/s, success/error/stall counts, cooldown timestamp), blended with provider speed priors (`cerebras > groq > google > nvidia > openrouter`) until ≥ 3 samples exist.
  - TTFT stall timeout (`10s` fast, `15s` balanced, `25s` strong) stops on first text delta or first tool call. On stall, Workbench calls `POST /v1/runs/{id}/stop`, cools down that model (`5 min` → `15 min`), emits an inline failover notice, and auto-retries up to 2 times on the next healthy model.
- **Provider pool** (auto-enabled based on which keys are configured in `~/.workbench/config.toml` or env vars; standard free-tier data terms accepted for personal Workbench use):
  - **Cerebras**, **Groq**, **Google AI Studio** (Gemini free tier), **NVIDIA NIM**, and **OpenRouter (`:free`)** (live discovery via `GET https://openrouter.ai/api/v1/models`, strictly `:free`, tool-capable, `>= 64000` context).
- **Sync cadence**:
  - Runs automatically on Workbench startup and every **6 hours**, plus on-demand via Settings ("Sync free models now").

## 5. Secrets & configuration (`~/.workbench/config.toml`)

- Reuse the existing `0o600` secrets pattern in `server/src/config.rs` (like `dictation_api_keys`) for a new `frontdoor_api_keys` map (e.g. `openrouter`, `google`, `nvidia`, `groq`, `cerebras`), falling back to standard env vars (`OPENROUTER_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `NVIDIA_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`).
- Keys are injected into Hermes's isolated `HERMES_HOME/.env` (also `0o600`) when Workbench writes/syncs Hermes config — never exposed raw over REST (masked via `mask_api_key` in status responses).

## 6. REST & event contract

- **Existing chat endpoints** (`POST /api/frontdoor/chats`, `POST /api/frontdoor/chats/{id}/messages`):
  - Accept optional `engine?: "hermes" | "claude"` (default `"hermes"` on create; ignored/validated against chat's locked engine on subsequent messages).
  - `model` applies to Claude (`auto|haiku|sonnet|opus`); ignored on Hermes turns.
- **Event stream** (`run_events` + `/api/runs/{id}/stream` SSE):
  - Translate Hermes `api_server` SSE frames into the same event shapes the UI already renders (`init`, `assistant`, `tool_use`, `tool_result`, `result`, plus `user_message`).
  - Record the actual model + provider that answered (e.g. `model_used`, `provider_used`) on the assistant/result event so the UI can display a subtle badge.
- **New Hermes management endpoints** (registered in MCP coverage exclusions or mapped appropriately):
  - `GET /api/frontdoor/hermes/status` — installed/running/version, active speed-ranked chain with tier badges & telemetry stats, last sync time, configured providers (masked keys + source `config|env|none`).
  - `POST /api/frontdoor/hermes/sync` — trigger immediate free-model catalog sync + reload.
  - `POST /api/frontdoor/hermes/benchmark` — run parallel direct-HTTP latency probes (`max_tokens: 16`) across synced models to populate telemetry stats.
  - `DELETE /api/frontdoor/hermes/stats` — reset persisted model telemetry and cooldowns.
  - `PUT /api/frontdoor/hermes/keys` — save/remove provider API keys in `config.toml` (`0o600`) and trigger sync.
  - `GET /api/frontdoor/hermes/memory` & `DELETE /api/frontdoor/hermes/memory` — inspect or clear Hermes `MEMORY.md` / `USER.md`.

## 7. Web UI

- **Chat bubble (`FrontdoorBubble` / `FrontdoorModel`)** — replaced the right-side modal drawer on 2026-12-14:
  - A floating 56 px bubble sits in the bottom-right of the main area (above the mini dock and the phone bottom nav). ⌘K, the palette and the nav action toggle the same panel.
  - The panel is **non-modal** (~400 × min(640 px, 80vh), anchored above the bubble): the page stays usable and in-app links keep it open. On phones (<640 px) it is full screen, the bubble hides, and the back gesture closes it.
  - Closes via Esc (focus inside), close button, bubble or ⌘K — not on outside clicks. Panel shortcuts (⇧⌘O, ⇧⌘J, ⌘[ ⌘], /) only apply while focus is in the panel.
  - Once opened, the chat stays mounted while collapsed: the bubble pulses while a reply streams and shows a dot when one lands unseen. Starts collapsed after a reload; the chat id is remembered (`wb.frontdoor.chat`).
  - The bubble hides on the Ask tab, while any modal `Dialog` is open (`useAnyModalOpen`), and on the unlock screen.
  - Replace the always-visible 4-way Claude picker with a clean **`Hermes | Claude`** toggle (default `Hermes`, zero model choices).
  - Switching the toggle starts a fresh chat on the selected engine; selecting `Claude` reveals `[Auto | Haiku | Sonnet | Opus]`.
  - Each Hermes reply shows a tiny subtle caption of whichever free model/provider actually answered (e.g. `nemotron-ultra · openrouter`).
  - If Hermes is not installed/configured (no provider keys or binary missing), show a compact inline banner linking to Settings with one-click fallback to Claude.
- **Settings → Front-door (Hermes)**:
  - Binary & daemon status (`installed / running / version`, optional binary path override).
  - Provider API key inputs (OpenRouter, Google AI Studio, NVIDIA NIM, Groq, Cerebras) with masked status + $0 spend-cap tip for OpenRouter.
  - Live resolved fallback chain table + last sync timestamp + **Sync free models now** button.
  - **Hermes Memory** viewer + **Clear memory** button.

- **Idle sessions** (2026-12-14): opening the panel (bubble, ⌘K, palette) after 15 minutes of inactivity starts a new chat, like common chat widgets. Activity = a message sent, a chat event received, or the panel being hidden. While the panel stays open, messages keep going to the current chat. Logic: `web/src/lib/frontdoorSession.ts`, applied in `App.tsx` `setChatOpen`. Android (2026-12-15) applies the same rule to the Ask tab: entering Ask or returning to the app after 15 min idle starts a new chat; leaving Ask or backgrounding counts as activity (`FrontdoorSession.kt`, `AskScreen.kt`).

- **Android Ask tab** (2026-12-15) follows the web chat: same event → item rules (`AskChatLogic.kt`, ported from `FrontdoorChat.tsx` `buildItems` / `parseWorkbenchActions`), live updates from `/api/runs/{id}/stream` (SSE, reconnect with backoff, catch-up fetch), `engine` sent on create (`Hermes | Claude` sheet; Claude model only when Claude; choice kept in prefs), steps shown as a collapsible trail with live status, `workbench-actions` buttons, Copy / Retry / Retry with Claude, model badge, recipes + Hermes skills on `/`, risk-coloured approvals with two-tap for risk ≥ 3 and Approve all, Hermes setup notice. Hand off and Continue with Claude live in the chat bar's overflow menu.

## 8. Verification

- Follow the existing rule: never restart/stop the running daemon on `:4173`; verify backend + Hermes supervisor + UI against an isolated instance (`HOME=<tmp> ./target/debug/workbench-server --host 127.0.0.1 --port 4199 --static-dir ../web/dist`).
- Unit tests for: OpenRouter `:free` filtering (rejects non-`:free`, non-tool-capable, `<64k` context), cross-provider interleaving + `openrouter/free` tail, `config.yaml` generation (`disabled_toolsets`, `HERMES_HOME` isolation), SSE → `run_events` translation, engine-per-chat locking, confirmation `chat_id` binding, and MCP route coverage test.

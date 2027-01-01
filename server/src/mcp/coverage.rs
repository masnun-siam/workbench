//! Route coverage: every route registered in `routes::build_router` must be exposed as an MCP
//! tool (`ROUTE_COVERAGE`) or explicitly excluded (`ROUTE_EXCLUSIONS`). The registered routes
//! are read from the router source so a new route cannot be forgotten.

use std::collections::BTreeSet;

use super::catalog;

/// `("METHOD /path", "tool")` — the tool that exposes the route.
pub const ROUTE_COVERAGE: &[(&str, &str)] = &[
    ("GET /api/health", "workbench_info"),
    ("GET /api/settings", "workbench_info"),
    ("GET /api/agents/usage", "workbench_info"),
    ("GET /api/agents", "workbench_info"),
    ("PUT /api/settings", "settings_update"),
    ("GET /api/skills", "skills_list"),
    ("GET /api/skills-meta", "skills_list"),
    ("POST /api/skills/refresh", "skills_refresh"),
    ("GET /api/skills/{id}", "skills_list"),
    ("GET /api/projects", "projects_list"),
    ("GET /api/projects/{id}", "project_get"),
    ("GET /api/hosts", "workbench_info"),
    ("POST /api/hosts/{id}/health", "workbench_info"),
    ("POST /api/hosts/{id}/scan", "projects_scan"),
    ("POST /api/projects", "projects_scan"),
    ("POST /api/projects/scan", "projects_scan"),
    ("GET /api/projects/{id}/git-status", "project_get"),
    ("GET /api/projects/{id}/issues", "issues_list"),
    ("GET /api/projects/{id}/issues/{number}", "issue_get"),
    ("GET /api/projects/{id}/prs", "prs_list"),
    ("GET /api/projects/{id}/flow-context", "project_get"),
    ("GET /api/projects/{id}/prs/{number}", "pr_get"),
    ("POST /api/projects/{id}/prs/{number}/review", "pr_act"),
    ("POST /api/projects/{id}/prs/{number}/merge", "pr_act"),
    ("POST /api/projects/{id}/prs/{number}/ready", "pr_act"),
    ("POST /api/projects/{id}/prs/{number}/update-branch", "pr_act"),
    ("POST /api/projects/{id}/prs/{number}/rerun-failed", "pr_rerun_failed"),
    ("POST /api/projects/{id}/prs/{number}/comments", "pr_act"),
    ("POST /api/projects/{id}/prs/{number}/comments/{comment_id}/reply", "pr_act"),
    ("GET /api/github/viewer", "workbench_info"),
    ("GET /api/notes/tree", "notes_find"),
    ("GET /api/notes/file", "notes_find"),
    ("PUT /api/notes/file", "notes_write"),
    ("POST /api/notes/move", "notes_write"),
    ("GET /api/notes/comments", "notes_comments"),
    ("POST /api/notes/comments", "notes_write"),
    ("PATCH /api/notes/comments/{id}", "notes_write"),
    ("DELETE /api/notes/comments/{id}", "notes_write"),
    ("POST /api/notes/comments/dispatch", "dispatch"),
    ("GET /api/vault-rag/search", "notes_search"),
    ("GET /api/meetings", "meetings_list"),
    ("GET /api/quick-notes", "quick_notes_find"),
    ("GET /api/quick-notes/meta", "quick_notes_find"),
    ("GET /api/quick-notes/{id}", "quick_notes_find"),
    ("POST /api/quick-notes", "quick_notes_write"),
    ("PATCH /api/quick-notes/{id}", "quick_notes_write"),
    ("POST /api/quick-notes/{id}/append", "quick_notes_write"),
    ("POST /api/quick-notes/{id}/checkbox", "quick_notes_write"),
    ("POST /api/quick-notes/{id}/trash", "quick_notes_write"),
    ("POST /api/quick-notes/{id}/restore", "quick_notes_write"),
    ("GET /api/tsk/tasks", "tasks_list"),
    ("POST /api/tsk/tasks", "tasks_update"),
    ("GET /api/tsk/tasks/{id}", "tasks_list"),
    ("PATCH /api/tsk/tasks/{id}", "tasks_update"),
    ("POST /api/tsk/tasks/{id}/status", "tasks_update"),
    ("POST /api/tsk/tasks/{id}/steps", "tasks_update"),
    ("POST /api/tsk/tasks/{id}/reply", "tasks_update"),
    ("POST /api/tsk/tasks/{id}/checks", "tasks_update"),
    ("POST /api/tsk/tasks/{id}/dispatch", "dispatch"),
    ("GET /api/tsk/reminders", "tasks_list"),
    ("POST /api/tsk/reminders", "tasks_update"),
    ("DELETE /api/tsk/reminders/{id}", "tasks_update"),
    ("GET /api/vibexp/status", "vibexp_find"),
    ("GET /api/vibexp/teams", "vibexp_find"),
    ("GET /api/vibexp/projects", "vibexp_find"),
    ("GET /api/vibexp/scope", "vibexp_find"),
    ("GET /api/vibexp/search", "vibexp_find"),
    ("GET /api/vibexp/feeds/{feed}/items", "vibexp_find"),
    ("GET /api/vibexp/list/{kind}", "vibexp_find"),
    ("GET /api/vibexp/get/{kind}/{id}", "vibexp_find"),
    ("POST /api/vibexp/dupe-check", "vibexp_find"),
    ("GET /api/pinned-actions", "workbench_info"),
    ("POST /api/pinned-actions", "pinned_actions_update"),
    ("DELETE /api/pinned-actions/{id}", "pinned_actions_update"),
    ("GET /api/runs", "runs_list"),
    ("POST /api/runs", "run_start"),
    ("GET /api/runs/{id}", "run_get"),
    ("GET /api/runs/{id}/events", "run_get"),
    ("POST /api/runs/{id}/reply", "run_control"),
    ("POST /api/runs/{id}/cancel", "run_control"),
    ("POST /api/runs/{id}/continue-with-engine", "run_control"),
    ("POST /api/dispatch/batch", "dispatch"),
    ("GET /api/dispatch/batches", "coordinator_status"),
    ("GET /api/coordinator-runs", "coordinator_status"),
    ("POST /api/coordinator-runs", "coordinator_control"),
    ("GET /api/coordinator-runs/defaults", "coordinator_status"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/pause", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/resume", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/settings", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/agent-resolve", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/issues/{issue}/action", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/issues/{issue}/answer", "coordinator_control"),
    ("POST /api/coordinator-runs/{repo_dir}/{id}/proxy", "coordinator_control"),
    ("DELETE /api/coordinator-runs/{repo_dir}/{id}/proxy", "coordinator_control"),
    ("GET /api/slack/search", "slack_read"),
    ("GET /api/slack/search/messages", "slack_read"),
    ("GET /api/slack/transcript", "slack_read"),
    ("GET /api/slack/saved", "slack_read"),
    ("POST /api/slack/saved", "slack_message_act"),
    ("POST /api/slack/saved/complete", "slack_message_act"),
    ("POST /api/slack/send", "slack_send"),
    ("GET /api/slack/history", "slack_read"),
    ("GET /api/slack/conversation", "slack_read"),
    ("GET /api/slack/canvases", "slack_read"),
    ("GET /api/slack/canvases/{id}", "slack_read"),
    ("POST /api/slack/react", "slack_react"),
    ("POST /api/slack/draft", "slack_draft"),
    ("POST /api/slack/mark-read", "slack_message_act"),
    ("PATCH /api/slack/history/{id}", "slack_message_act"),
    ("DELETE /api/slack/history/{id}", "slack_message_act"),
    ("GET /api/slack/scheduled", "slack_read"),
    ("POST /api/slack/scheduled", "slack_send"),
    ("DELETE /api/slack/scheduled/{id}", "slack_message_act"),
    ("GET /api/slack/templates", "slack_templates_list"),
    ("POST /api/slack/templates", "slack_templates_write"),
    ("PUT /api/slack/templates/{id}", "slack_templates_write"),
    ("DELETE /api/slack/templates/{id}", "slack_templates_write"),
    ("GET /api/mail/templates", "mail_templates_list"),
    ("POST /api/mail/templates", "mail_templates_write"),
    ("PUT /api/mail/templates/{id}", "mail_templates_write"),
    ("DELETE /api/mail/templates/{id}", "mail_templates_write"),
    ("GET /api/mail/accounts", "mail_read"),
    ("POST /api/mail/config/accounts/{name}/check", "mail_read"),
    ("POST /api/mail/send", "mail_send"),
    ("GET /api/mail/sends", "mail_templates_list"),
    ("GET /api/make/sources", "make_list"),
    ("GET /api/make/sources/{source}/targets", "make_list"),
    ("POST /api/make/run", "make_run"),
    ("GET /api/make/jobs", "make_list"),
    ("GET /api/attention", "attention_list"),
    ("POST /api/attention/refresh", "attention_list"),
    ("POST /api/attention/dismiss", "attention_act"),
    ("POST /api/attention/snooze", "attention_act"),
    ("POST /api/attention/restore", "attention_act"),
    ("GET /api/schedules", "schedules_list"),
    ("POST /api/schedules", "schedules_write"),
    ("PATCH /api/schedules/{id}", "schedules_write"),
    ("DELETE /api/schedules/{id}", "schedules_write"),
    ("POST /api/schedules/{id}/run-now", "schedules_write"),
    ("GET /api/make/jobs/{id}", "make_list"),
];

/// Routes deliberately not exposed over MCP, each with the reason.
pub const ROUTE_EXCLUSIONS: &[(&str, &str)] = &[
    ("GET /api/plugins/blubird", "UI-only: blubird plugin version check (Skills and Flows tabs)"),
    ("POST /api/plugins/blubird/update", "UI-only: installs new plugin code, so only the user's click starts it"),
    ("GET /api/ping", "Lightweight mobile route-probing ping"),
    ("PATCH /api/hosts/{id}", "UI-only machine settings (Settings > Machines): enable, workspace roots, parallel limit, default engine"),
    ("GET /api/projects/{id}/transfer-preview", "UI-only: copy / move of a checkout to another machine (Projects tab)"),
    ("GET /api/projects/{id}/transfers", "UI-only: copy / move of a checkout to another machine (Projects tab)"),
    ("POST /api/projects/{id}/transfers", "UI-only: copy / move of a checkout to another machine (Projects tab)"),
    ("GET /api/transfers/{id}", "UI-only: copy / move of a checkout to another machine (Projects tab)"),
    ("POST /api/transfers/{id}/delete-source", "UI-only: deletes the original after a verified move (needs the user's confirmation in the dialog)"),
    ("GET /api/projects/{id}/git/overview", "UI-only git panel (hub-local)"),
    ("GET /api/projects/{id}/git/diff", "UI-only git panel (hub-local)"),
    ("POST /api/projects/{id}/git/op", "UI-only git panel actions (hub-local)"),
    ("GET /api/connection-info", "UI-only mobile QR pairing routes and bearer token"),
    ("GET /api/slack/workspaces", "UI-only Settings workspace picker"),
    ("GET /api/slack/directory", "UI-only Slack recipient picker cache"),
    ("POST /api/slack/directory/refresh", "UI-only Slack recipient picker cache refresh"),
    ("GET /api/coordinator-runs/{repo_dir}/{id}/proxy", "UI-only proxy decision log (MCP coordinator_status carries a summary)"),
    ("DELETE /api/coordinator-proxies/{proxy_id}", "UI-only: deletes a proxy attachment and its log"),
    ("GET /api/runs/{id}/proxy", "UI-only: proxy owner of a run and its decisions"),
    ("POST /api/runs/{id}/proxy", "UI-only for now: attaching a proxy to an ordinary run needs the owner's click"),
    ("DELETE /api/runs/{id}/proxy", "UI-only for now: detaches a run's proxy"),
    ("DELETE /api/run-proxies/{proxy_id}", "UI-only: deletes a run proxy attachment and its log"),
    ("GET /api/mail/config", "UI-only: mail account settings (mail_read lists the accounts)"),
    ("PUT /api/mail/config/accounts/{name}", "UI-only: stores a password command the hub runs, so only the user may set it"),
    ("DELETE /api/mail/config/accounts/{name}", "UI-only: mail account settings"),
    ("GET /ws/pty/{id}", "PTY websocket"),
    ("GET /api/engines/{engine}/models", "UI-only: Model picker list per engine (workbench_info reports engines)"),
    ("GET /api/agent-endpoints", "UI-only: opencode endpoint settings (API keys are write-only)"),
    ("POST /api/agent-endpoints", "UI-only: opencode endpoint settings (API keys are write-only)"),
    ("PATCH /api/agent-endpoints/{id}", "UI-only: opencode endpoint settings (API keys are write-only)"),
    ("DELETE /api/agent-endpoints/{id}", "UI-only: opencode endpoint settings (API keys are write-only)"),
    ("GET /ws/dictate", "UI-only voice dictation audio websocket"),
    ("GET /api/dictate/status", "UI-only voice dictation configuration status"),
    ("PUT /api/dictate/secrets", "UI-only voice dictation provider API key storage"),
    ("POST /api/dictate/test", "UI-only voice dictation provider connection test"),
    ("POST /api/dictate/transcribe", "UI-only voice dictation batch audio transcription"),
    ("POST /api/dictate/local/warm", "UI-only: starts loading the local dictation model for a session"),
    ("POST /api/dictate/local/release", "UI-only: releases a local dictation session lease"),
    ("GET /api/dictate/local/model", "UI-only local dictation model status"),
    ("POST /api/dictate/local/model/download", "UI-only local dictation model download"),
    ("DELETE /api/dictate/local/model", "UI-only local dictation model deletion"),
    ("GET /api/jev/usage", "UI-only jev usage stats"),
    ("POST /api/projects/{id}/prs/triage", "UI-only jev review-priority hint"),
    ("POST /api/projects/{id}/prs/{number}/comment-kinds", "UI-only jev comment classification"),
    ("POST /api/projects/{id}/prs/{number}/suggest-agent", "UI-only jev agent-action hint"),
    ("POST /api/slack/triage", "UI-only jev 'needs me' hint"),
    ("GET /api/slack/sweep", "UI-only Slack action pane; agents report through slack_sweep_report"),
    ("POST /api/slack/sweep/run", "UI-only; MCP clients use schedules_write run_now on builtin:slack-sweep"),
    ("POST /api/slack/sweep/{id}/regenerate", "UI-only; opens a front-door chat for a fresh draft"),
    ("POST /api/slack/precheck", "UI-only jev pre-send check"),
    ("POST /api/slack/templates/{id}/draft", "UI-only AI draft; MCP clients run the template's skill themselves"),
    ("POST /api/slack/templates/{id}/dismiss-followup", "UI-only: dismisses an active Slack template follow-up suggestion"),
    ("POST /api/jev/route", "UI-only command palette intent routing"),
    ("POST /api/skills/suggest", "UI-only jev skill suggestion"),
    ("POST /api/tsk/suggest", "UI-only jev form suggestion"),
    ("GET /api/meetings/insights", "UI-only jev meeting hint"),
    ("GET /api/notes/resolve", "UI-only: resolves markdown links from session transcripts across worktrees and branches"),
    ("GET /api/make/jobs/{id}/diagnosis", "UI-only jev failure diagnosis"),
    ("GET /api/projects/{id}/issues/readiness", "UI-only jev readiness hint"),
    ("GET /api/runs/{id}/question-hint", "UI-only jev hint"),
    ("POST /api/runs/end-done/preview", "UI-only: jev judges idle sessions for the End done sessions button (read-only)"),
    ("POST /api/runs/end-done", "UI-only: bulk-ends sessions the user confirmed after the preview"),
    ("GET /api/pty/sessions", "PTY session management"),
    ("POST /api/pty/sessions", "PTY session management"),
    ("DELETE /api/pty/sessions/{id}", "PTY session management"),
    ("POST /api/pty/sessions/{id}/send", "PTY session management"),
    ("POST /api/pty/sessions/{id}/interrupt", "PTY session management"),
    ("GET /api/runs/{id}/stream", "SSE stream (use run_get)"),
    ("POST /api/runs/{id}/open-terminal", "attaches a UI terminal"),
    ("PATCH /api/runs/{id}", "UI-only run pinning"),
    ("PATCH /api/projects/{id}", "UI-only project editing"),
    ("DELETE /api/projects/{id}", "UI-only destructive project removal"),
    ("GET /api/projects/{id}/summary", "UI-only aggregated project summary view"),
    ("GET /api/projects/{id}/epics", "UI-only open epics progress summary"),
    ("POST /api/projects/{id}/git/action", "UI-only interactive git actions (fetch, pull, checkout, prune)"),
    ("PUT /api/projects/{id}/cleanup-config", "UI-only per-project cleanup permission settings"),
    ("GET /api/projects/{id}/cleanup/preview", "UI-only project cleanup preview scan"),
    ("POST /api/projects/{id}/cleanup/run", "UI-only project cleanup execution after preview confirmation"),
    ("GET /api/projects/{id}/maintenance/preview", "UI-only maintenance preview (v1 keeps branch sync and epic closing out of MCP)"),
    ("POST /api/projects/{id}/maintenance/sync-branches", "UI-only branch sync after batch confirmation"),
    ("POST /api/projects/{id}/maintenance/backmerge", "UI-only staging back-merge PR after confirmation"),
    ("POST /api/projects/{id}/maintenance/close-epics", "UI-only epic-closing agent run; issue_act covers closing over MCP"),
    ("POST /api/make/jobs/{id}/cancel", "UI-only job cancel"),
    ("GET /api/frontdoor/chats", "front-door chat REST (UI only)"),
    ("POST /api/frontdoor/chats", "front-door chat REST (UI only)"),
    ("DELETE /api/frontdoor/chats/{id}", "front-door chat REST (UI only)"),
    ("POST /api/frontdoor/chats/{id}/messages", "front-door chat REST (UI only)"),
    ("POST /api/frontdoor/chats/{id}/cancel", "front-door chat REST (UI only)"),
    ("POST /api/frontdoor/chats/{id}/retry-claude", "front-door chat REST (UI only): escalate chat to Claude"),
    ("POST /api/frontdoor/chats/{id}/handoff", "front-door chat REST (UI only): promote chat to an agent run"),
    ("POST /api/frontdoor/mention", "UI only: @frontdoor hand-off from an agent input"),
    ("GET /api/mentions/files", "UI only: @ file suggestions for agent inputs"),
    ("POST /api/frontdoor/assets", "front-door chat REST (UI only): binary image upload"),
    ("GET /api/frontdoor/assets/{id}", "front-door chat REST (UI only): binary image download"),
    ("GET /api/frontdoor/hermes/status", "UI-only Hermes front-door status & free-model chain"),
    ("POST /api/frontdoor/hermes/sync", "UI-only Hermes free-model catalog sync trigger"),
    ("POST /api/frontdoor/hermes/benchmark", "UI-only Hermes manual model latency benchmark"),
    ("DELETE /api/frontdoor/hermes/stats", "UI-only Hermes model telemetry reset"),
    ("PUT /api/frontdoor/hermes/keys", "UI-only Hermes provider API key & binary path configuration"),
    ("PUT /api/frontdoor/hermes/config", "UI-only Hermes spend caps, Token Harbor and Gemini Pro toggles"),
    ("PUT /api/frontdoor/hermes/custom", "UI-only Hermes custom OpenAI-compatible endpoint configuration"),
    ("GET /api/frontdoor/hermes/custom/models", "UI-only Hermes custom endpoint model discovery"),
    ("GET /api/frontdoor/hermes/memory", "UI-only Hermes persistent memory inspection"),
    ("PUT /api/frontdoor/hermes/memory", "UI-only Hermes SOUL.md/MEMORY.md/USER.md editor"),
    ("DELETE /api/frontdoor/hermes/memory", "UI-only Hermes persistent memory reset"),
    ("GET /api/frontdoor/hermes/skills", "UI-only Hermes loaded skills inspection"),
    ("GET /api/mcp/confirmations", "confirmation approval is human-only (UI)"),
    ("POST /api/mcp/confirmations/batch", "confirmation approval is human-only (UI)"),
    ("POST /api/mcp/confirmations/{token}/approve", "confirmation approval is human-only (UI)"),
    ("POST /api/mcp/confirmations/{token}/deny", "confirmation approval is human-only (UI)"),
    ("GET /api/mcp/calls", "audit log (UI only)"),
    ("POST /api/vibexp/projects", "UI-only: creates a VibeXP project on a human click"),
    ("DELETE /api/quick-notes/{id}", "UI-only: permanent purge of a quick note is human-only (MCP can soft-trash)"),
    ("POST /api/quick-notes/trash/empty", "UI-only: permanent empty-trash is human-only"),
    ("POST /api/quick-notes/bulk", "UI-only: multi-select bulk triage"),
    ("POST /api/quick-notes/merge", "UI-only: multi-select merge notes"),
    ("POST /api/quick-notes/{id}/export-obsidian", "UI-only: exports quick note + copies images to Obsidian"),
    ("POST /api/quick-notes/{id}/promotions", "UI-only: tracks promotion badges on a quick note"),
    ("POST /api/quick-notes/assets", "UI-only: binary image upload"),
    ("GET /api/quick-notes/assets/{id}", "UI-only: binary image download"),
    ("GET /api/attention/stream", "UI/mobile-only SSE alert stream"),
    ("GET /api/search", "UI-only command palette cross-entity search"),
    ("GET /api/android/latest", "Android OTA: app-only update manifest"),
    ("GET /api/android/apk", "Android OTA: app-only APK download"),
    ("POST /api/android/report", "Android OTA: app-only installed-version report"),
    ("GET /api/android/status", "UI-only Android update status for Settings"),
    ("GET /api/vault-rag/status", "UI-only vault index status for Settings"),
    ("POST /api/vault-rag/reindex", "UI-only: forces a full vault re-chunk and re-embed"),
    ("GET /api/pulse", "UI-only cross-project Home Pulse snapshot"),
    ("POST /api/pulse/refresh", "UI-only Home Pulse manual cache refresh"),
    ("GET /api/agents/health", "UI pre-launch agent reachability check"),
];

/// Every `"METHOD /path"` registered with `.route("/path", get(..).post(..))` in the router source.
fn registered_routes() -> BTreeSet<String> {
    let src = include_str!("../routes/mod.rs");
    let src = src.split("#[cfg(test)]").next().unwrap();
    let mut out = BTreeSet::new();
    let mut rest = src;
    while let Some(i) = rest.find(".route(") {
        let after = &rest[i + ".route(".len()..];
        // matching close paren
        let mut depth = 1;
        let mut end = after.len();
        for (j, c) in after.char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        end = j;
                        break;
                    }
                }
                _ => {}
            }
        }
        let body = &after[..end];
        let q1 = body.find('"').expect("route path literal");
        let q2 = body[q1 + 1..].find('"').unwrap() + q1 + 1;
        let path = &body[q1 + 1..q2];
        let handlers = &body[q2 + 1..];
        let bytes = handlers.as_bytes();
        for m in ["get", "post", "put", "patch", "delete"] {
            let pat = format!("{m}(");
            let mut from = 0;
            while let Some(k) = handlers[from..].find(&pat) {
                let pos = from + k;
                let prev = if pos == 0 { b' ' } else { bytes[pos - 1] };
                if !(prev.is_ascii_alphanumeric() || prev == b'_' || prev == b':') {
                    out.insert(format!("{} {path}", m.to_uppercase()));
                }
                from = pos + pat.len();
            }
        }
        rest = &after[end..];
    }
    out
}

#[test]
fn every_registered_route_is_covered_or_excluded() {
    let routes = registered_routes();
    assert!(routes.len() > 80, "route parser found only {} routes", routes.len());
    let covered: BTreeSet<&str> = ROUTE_COVERAGE.iter().map(|(r, _)| *r).collect();
    let excluded: BTreeSet<&str> = ROUTE_EXCLUSIONS.iter().map(|(r, _)| *r).collect();

    let uncovered: Vec<&String> = routes.iter().filter(|r| !covered.contains(r.as_str()) && !excluded.contains(r.as_str())).collect();
    assert!(uncovered.is_empty(), "routes with no MCP tool and no exclusion:\n{}", uncovered.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("\n"));

    let stale: Vec<&&str> = covered.iter().chain(excluded.iter()).filter(|r| !routes.contains(**r)).collect();
    assert!(stale.is_empty(), "coverage/exclusion entries for routes that do not exist: {stale:?}");
    assert!(covered.is_disjoint(&excluded), "route both covered and excluded");

    for (route, tool) in ROUTE_COVERAGE {
        assert!(catalog::find(tool).is_some(), "{route} maps to unknown tool {tool}");
    }
}

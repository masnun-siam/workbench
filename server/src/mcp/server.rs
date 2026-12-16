//! rmcp server handler + streamable-HTTP service mounted at `/mcp`.

use std::sync::Arc;

use rmcp::{
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData as McpError, RoleServer, ServerHandler,
};
use serde_json::Value;

use super::{
    catalog,
    confirm,
    pipeline::{self, Outcome},
};
use crate::state::AppState;

pub const CLIENT_HEADER: &str = "x-workbench-client";

#[derive(Clone)]
pub struct WorkbenchMcp {
    state: AppState,
}

impl WorkbenchMcp {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    async fn vault_rag_hermes(&self) -> bool {
        crate::db::get_settings(&self.state.pool).await.map(|s| s.vault_rag_hermes).unwrap_or(false)
    }
}

/// Tool that returns excerpts of the owner's private notes; hidden from Hermes unless opted in.
pub const VAULT_RAG_TOOL: &str = "notes_search";

/// True when `name` must be hidden from/refused for this client: the Hermes front door (free
/// cloud models) only gets the vault search when `vault_rag_hermes` is on.
/// Email tools never reach Hermes: its free-tier providers must not see the user's mail.
const MAIL_TOOLS: &[&str] = &["mail_read", "mail_organise", "mail_send"];

fn hidden_for_client(name: &str, is_hermes: bool, vault_rag_hermes: bool) -> bool {
    is_hermes && ((!vault_rag_hermes && name == VAULT_RAG_TOOL) || MAIL_TOOLS.contains(&name))
}

fn tools(allowed: Option<&[&str]>, hidden: impl Fn(&str) -> bool) -> Vec<Tool> {
    catalog::catalog()
        .iter()
        .filter(|t| !hidden(t.name))
        .filter(|t| match allowed {
            Some(list) => list.contains(&t.name),
            None => true,
        })
        .map(|t| {
            let schema = t.schema.as_object().cloned().unwrap_or_default();
            Tool::new(t.name, format!("[{}] {}", t.tier.as_str(), t.description), Arc::new(schema))
        })
        .collect()
}

fn client_header(context: &RequestContext<RoleServer>) -> Option<&str> {
    context
        .extensions
        .get::<axum::http::request::Parts>()
        .and_then(|p| p.headers.get(CLIENT_HEADER))
        .and_then(|v| v.to_str().ok())
}

impl ServerHandler for WorkbenchMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("workbench", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Workbench tools. read tools are free, local tools write inside Workbench, outward tools act on the outside world: \
                 the first call returns needs_confirmation with a token; only after the user agrees, repeat the identical call with confirm_token.",
            )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        let is_hermes = client_header(&context).map(str::trim) == Some("frontdoor:hermes");
        let allowed = if is_hermes {
            self.state.frontdoor.active_hermes_tools()
        } else {
            None
        };
        let vault_rag_hermes = self.vault_rag_hermes().await;
        Ok(ListToolsResult::with_all_items(tools(allowed.as_deref(), |n| hidden_for_client(n, is_hermes, vault_rag_hermes))))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let raw_header = client_header(&context).map(str::trim);
        let is_hermes = raw_header == Some("frontdoor:hermes");
        if is_hermes {
            if let Some(allowed) = self.state.frontdoor.active_hermes_tools() {
                if !allowed.iter().any(|t| *t == request.name.as_ref()) {
                    let block = ContentBlock::text(
                        serde_json::json!({ "error": format!("tool '{}' is not enabled for this turn", request.name) }).to_string(),
                    );
                    return Ok(CallToolResult::error(vec![block]).into());
                }
            }
        }
        if hidden_for_client(&request.name, is_hermes, self.vault_rag_hermes().await) {
            let block = ContentBlock::text(
                serde_json::json!({ "error": format!("tool '{}' is not available to this client", request.name) }).to_string(),
            );
            return Ok(CallToolResult::error(vec![block]).into());
        }
        let client = if is_hermes {
            match self.state.frontdoor.active_hermes_chat_id() {
                Some(cid) => format!("frontdoor:{cid}"),
                None => "frontdoor:hermes".to_string(),
            }
        } else {
            confirm::client_from_header(raw_header)
        };
        let args = request.arguments.map(Value::Object).unwrap_or(Value::Null);
        let outcome = pipeline::invoke(&self.state, &client, &request.name, args).await;
        let text = serde_json::to_string(&outcome.to_json()).unwrap_or_else(|_| "{}".into());
        let block = ContentBlock::text(text);
        Ok(match outcome {
            Outcome::Err(_) => CallToolResult::error(vec![block]),
            _ => CallToolResult::success(vec![block]),
        }
        .into())
    }
}

pub fn service(state: AppState) -> StreamableHttpService<WorkbenchMcp, LocalSessionManager> {
    let mut config = StreamableHttpServerConfig::default();
    // The bearer token is the gate when the daemon is reachable beyond loopback.
    if state.config.bearer_token.is_some() {
        config = config.disable_allowed_hosts();
    }
    StreamableHttpService::new(move || Ok(WorkbenchMcp::new(state.clone())), Arc::new(LocalSessionManager::default()), config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(ts: &[Tool]) -> Vec<String> {
        ts.iter().map(|t| t.name.to_string()).collect()
    }

    #[test]
    fn hermes_does_not_see_notes_search_unless_opted_in() {
        assert!(hidden_for_client("notes_search", true, false));
        assert!(!hidden_for_client("notes_search", true, true));
        assert!(!hidden_for_client("notes_search", false, false), "Claude engine / other clients keep it");
        assert!(!hidden_for_client("notes_find", true, false));
        for t in MAIL_TOOLS {
            assert!(catalog::find(t).is_some(), "{t}");
            assert!(hidden_for_client(t, true, true), "{t} must stay hidden from Hermes even with vault_rag_hermes");
            assert!(!hidden_for_client(t, false, false), "{t} stays available to Claude / other clients");
        }
        assert!(!names(&tools(None, |n| hidden_for_client(n, true, true))).contains(&"mail_read".to_string()));

        assert!(names(&tools(None, |n| hidden_for_client(n, true, true))).contains(&"notes_search".to_string()));
        assert!(!names(&tools(None, |n| hidden_for_client(n, true, false))).contains(&"notes_search".to_string()));
        assert!(names(&tools(None, |n| hidden_for_client(n, true, false))).contains(&"notes_find".to_string()));
        // An allow-list that names it still cannot resurrect it while hidden.
        assert!(!names(&tools(Some(&["notes_search", "notes_find"]), |n| hidden_for_client(n, true, false))).contains(&"notes_search".to_string()));
    }
}

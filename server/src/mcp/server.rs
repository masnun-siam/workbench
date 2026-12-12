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
}

fn tools(allowed: Option<&[&str]>) -> Vec<Tool> {
    catalog::catalog()
        .iter()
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
        Ok(ListToolsResult::with_all_items(tools(allowed.as_deref())))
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

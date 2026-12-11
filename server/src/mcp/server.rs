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

fn tools() -> Vec<Tool> {
    catalog::catalog()
        .iter()
        .map(|t| {
            let schema = t.schema.as_object().cloned().unwrap_or_default();
            Tool::new(t.name, format!("[{}] {}", t.tier.as_str(), t.description), Arc::new(schema))
        })
        .collect()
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
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        Ok(ListToolsResult::with_all_items(tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let header = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|p| p.headers.get(CLIENT_HEADER))
            .and_then(|v| v.to_str().ok());
        let client = confirm::client_from_header(header);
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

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

    /// The Hermes opt-ins: (`vault_rag_hermes`, `mail_hermes`), both false when settings fail to load.
    async fn hermes_opt_ins(&self) -> HermesOptIns {
        crate::db::get_settings(&self.state.pool)
            .await
            .map(|s| HermesOptIns { vault_rag: s.vault_rag_hermes, mail: s.mail_hermes })
            .unwrap_or_default()
    }
}

/// Tool that returns excerpts of the owner's private notes; hidden from Hermes unless opted in.
pub const VAULT_RAG_TOOL: &str = "notes_search";

/// Email tools: hidden from Hermes unless `mail_hermes` is on, since its free-tier providers
/// would see the user's mail.
const MAIL_TOOLS: &[&str] = &["mail_read", "mail_organise", "mail_send", "mail_templates_list", "mail_templates_write"];

/// Private-data tool groups the owner has let the Hermes front door (free cloud models) use.
#[derive(Debug, Clone, Copy, Default)]
struct HermesOptIns {
    vault_rag: bool,
    mail: bool,
}

/// True when `name` must be hidden from/refused for this client: the Hermes front door only gets
/// the vault search when `vault_rag_hermes` is on and the mail tools when `mail_hermes` is on.
fn hidden_for_client(name: &str, is_hermes: bool, opt: HermesOptIns) -> bool {
    is_hermes && ((!opt.vault_rag && name == VAULT_RAG_TOOL) || (!opt.mail && MAIL_TOOLS.contains(&name)))
}

fn tools(hidden: impl Fn(&str) -> bool) -> Vec<Tool> {
    catalog::catalog()
        .iter()
        .filter(|t| !hidden(t.name))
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
        let opt = self.hermes_opt_ins().await;
        let list = tools(|n| hidden_for_client(n, is_hermes, opt));
        if is_hermes {
            self.state.hermes.note_mcp_listing(list.len());
        }
        Ok(ListToolsResult::with_all_items(list))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let raw_header = client_header(&context).map(str::trim);
        let is_hermes = raw_header == Some("frontdoor:hermes");
        // Every client gets the whole catalog. Safety comes from `hidden_for_client` and the
        // outward-tier confirmation in `pipeline`, both applied below.
        if hidden_for_client(&request.name, is_hermes, self.hermes_opt_ins().await) {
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

    const NONE: HermesOptIns = HermesOptIns { vault_rag: false, mail: false };
    const RAG: HermesOptIns = HermesOptIns { vault_rag: true, mail: false };
    const MAIL: HermesOptIns = HermesOptIns { vault_rag: false, mail: true };

    #[test]
    fn hermes_does_not_see_notes_search_unless_opted_in() {
        assert!(hidden_for_client("notes_search", true, NONE));
        assert!(!hidden_for_client("notes_search", true, RAG));
        assert!(hidden_for_client("notes_search", true, MAIL), "mail opt-in does not unlock the vault");
        assert!(!hidden_for_client("notes_search", false, NONE), "Claude engine / other clients keep it");
        assert!(!hidden_for_client("notes_find", true, NONE));

        assert!(names(&tools(|n| hidden_for_client(n, true, RAG))).contains(&"notes_search".to_string()));
        assert!(!names(&tools(|n| hidden_for_client(n, true, NONE))).contains(&"notes_search".to_string()));
        assert!(names(&tools(|n| hidden_for_client(n, true, NONE))).contains(&"notes_find".to_string()));
    }

    #[test]
    fn hermes_does_not_see_mail_unless_opted_in() {
        for t in MAIL_TOOLS {
            assert!(catalog::find(t).is_some(), "{t}");
            assert!(hidden_for_client(t, true, NONE), "{t} hidden from Hermes by default");
            assert!(hidden_for_client(t, true, RAG), "{t} stays hidden with only vault_rag_hermes");
            assert!(!hidden_for_client(t, true, MAIL), "{t} offered to Hermes with mail_hermes");
            assert!(!hidden_for_client(t, false, NONE), "{t} stays available to Claude / other clients");
        }
        assert!(!names(&tools(|n| hidden_for_client(n, true, RAG))).contains(&"mail_read".to_string()));
        assert!(names(&tools(|n| hidden_for_client(n, true, MAIL))).contains(&"mail_read".to_string()));
    }

    /// `tools/list` over the real HTTP endpoint, as the given front-door client sees it.
    async fn list_over_http(state: &AppState, client: &str) -> Vec<String> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let app = crate::routes::build_router(state.clone());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::new();
        let post = |body: Value, session: Option<String>| {
            let mut r = http
                .post(&url)
                .header(CLIENT_HEADER, client)
                .header("accept", "application/json, text/event-stream")
                .json(&body);
            if let Some(s) = session {
                r = r.header("mcp-session-id", s);
            }
            r.send()
        };
        let init = post(
            serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t", "version": "0" } } }),
            None,
        )
        .await
        .unwrap();
        let session = init.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
        init.text().await.unwrap();
        post(serde_json::json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), session.clone()).await.unwrap();
        let body = post(serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), session)
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        server.abort();
        let msg: Value = body
            .lines()
            .map(|l| l.strip_prefix("data:").unwrap_or(l).trim())
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|v| v["id"] == 2)
            .unwrap_or_else(|| panic!("no tools/list reply in {body}"));
        msg["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    }

    /// Both front-door paths get the whole catalog, also while a Hermes turn is active. Hermes
    /// lacks only the private-data tools, until their settings are on.
    #[tokio::test]
    async fn both_front_door_paths_list_every_tool() {
        let tmp = tempfile::TempDir::new().unwrap();
        let db_path = tmp.path().join("t.db");
        let pool = crate::db::init_pool(&db_path).await.unwrap();
        let cfg = crate::config::AppConfig {
            host: "127.0.0.1".into(),
            port: 14999,
            db_path,
            config_path: None,
            static_dir: None,
            bearer_token: None,
        };
        let state = AppState::new(cfg, pool);
        let all: Vec<String> = catalog::catalog().iter().map(|t| t.name.to_string()).collect();

        assert_eq!(list_over_http(&state, "frontdoor:some-chat").await, all, "Claude (escalated) chat");
        assert_eq!(state.hermes.mcp_tools(), None, "only Hermes counts as the Hermes connection");

        state.frontdoor.set_active_hermes(Some("c1".into()));
        let private = |n: &String| n == VAULT_RAG_TOOL || MAIL_TOOLS.contains(&n.as_str());
        let open: Vec<String> = all.iter().filter(|n| !private(n)).cloned().collect();
        let hermes = list_over_http(&state, "frontdoor:hermes").await;
        assert_eq!(hermes, open, "Hermes (initial) chat");
        assert!(hermes.contains(&"slack_waiting".to_string()));
        assert_eq!(state.hermes.mcp_tools(), Some(open.len()));

        let mut settings = crate::db::get_settings(&state.pool).await.unwrap();
        settings.vault_rag_hermes = true;
        settings.mail_hermes = true;
        crate::db::save_settings(&state.pool, &settings).await.unwrap();
        assert_eq!(list_over_http(&state, "frontdoor:hermes").await, all, "Hermes with both opt-ins");
    }
}

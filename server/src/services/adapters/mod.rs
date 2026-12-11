pub mod agy;
pub mod claude;

use serde_json::Value;

use crate::models::PendingQuestion;

#[derive(Debug, Clone)]
pub struct NormalizedEvent {
    pub event_type: String,
    pub payload: Value,
    /// Read by the parser tests; transcripts carry the session id in the file name.
    #[allow(dead_code)]
    pub session_id: Option<String>,
    pub pending_question: Option<PendingQuestion>,
    #[allow(dead_code)]
    pub is_terminal_success: Option<bool>,
}

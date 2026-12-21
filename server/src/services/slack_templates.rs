use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, Duration, FixedOffset, Local, Timelike, Utc, Weekday};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    models::SlackTemplateRecord,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimeWindow {
    /// Local wall-clock start time in 24h `HH:MM` format (00:00..23:59).
    pub start: String,
    /// Local wall-clock end time in 24h `HH:MM` format (00:00..23:59 or 24:00).
    pub end: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlackTemplateRules {
    /// Optional local-time windows during which this template is suggested.
    #[serde(default)]
    pub time_windows: Vec<TimeWindow>,
    /// Optional lowercase 3-letter weekdays ("mon".."sun").
    #[serde(default)]
    pub days_of_week: Vec<String>,
    /// Optional cap on how many times this template is suggested per local day.
    #[serde(default)]
    pub max_per_day: Option<u32>,
    /// Optional template IDs that must already have been sent today.
    #[serde(default)]
    pub requires_template_ids: Vec<String>,
    /// Optional template IDs that hide this template for the rest of the day once sent.
    #[serde(default)]
    pub hide_after_template_ids: Vec<String>,
    /// Optional follow-up template ID triggered when this template is sent.
    #[serde(default)]
    pub follow_up_template_id: Option<String>,
    /// When true, this template stays hidden unless triggered as an active follow-up.
    #[serde(default)]
    pub follow_up_only: bool,
}

impl SlackTemplateRules {
    pub fn is_empty(&self) -> bool {
        self.time_windows.is_empty()
            && self.days_of_week.is_empty()
            && self.max_per_day.is_none()
            && self.requires_template_ids.is_empty()
            && self.hide_after_template_ids.is_empty()
            && self
                .follow_up_template_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            && !self.follow_up_only
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SuggestionState {
    FollowUp,
    Suggested,
    Hidden,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlackTemplateSuggestion {
    pub state: SuggestionState,
    pub visible: bool,
    pub reason: Option<String>,
    pub sends_today: u32,
    pub triggered_by_id: Option<String>,
    pub triggered_by_name: Option<String>,
    pub triggered_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlackTemplateResponse {
    pub id: String,
    pub name: String,
    pub category: String,
    pub recipient_id: String,
    pub recipient_label: String,
    pub body_template: String,
    pub ai_skill_id: Option<String>,
    pub sort_order: i64,
    pub updated_at: String,
    pub rules: Option<SlackTemplateRules>,
    pub suggestion: SlackTemplateSuggestion,
}

#[derive(Debug, Clone)]
pub struct TemplateSendEvent {
    pub template_id: String,
    pub sent_at: DateTime<Utc>,
}

const VALID_DAYS: &[&str] = &["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

fn parse_hhmm(raw: &str, allow_2400: bool) -> Result<u32, String> {
    let trimmed = raw.trim();
    let (h_str, m_str) = trimmed
        .split_once(':')
        .ok_or_else(|| format!("invalid time '{raw}': expected HH:MM"))?;
    if h_str.len() != 2 || m_str.len() != 2 {
        return Err(format!("invalid time '{raw}': expected HH:MM"));
    }
    let h: u32 = h_str
        .parse()
        .map_err(|_| format!("invalid hour in '{raw}'"))?;
    let m: u32 = m_str
        .parse()
        .map_err(|_| format!("invalid minute in '{raw}'"))?;
    if allow_2400 && h == 24 && m == 0 {
        return Ok(24 * 60);
    }
    if h >= 24 || m >= 60 {
        return Err(format!("time '{raw}' out of range"));
    }
    Ok(h * 60 + m)
}

fn format_minutes(mins: u32) -> String {
    format!("{:02}:{:02}", mins / 60, mins % 60)
}

fn weekday_key(wd: Weekday) -> &'static str {
    match wd {
        Weekday::Mon => "mon",
        Weekday::Tue => "tue",
        Weekday::Wed => "wed",
        Weekday::Thu => "thu",
        Weekday::Fri => "fri",
        Weekday::Sat => "sat",
        Weekday::Sun => "sun",
    }
}

fn dedup_non_empty(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in ids {
        let s = raw.trim().to_string();
        if !s.is_empty() && seen.insert(s.clone()) {
            out.push(s);
        }
    }
    out
}

/// Validates and normalizes rules before persistence. Returns `Ok(None)` when empty.
pub fn normalize_and_validate_rules(
    rules: Option<SlackTemplateRules>,
    self_id: Option<&str>,
) -> AppResult<Option<SlackTemplateRules>> {
    let Some(mut r) = rules else {
        return Ok(None);
    };

    // Normalize & validate time windows.
    let mut normalized_windows = Vec::with_capacity(r.time_windows.len());
    for w in r.time_windows {
        let start_m = parse_hhmm(&w.start, false).map_err(AppError::BadRequest)?;
        let end_m = parse_hhmm(&w.end, true).map_err(AppError::BadRequest)?;
        if start_m >= end_m {
            return Err(AppError::BadRequest(format!(
                "time window start ({}) must be before end ({})",
                w.start, w.end
            )));
        }
        normalized_windows.push(TimeWindow {
            start: format_minutes(start_m),
            end: format_minutes(end_m),
        });
    }
    r.time_windows = normalized_windows;

    // Normalize & validate days_of_week.
    let mut seen_days = HashSet::new();
    let mut normalized_days = Vec::new();
    for raw in r.days_of_week {
        let d = raw.trim().to_ascii_lowercase();
        if d.is_empty() {
            continue;
        }
        if !VALID_DAYS.contains(&d.as_str()) {
            return Err(AppError::BadRequest(format!(
                "invalid day of week '{raw}': expected one of mon, tue, wed, thu, fri, sat, sun"
            )));
        }
        if seen_days.insert(d.clone()) {
            normalized_days.push(d);
        }
    }
    r.days_of_week = normalized_days;

    // Validate max_per_day.
    if let Some(0) = r.max_per_day {
        return Err(AppError::BadRequest(
            "max_per_day must be at least 1".to_string(),
        ));
    }

    // Deduplicate template id lists.
    r.requires_template_ids = dedup_non_empty(r.requires_template_ids);
    r.hide_after_template_ids = dedup_non_empty(r.hide_after_template_ids);

    // Normalize follow_up_template_id.
    r.follow_up_template_id = r
        .follow_up_template_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let (Some(me), Some(fu)) = (self_id, r.follow_up_template_id.as_deref()) {
        if me == fu {
            return Err(AppError::BadRequest(
                "A template cannot have itself as a follow-up".to_string(),
            ));
        }
    }

    if r.is_empty() {
        Ok(None)
    } else {
        Ok(Some(r))
    }
}

pub fn parse_rules_json(raw: Option<&str>) -> Option<SlackTemplateRules> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    serde_json::from_str::<SlackTemplateRules>(s)
        .ok()
        .filter(|r| !r.is_empty())
}

pub fn serialize_rules_json(rules: &Option<SlackTemplateRules>) -> AppResult<Option<String>> {
    match rules {
        Some(r) if !r.is_empty() => Ok(Some(
            serde_json::to_string(r).map_err(|e| AppError::Internal(e.into()))?,
        )),
        _ => Ok(None),
    }
}

/// Pure evaluation of template visibility and ordering for a given local timestamp.
pub fn evaluate_templates(
    records: Vec<SlackTemplateRecord>,
    sends_today: &[TemplateSendEvent],
    dismissals: &HashMap<String, DateTime<Utc>>,
    now_local: DateTime<FixedOffset>,
) -> Vec<SlackTemplateResponse> {
    let today_date = now_local.date_naive();
    let now_minutes = now_local.hour() * 60 + now_local.minute();
    let today_weekday = weekday_key(now_local.weekday());
    let offset = *now_local.offset();

    // Filter sends to today in the same local offset (defensive against any caller passing extra rows).
    let mut sends_by_tpl: HashMap<&str, Vec<DateTime<Utc>>> = HashMap::new();
    for ev in sends_today {
        let local_dt = ev.sent_at.with_timezone(&offset);
        if local_dt.date_naive() == today_date {
            sends_by_tpl
                .entry(ev.template_id.as_str())
                .or_default()
                .push(ev.sent_at);
        }
    }

    let parsed_rules: Vec<Option<SlackTemplateRules>> = records
        .iter()
        .map(|rec| parse_rules_json(rec.rules_json.as_deref()))
        .collect();

    let name_by_id: HashMap<String, String> = records
        .iter()
        .map(|r| (r.id.clone(), r.name.clone()))
        .collect();

    // Map target follow-up template_id -> latest trigger (sent_at, source_id, source_name).
    let mut latest_trigger_for: HashMap<String, (DateTime<Utc>, String, String)> = HashMap::new();
    for (rec, rules_opt) in records.iter().zip(parsed_rules.iter()) {
        let Some(fu_id) = rules_opt
            .as_ref()
            .and_then(|r| r.follow_up_template_id.as_deref())
        else {
            continue;
        };
        let Some(times) = sends_by_tpl.get(rec.id.as_str()) else {
            continue;
        };
        if let Some(&latest) = times.iter().max() {
            let replace = match latest_trigger_for.get(fu_id) {
                Some((prev_t, _, _)) => latest > *prev_t,
                None => true,
            };
            if replace {
                latest_trigger_for.insert(
                    fu_id.to_string(),
                    (latest, rec.id.clone(), rec.name.clone()),
                );
            }
        }
    }

    let mut out: Vec<(u8, Option<DateTime<Utc>>, i64, String, SlackTemplateResponse)> =
        Vec::with_capacity(records.len());

    for (rec, rules_opt) in records.into_iter().zip(parsed_rules.into_iter()) {
        let my_sends = sends_by_tpl.get(rec.id.as_str());
        let sends_count = my_sends.map(|v| v.len() as u32).unwrap_or(0);
        let latest_my_send = my_sends.and_then(|v| v.iter().max().copied());
        let dismissed_at = dismissals.get(&rec.id).copied();

        // 1. Check active follow-up first.
        let mut active_trigger: Option<(DateTime<Utc>, String, String)> = None;
        if let Some((trig_at, src_id, src_name)) = latest_trigger_for.get(rec.id.as_str()) {
            let sent_after = latest_my_send.is_some_and(|t| t > *trig_at);
            let dismissed_after = dismissed_at.is_some_and(|t| t > *trig_at);
            if !sent_after && !dismissed_after {
                active_trigger = Some((*trig_at, src_id.clone(), src_name.clone()));
            }
        }

        let (suggestion, rank, trig_sort) = if let Some((trig_at, src_id, src_name)) = active_trigger
        {
            (
                SlackTemplateSuggestion {
                    state: SuggestionState::FollowUp,
                    visible: true,
                    reason: Some(format!("Follow-up after {src_name}")),
                    sends_today: sends_count,
                    triggered_by_id: Some(src_id),
                    triggered_by_name: Some(src_name),
                    triggered_at: Some(trig_at.to_rfc3339()),
                },
                0u8,
                Some(trig_at),
            )
        } else if let Some(ref rules) = rules_opt {
            let hidden_reason = evaluate_hidden_reason(
                rules,
                now_minutes,
                today_weekday,
                sends_count,
                &sends_by_tpl,
                &name_by_id,
            );
            if let Some(reason) = hidden_reason {
                (
                    SlackTemplateSuggestion {
                        state: SuggestionState::Hidden,
                        visible: false,
                        reason: Some(reason),
                        sends_today: sends_count,
                        triggered_by_id: None,
                        triggered_by_name: None,
                        triggered_at: None,
                    },
                    2u8,
                    None,
                )
            } else {
                (
                    SlackTemplateSuggestion {
                        state: SuggestionState::Suggested,
                        visible: true,
                        reason: None,
                        sends_today: sends_count,
                        triggered_by_id: None,
                        triggered_by_name: None,
                        triggered_at: None,
                    },
                    1u8,
                    None,
                )
            }
        } else {
            // No rules configured -> always visible.
            (
                SlackTemplateSuggestion {
                    state: SuggestionState::Suggested,
                    visible: true,
                    reason: None,
                    sends_today: sends_count,
                    triggered_by_id: None,
                    triggered_by_name: None,
                    triggered_at: None,
                },
                1u8,
                None,
            )
        };

        let sort_order = rec.sort_order;
        let sort_name = rec.name.to_lowercase();
        let resp = SlackTemplateResponse {
            id: rec.id,
            name: rec.name,
            category: rec.category,
            recipient_id: rec.recipient_id,
            recipient_label: rec.recipient_label,
            body_template: rec.body_template,
            ai_skill_id: rec.ai_skill_id,
            sort_order: rec.sort_order,
            updated_at: rec.updated_at,
            rules: rules_opt,
            suggestion,
        };
        out.push((rank, trig_sort, sort_order, sort_name, resp));
    }

    out.sort_by(|a, b| {
        a.0.cmp(&b.0)
            // Most recently triggered follow-ups first.
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.cmp(&b.3))
    });

    out.into_iter().map(|(_, _, _, _, r)| r).collect()
}

fn evaluate_hidden_reason(
    rules: &SlackTemplateRules,
    now_minutes: u32,
    today_weekday: &str,
    sends_today: u32,
    sends_by_tpl: &HashMap<&str, Vec<DateTime<Utc>>>,
    name_by_id: &HashMap<String, String>,
) -> Option<String> {
    if rules.follow_up_only {
        return Some("Shown after a linked template is sent".to_string());
    }

    if !rules.days_of_week.is_empty() && !rules.days_of_week.iter().any(|d| d == today_weekday) {
        return Some("Not scheduled for today".to_string());
    }

    if !rules.hide_after_template_ids.is_empty() {
        for id in &rules.hide_after_template_ids {
            if sends_by_tpl
                .get(id.as_str())
                .is_some_and(|v| !v.is_empty())
            {
                let label = name_by_id
                    .get(id.as_str())
                    .map(String::as_str)
                    .unwrap_or(id.as_str());
                return Some(format!("Hidden after {label}"));
            }
        }
    }

    if let Some(max) = rules.max_per_day {
        if sends_today >= max {
            return Some("Already sent today".to_string());
        }
    }

    if !rules.requires_template_ids.is_empty() {
        let missing: Vec<&str> = rules
            .requires_template_ids
            .iter()
            .filter(|id| {
                sends_by_tpl
                    .get(id.as_str())
                    .map(|v| v.is_empty())
                    .unwrap_or(true)
            })
            .map(|id| {
                name_by_id
                    .get(id.as_str())
                    .map(String::as_str)
                    .unwrap_or(id.as_str())
            })
            .collect();
        if !missing.is_empty() {
            return Some(format!("Waiting for {}", missing.join(", ")));
        }
    }

    if !rules.time_windows.is_empty() {
        let in_window = rules.time_windows.iter().any(|w| {
            let Ok(start) = parse_hhmm(&w.start, false) else {
                return false;
            };
            let Ok(end) = parse_hhmm(&w.end, true) else {
                return false;
            };
            now_minutes >= start && now_minutes <= end
        });
        if !in_window {
            let windows: Vec<String> = rules
                .time_windows
                .iter()
                .map(|w| format!("{}–{}", w.start, w.end))
                .collect();
            return Some(format!("Active {}", windows.join(", ")));
        }
    }

    None
}

/// Loads all Slack templates from SQLite and evaluates their smart suggestion state.
pub async fn list_evaluated_templates(pool: &SqlitePool) -> AppResult<Vec<SlackTemplateResponse>> {
    let records: Vec<SlackTemplateRecord> =
        sqlx::query_as("SELECT * FROM slack_templates ORDER BY sort_order ASC, name ASC")
            .fetch_all(pool)
            .await?;

    let now_local = Local::now().fixed_offset();
    // Query a generous 36-hour UTC window; exact local-day filtering happens in evaluate_templates.
    let cutoff = (Utc::now() - Duration::hours(36)).to_rfc3339();
    let send_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT template_id, sent_at FROM slack_send_log
         WHERE status = 'sent'
           AND deleted_at IS NULL
           AND template_id IS NOT NULL
           AND sent_at >= ?",
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await?;

    let sends: Vec<TemplateSendEvent> = send_rows
        .into_iter()
        .filter_map(|(template_id, sent_at_raw)| {
            DateTime::parse_from_rfc3339(&sent_at_raw)
                .ok()
                .map(|dt| TemplateSendEvent {
                    template_id,
                    sent_at: dt.with_timezone(&Utc),
                })
        })
        .collect();

    let dismissal_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT template_id, dismissed_at FROM slack_followup_dismissals")
            .fetch_all(pool)
            .await?;

    let mut dismissals = HashMap::new();
    for (tpl_id, raw) in dismissal_rows {
        if let Ok(dt) = DateTime::parse_from_rfc3339(&raw) {
            dismissals.insert(tpl_id, dt.with_timezone(&Utc));
        }
    }

    Ok(evaluate_templates(records, &sends, &dismissals, now_local))
}

pub async fn get_evaluated_template(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<SlackTemplateResponse> {
    let all = list_evaluated_templates(pool).await?;
    all.into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| AppError::NotFound("Slack template not found".to_string()))
}

pub async fn dismiss_followup(pool: &SqlitePool, template_id: &str) -> AppResult<()> {
    let exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM slack_templates WHERE id = ?")
            .bind(template_id)
            .fetch_optional(pool)
            .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Slack template not found".to_string()));
    }
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO slack_followup_dismissals (template_id, dismissed_at) VALUES (?, ?)
         ON CONFLICT(template_id) DO UPDATE SET dismissed_at = excluded.dismissed_at",
    )
    .bind(template_id)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_tpl(id: &str, name: &str, sort_order: i64, rules: Option<SlackTemplateRules>) -> SlackTemplateRecord {
        SlackTemplateRecord {
            id: id.to_string(),
            name: name.to_string(),
            category: "daily".to_string(),
            recipient_id: "C1".to_string(),
            recipient_label: "#engineers".to_string(),
            body_template: name.to_string(),
            ai_skill_id: None,
            sort_order,
            updated_at: "2026-12-21T00:00:00Z".to_string(),
            rules_json: rules.map(|r| serde_json::to_string(&r).unwrap()),
        }
    }

    fn dt(s: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(s).unwrap()
    }

    fn utc(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn morning_evening_and_requires_flow() {
        let gm = mk_tpl(
            "gm",
            "Good Morning",
            1,
            Some(SlackTemplateRules {
                time_windows: vec![TimeWindow { start: "08:00".into(), end: "12:00".into() }],
                max_per_day: Some(1),
                ..Default::default()
            }),
        );
        let leave = mk_tpl(
            "leave",
            "Leaving for today",
            2,
            Some(SlackTemplateRules {
                time_windows: vec![TimeWindow { start: "18:00".into(), end: "23:59".into() }],
                max_per_day: Some(1),
                requires_template_ids: vec!["gm".into()],
                ..Default::default()
            }),
        );

        // 09:30 -> Good Morning suggested, Leaving hidden (waiting for Good Morning).
        let res = evaluate_templates(
            vec![gm.clone(), leave.clone()],
            &[],
            &HashMap::new(),
            dt("2026-12-21T09:30:00+06:00"),
        );
        assert_eq!(res[0].id, "gm");
        assert_eq!(res[0].suggestion.state, SuggestionState::Suggested);
        assert_eq!(res[1].id, "leave");
        assert_eq!(res[1].suggestion.state, SuggestionState::Hidden);

        // After sending Good Morning at 09:35 -> at 14:00 both hidden (GM max/day, Leave outside window).
        let sends = vec![TemplateSendEvent {
            template_id: "gm".into(),
            sent_at: utc("2026-12-21T09:35:00+06:00"),
        }];
        let res = evaluate_templates(
            vec![gm.clone(), leave.clone()],
            &sends,
            &HashMap::new(),
            dt("2026-12-21T14:00:00+06:00"),
        );
        assert!(res.iter().all(|r| r.suggestion.state == SuggestionState::Hidden));

        // At 18:15 -> Leaving for today is suggested!
        let res = evaluate_templates(
            vec![gm.clone(), leave.clone()],
            &sends,
            &HashMap::new(),
            dt("2026-12-21T18:15:00+06:00"),
        );
        assert_eq!(res[0].id, "leave");
        assert_eq!(res[0].suggestion.state, SuggestionState::Suggested);
    }

    #[test]
    fn followup_pins_clears_on_send_and_dismiss_and_resets_next_day() {
        let prayer = mk_tpl(
            "prayer",
            "Prayer Break",
            1,
            Some(SlackTemplateRules {
                time_windows: vec![
                    TimeWindow { start: "12:30".into(), end: "14:30".into() },
                    TimeWindow { start: "16:00".into(), end: "17:30".into() },
                ],
                follow_up_template_id: Some("back".into()),
                hide_after_template_ids: vec!["leave".into()],
                ..Default::default()
            }),
        );
        let back = mk_tpl(
            "back",
            "Back to Desk",
            2,
            Some(SlackTemplateRules {
                follow_up_only: true,
                ..Default::default()
            }),
        );

        // Before sending prayer -> back is hidden, prayer is suggested at 13:15.
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &[],
            &HashMap::new(),
            dt("2026-12-21T13:15:00+06:00"),
        );
        assert_eq!(res[0].id, "prayer");
        assert_eq!(res[0].suggestion.state, SuggestionState::Suggested);
        assert_eq!(res[1].id, "back");
        assert_eq!(res[1].suggestion.state, SuggestionState::Hidden);

        // After sending prayer at 13:15 -> back is pinned at index 0 as FollowUp, prayer still visible below it.
        let mut sends = vec![TemplateSendEvent {
            template_id: "prayer".into(),
            sent_at: utc("2026-12-21T13:15:00+06:00"),
        }];
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &sends,
            &HashMap::new(),
            dt("2026-12-21T13:30:00+06:00"),
        );
        assert_eq!(res[0].id, "back");
        assert_eq!(res[0].suggestion.state, SuggestionState::FollowUp);
        assert_eq!(res[0].suggestion.triggered_by_name.as_deref(), Some("Prayer Break"));
        assert_eq!(res[1].id, "prayer");
        assert_eq!(res[1].suggestion.state, SuggestionState::Suggested);

        // Dismissing at 13:35 hides back.
        let mut dismissals = HashMap::new();
        dismissals.insert("back".to_string(), utc("2026-12-21T13:35:00+06:00"));
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &sends,
            &dismissals,
            dt("2026-12-21T13:40:00+06:00"),
        );
        assert_eq!(res.iter().find(|r| r.id == "back").unwrap().suggestion.state, SuggestionState::Hidden);

        // Sending prayer again at 16:15 re-activates back even with earlier dismissal.
        sends.push(TemplateSendEvent {
            template_id: "prayer".into(),
            sent_at: utc("2026-12-21T16:15:00+06:00"),
        });
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &sends,
            &dismissals,
            dt("2026-12-21T16:20:00+06:00"),
        );
        assert_eq!(res[0].id, "back");
        assert_eq!(res[0].suggestion.state, SuggestionState::FollowUp);

        // Sending back at 16:35 clears it.
        sends.push(TemplateSendEvent {
            template_id: "back".into(),
            sent_at: utc("2026-12-21T16:35:00+06:00"),
        });
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &sends,
            &dismissals,
            dt("2026-12-21T16:36:00+06:00"),
        );
        assert_eq!(res.iter().find(|r| r.id == "back").unwrap().suggestion.state, SuggestionState::Hidden);

        // Next day -> yesterday's unclosed send does not carry over.
        let yesterday_only = vec![TemplateSendEvent {
            template_id: "prayer".into(),
            sent_at: utc("2026-12-21T16:15:00+06:00"),
        }];
        let res = evaluate_templates(
            vec![prayer.clone(), back.clone()],
            &yesterday_only,
            &HashMap::new(),
            dt("2026-12-22T09:00:00+06:00"),
        );
        assert_eq!(res.iter().find(|r| r.id == "back").unwrap().suggestion.state, SuggestionState::Hidden);
    }

    #[test]
    fn days_of_week_and_hide_after_work() {
        // 2026-12-25 is a Friday.
        let jummah = mk_tpl(
            "jummah",
            "Jummah + Lunch",
            1,
            Some(SlackTemplateRules {
                days_of_week: vec!["fri".into()],
                time_windows: vec![TimeWindow { start: "12:30".into(), end: "15:00".into() }],
                hide_after_template_ids: vec!["leave".into()],
                ..Default::default()
            }),
        );
        let res_mon = evaluate_templates(
            vec![jummah.clone()],
            &[],
            &HashMap::new(),
            dt("2026-12-21T13:00:00+06:00"), // Monday
        );
        assert_eq!(res_mon[0].suggestion.state, SuggestionState::Hidden);

        let res_fri = evaluate_templates(
            vec![jummah.clone()],
            &[],
            &HashMap::new(),
            dt("2026-12-25T13:00:00+06:00"), // Friday
        );
        assert_eq!(res_fri[0].suggestion.state, SuggestionState::Suggested);

        // Once "leave" is sent on Friday, jummah hides.
        let sends = vec![TemplateSendEvent {
            template_id: "leave".into(),
            sent_at: utc("2026-12-25T12:45:00+06:00"),
        }];
        let res_after_leave = evaluate_templates(
            vec![jummah],
            &sends,
            &HashMap::new(),
            dt("2026-12-25T13:00:00+06:00"),
        );
        assert_eq!(res_after_leave[0].suggestion.state, SuggestionState::Hidden);
    }

    #[test]
    fn validation_rejects_bad_rules() {
        let bad_window = SlackTemplateRules {
            time_windows: vec![TimeWindow { start: "18:00".into(), end: "09:00".into() }],
            ..Default::default()
        };
        assert!(normalize_and_validate_rules(Some(bad_window), None).is_err());

        let bad_day = SlackTemplateRules {
            days_of_week: vec!["funday".into()],
            ..Default::default()
        };
        assert!(normalize_and_validate_rules(Some(bad_day), None).is_err());

        let self_fu = SlackTemplateRules {
            follow_up_template_id: Some("tpl-1".into()),
            ..Default::default()
        };
        assert!(normalize_and_validate_rules(Some(self_fu), Some("tpl-1")).is_err());

        let zero_max = SlackTemplateRules {
            max_per_day: Some(0),
            ..Default::default()
        };
        assert!(normalize_and_validate_rules(Some(zero_max), None).is_err());
    }
}

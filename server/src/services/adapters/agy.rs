/// CLI flags selecting `mode`; bypass (yolo) also skips every permission prompt.
pub fn mode_args(mode: &str) -> Vec<String> {
    let mut v = vec!["--mode".to_string(), map_mode(mode).to_string()];
    if matches!(mode, "bypass" | "bypassPermissions") {
        v.push("--dangerously-skip-permissions".to_string());
    }
    v
}

pub fn map_mode(mode: &str) -> &'static str {
    match mode {
        "auto" | "bypass" | "bypassPermissions" => "auto",
        "plan" => "plan",
        _ => "accept-edits",
    }
}

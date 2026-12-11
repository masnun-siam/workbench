pub fn map_mode(mode: &str) -> &'static str {
    match mode {
        "auto" => "auto",
        "plan" => "plan",
        _ => "accept-edits",
    }
}

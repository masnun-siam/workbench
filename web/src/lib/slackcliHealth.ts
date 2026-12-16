// @ui-tokens
import type { SlackcliHealth } from "../types";

export type SlackcliTone = "ok" | "warning" | "danger" | "muted";

/** One-line status for the slackcli health row, with a tone for its icon/colour. */
export function slackcliSummary(h: SlackcliHealth | undefined): { tone: SlackcliTone; text: string } {
  if (!h) return { tone: "muted", text: "Status unavailable" };
  if (!h.installed) return { tone: "danger", text: "slackcli is not installed" };
  if (h.auth_ok === false) return { tone: "danger", text: "Login expired. Run slackcli auth login-auto" };
  const parts: string[] = [];
  if (h.auth_ok === true) {
    parts.push(h.workspace_name ? `Signed in to ${h.workspace_name}` : "Signed in");
    if (h.auth_type) parts.push(h.auth_type);
  } else {
    parts.push("Login not checked");
  }
  if (h.update_available === true) {
    parts.push(h.latest_version ? `update ${h.latest_version} available` : "update available");
    return { tone: "warning", text: parts.join(" · ") };
  }
  if (h.update_available == null) parts.push("update status unknown");
  return { tone: h.auth_ok === true ? "ok" : "muted", text: parts.join(" · ") };
}

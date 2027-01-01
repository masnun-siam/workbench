import type { PendingQuestion } from "../types";

/** A tool-permission prompt (allow or deny), not a question the agent asked. */
export function isPermission(pq: PendingQuestion): boolean {
  return pq.source === "claude_permission" || pq.source === "qwen_approval";
}

/** What a permission prompt is about: the command, file or URL, else the whole tool input. */
export function permissionDetail(pq: PendingQuestion): string | null {
  if (!isPermission(pq)) return null;
  const input = (pq.raw as { input?: Record<string, unknown> | null } | null | undefined)?.input;
  if (!input || typeof input !== "object") return null;
  for (const key of ["command", "file_path", "url"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input, null, 2);
}

/** Slack Block Kit helpers. Mirrors the server's `parse_block_kit`: a body is Block Kit when it
 * is a JSON array of typed blocks, or an object with a `blocks` array (and optional `text`). */

export interface KitBlock {
  type: string;
  [k: string]: unknown;
}

export type BlockKitParse =
  | { kind: "text" }
  | { kind: "invalid"; error: string }
  | { kind: "blocks"; blocks: KitBlock[]; fallback?: string };

export function parseBlockKit(body: string): BlockKitParse {
  const t = body.trim();
  if (!t.startsWith("[") && !t.startsWith("{")) return { kind: "text" };
  let val: unknown;
  try {
    val = JSON.parse(t);
  } catch (e) {
    // Placeholders like {{date}} outside strings are not valid JSON; say so plainly.
    return { kind: "invalid", error: e instanceof Error ? e.message : "Invalid JSON" };
  }
  let blocks: unknown;
  let fallback: string | undefined;
  if (Array.isArray(val)) {
    blocks = val;
  } else if (val && typeof val === "object" && Array.isArray((val as { blocks?: unknown }).blocks)) {
    blocks = (val as { blocks: unknown }).blocks;
    const text = (val as { text?: unknown }).text;
    fallback = typeof text === "string" ? text : undefined;
  } else {
    return { kind: "invalid", error: "Expected an array of blocks or an object with a `blocks` array" };
  }
  const arr = blocks as unknown[];
  if (arr.length === 0) return { kind: "invalid", error: "No blocks" };
  if (!arr.every((b) => b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string")) {
    return { kind: "invalid", error: "Every block needs a `type`" };
  }
  return { kind: "blocks", blocks: arr as KitBlock[], fallback };
}

export const BLOCK_KIT_SAMPLE = `[
  {"type": "header", "text": {"type": "plain_text", "text": "Update — {{date}}"}},
  {"type": "section", "text": {"type": "mrkdwn", "text": "{{summary}}"}},
  {"type": "divider"},
  {"type": "context", "elements": [{"type": "mrkdwn", "text": "Sent from Workbench"}]}
]`;

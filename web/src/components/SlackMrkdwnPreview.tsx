// @ui-tokens
import { Fragment, type ReactNode } from "react";
import type { SlackSearchResult } from "../types";
import { angleText, emojiFor } from "../lib/slackText";

const TOKEN =
  /(<[^>\n]+>)|(\{\{\s*[\w.-]+\s*\}\})|(`[^`\n]+`)|((?<![\w*])\*[^*\n]+\*(?![\w*]))|((?<![\w_])_[^_\n]+_(?![\w_]))|((?<![\w~])~[^~\n]+~(?![\w~]))|(:[a-z0-9_+-]+:)/gi;

/** Shortcodes `lib/slackText` does not know yet; checked after `emojiFor`. */
const MORE_EMOJI: Record<string, string> = {
  no_entry: "⛔",
  no_entry_sign: "🚫",
  white_large_square: "⬜",
  black_large_square: "⬛",
  large_blue_circle: "🔵",
  large_yellow_circle: "🟡",
  large_orange_circle: "🟠",
  information_source: "ℹ️",
  stop_sign: "🛑",
};

function inline(text: string, people: SlackSearchResult[] | undefined, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const tok = m[0];
    const k = `${key}-${n++}`;
    if (m[1]) {
      const inner = tok.slice(1, -1);
      const label = angleText(inner, people);
      const target = inner.split("|")[0];
      out.push(
        /^https?:\/\//.test(target) ? (
          <a key={k} href={target} target="_blank" rel="noreferrer" className="text-accent underline">
            {label}
          </a>
        ) : (
          <span key={k} className="rounded bg-accent/15 px-1 text-accent">
            {label}
          </span>
        ),
      );
    } else if (m[2]) {
      out.push(
        <span key={k} className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-caption font-medium text-warning">
          {tok.replace(/[{}\s]/g, "")}
        </span>,
      );
    } else if (m[3]) {
      out.push(
        <code key={k} className="rounded bg-line px-1 font-mono text-caption">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (m[4]) {
      out.push(<strong key={k}>{inline(tok.slice(1, -1), people, k)}</strong>);
    } else if (m[5]) {
      out.push(<em key={k}>{inline(tok.slice(1, -1), people, k)}</em>);
    } else if (m[6]) {
      out.push(<s key={k}>{inline(tok.slice(1, -1), people, k)}</s>);
    } else {
      const code = tok.slice(1, -1);
      const emoji = emojiFor(code) ?? MORE_EMOJI[code.toLowerCase()];
      out.push(emoji ? <span key={k}>{emoji}</span> : tok);
    }
    last = at + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Slack mrkdwn as formatted text: bold, italic, strike, code, links, mentions resolved through `people`, emoji, and each `{{name}}` as a named chip. */
export function SlackMrkdwnPreview({
  text,
  people,
  className = "",
}: {
  text: string;
  people?: SlackSearchResult[];
  className?: string;
}) {
  const parts = text.split(/```([\s\S]*?)```/);
  return (
    <div className={`whitespace-pre-wrap break-words text-body text-fg ${className}`}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="my-1 overflow-x-auto rounded-lg border border-line bg-surface p-2 font-mono text-caption">
            {part.replace(/^\n/, "")}
          </pre>
        ) : (
          <Fragment key={i}>
            {part.split("\n").map((line, j, lines) => (
              <Fragment key={j}>
                {/^>\s?/.test(line) ? (
                  <span className="border-l-2 border-line pl-2 text-fg-muted">{inline(line.replace(/^>\s?/, ""), people, `${i}-${j}`)}</span>
                ) : (
                  inline(line, people, `${i}-${j}`)
                )}
                {j < lines.length - 1 && "\n"}
              </Fragment>
            ))}
          </Fragment>
        ),
      )}
    </div>
  );
}

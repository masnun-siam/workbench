import { useEffect, useState } from "react";
import type { DiffFile, DiffHunk } from "../../types";
import { highlightCode, type CodeTheme, type CodeToken } from "../../lib/shiki";
import { useResolvedTheme } from "../../lib/theme";
import { langFromPath } from "./prUtils";

export type Token = CodeToken;

/** Token lines keyed by `n:<new_line>` (context/add) or `o:<old_line>` (del). */
export type LineTokens = Map<string, Token[]>;

// Shiki (and each grammar) is only fetched the first time a diff is highlighted (lib/shiki.ts).
const cache = new Map<string, LineTokens>();

// Light theme: the GitHub palette drops under 4.5:1 on the green and red diff tints (comments 3.78:1), so darken it.
function tokenize(lines: string[], lang: string, theme: CodeTheme): Promise<Token[][]> {
  return highlightCode(lines.join("\n"), lang, theme).then((rows) =>
    theme === "light"
      ? rows.map((row) => row.map((t) => (t.color ? { ...t, color: `color-mix(in oklab, ${t.color} 70%, black)` } : t)))
      : rows,
  );
}

/**
 * Highlight each hunk twice — the new side (context + additions) and the old side
 * (context + deletions) — so tokens keep their multi-line context instead of being
 * guessed line by line.
 */
async function highlightHunks(hunks: DiffHunk[], lang: string, theme: CodeTheme): Promise<LineTokens> {
  const out: LineTokens = new Map();
  for (const h of hunks) {
    const newSide = h.lines.filter((l) => l.kind === "context" || l.kind === "add");
    const oldSide = h.lines.filter((l) => l.kind === "del");
    const oldWithCtx = h.lines.filter((l) => l.kind === "context" || l.kind === "del");
    const [nt, ot] = await Promise.all([
      tokenize(newSide.map((l) => l.content), lang, theme),
      oldSide.length ? tokenize(oldWithCtx.map((l) => l.content), lang, theme) : Promise.resolve([] as Token[][]),
    ]);
    newSide.forEach((l, i) => {
      if (l.new_line != null && nt[i]) out.set(`n:${l.new_line}`, nt[i]);
    });
    if (oldSide.length) {
      oldWithCtx.forEach((l, i) => {
        if (l.kind === "del" && l.old_line != null && ot[i]) out.set(`o:${l.old_line}`, ot[i]);
      });
    }
  }
  return out;
}

export function useHighlightedFile(file: DiffFile | null, cacheKey: string): LineTokens | null {
  const [tokens, setTokens] = useState<LineTokens | null>(null);
  const theme = useResolvedTheme();
  useEffect(() => {
    setTokens(null);
    if (!file) return;
    const lang = langFromPath(file.new_path);
    if (!lang) return;
    const key = `${theme}:${cacheKey}:${file.new_path}`;
    const hit = cache.get(key);
    if (hit) {
      setTokens(hit);
      return;
    }
    let cancelled = false;
    highlightHunks(file.hunks, lang, theme)
      .then((t) => {
        if (cache.size > 200) cache.clear();
        cache.set(key, t);
        if (!cancelled) setTokens(t);
      })
      .catch(() => {
        /* unknown grammar or load failure: plain text */
      });
    return () => {
      cancelled = true;
    };
  }, [file, cacheKey, theme]);
  return tokens;
}

export function tokenKey(kind: string, oldLine?: number | null, newLine?: number | null): string | null {
  if (kind === "del") return oldLine != null ? `o:${oldLine}` : null;
  return newLine != null ? `n:${newLine}` : null;
}

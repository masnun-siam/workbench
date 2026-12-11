import { useEffect, useState } from "react";
import type { DiffFile, DiffHunk } from "../../types";
import { langFromPath } from "./prUtils";

export interface Token {
  content: string;
  color?: string;
}

/** Token lines keyed by `n:<new_line>` (context/add) or `o:<old_line>` (del). */
export type LineTokens = Map<string, Token[]>;

type ShikiModule = typeof import("shiki");
let shikiPromise: Promise<ShikiModule> | null = null;
// Shiki (and each grammar) is only fetched the first time a diff is highlighted.
const loadShiki = () => (shikiPromise ??= import("shiki"));

const cache = new Map<string, LineTokens>();
const THEME = "github-dark-default";

async function tokenize(lines: string[], lang: string): Promise<Token[][]> {
  const shiki = await loadShiki();
  const res = await shiki.codeToTokens(lines.join("\n"), { lang: lang as never, theme: THEME });
  return res.tokens.map((line) => line.map((t) => ({ content: t.content, color: t.color })));
}

/**
 * Highlight each hunk twice — the new side (context + additions) and the old side
 * (context + deletions) — so tokens keep their multi-line context instead of being
 * guessed line by line.
 */
async function highlightHunks(hunks: DiffHunk[], lang: string): Promise<LineTokens> {
  const out: LineTokens = new Map();
  for (const h of hunks) {
    const newSide = h.lines.filter((l) => l.kind === "context" || l.kind === "add");
    const oldSide = h.lines.filter((l) => l.kind === "del");
    const oldWithCtx = h.lines.filter((l) => l.kind === "context" || l.kind === "del");
    const [nt, ot] = await Promise.all([
      tokenize(newSide.map((l) => l.content), lang),
      oldSide.length ? tokenize(oldWithCtx.map((l) => l.content), lang) : Promise.resolve([] as Token[][]),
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
  useEffect(() => {
    setTokens(null);
    if (!file) return;
    const lang = langFromPath(file.new_path);
    if (!lang) return;
    const key = `${cacheKey}:${file.new_path}`;
    const hit = cache.get(key);
    if (hit) {
      setTokens(hit);
      return;
    }
    let cancelled = false;
    highlightHunks(file.hunks, lang)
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
  }, [file, cacheKey]);
  return tokens;
}

export function tokenKey(kind: string, oldLine?: number | null, newLine?: number | null): string | null {
  if (kind === "del") return oldLine != null ? `o:${oldLine}` : null;
  return newLine != null ? `n:${newLine}` : null;
}

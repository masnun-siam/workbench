/**
 * Small fuzzy matcher for the command palette. A contiguous substring beats a scattered
 * subsequence; matches at the start of a word ("gh pr" → "GitHub PRs") score higher.
 */

export interface FuzzyMatch {
  score: number;
  /** Matched character positions in the text, ascending. */
  indices: number[];
}

const BOUNDARY = /[\s\-_/.:#@()[\]]/;

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1];
  if (BOUNDARY.test(prev)) return true;
  // camelCase / PascalCase hump
  return prev === prev.toLowerCase() && text[i] !== text[i].toLowerCase();
}

/** Match `query` against `text`; null when not every query character is found in order. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const lower = text.toLowerCase();

  const at = lower.indexOf(q);
  if (at >= 0) {
    const indices = Array.from({ length: q.length }, (_, k) => at + k);
    const startBonus = at === 0 ? 40 : isWordStart(text, at) ? 25 : 0;
    const exact = lower.length === q.length ? 30 : 0;
    return { score: 100 + startBonus + exact - Math.min(at, 30) * 0.5 - (lower.length - q.length) * 0.05, indices };
  }

  // Subsequence: each query char in order, preferring word starts.
  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prevMatch = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    if (ch === " ") continue;
    // Prefer the next word start holding this char; else the next occurrence.
    let found = -1;
    for (let k = ti; k < lower.length; k++) {
      if (lower[k] === ch && isWordStart(text, k)) {
        found = k;
        break;
      }
    }
    const plain = lower.indexOf(ch, ti);
    if (plain < 0) return null;
    // Only jump to a word start when it is not far past the plain hit or the plain hit breaks a run.
    if (found < 0 || (plain === prevMatch + 1 && plain < found)) found = plain;
    score += 1;
    if (isWordStart(text, found)) score += 8;
    if (found === prevMatch + 1) score += 5;
    score -= Math.min(found - ti, 10) * 0.3;
    indices.push(found);
    prevMatch = found;
    ti = found + 1;
  }
  // A scattered match must start at a word ("stng" → Settings), or it is noise ("term" in "Default permission").
  if (indices.length === 0 || !isWordStart(text, indices[0])) return null;
  return { score, indices };
}

/**
 * Score a palette row: the whole query fuzzily against the label first; otherwise every
 * word must match the label fuzzily or appear in `extra` (sub, group, keywords).
 */
export function scoreText(query: string, label: string, extra = ""): FuzzyMatch | null {
  const q = query.trim();
  if (!q) return { score: 0, indices: [] };
  const whole = fuzzyMatch(q, label);
  if (whole && whole.score >= 10) return whole;

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = extra.toLowerCase();
  let score = 0;
  const indices = new Set<number>();
  for (const w of words) {
    const m = fuzzyMatch(w, label);
    if (m && m.score >= 5) {
      score += m.score * 0.6;
      m.indices.forEach((i) => indices.add(i));
    } else if (hay.includes(w)) {
      score += 12;
    } else {
      return whole;
    }
  }
  return { score, indices: [...indices].sort((a, b) => a - b) };
}

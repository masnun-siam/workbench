#!/usr/bin/env node
// Style lint for the web app (FR-4, FR-8, FR-14; epic #1 D25). Plain Node, no dependencies.
//
// Files whose first line is `// @ui-tokens` may not use:
//   - text below 12px: text-[Npx] with N < 12, text-[0.Nrem] below 0.75rem; text-hint and
//     text-[11px] only inside a <kbd …> opening tag (keyboard-hint chips);
//   - raw palette classes (bg-zinc-800, hover:text-rose-400/50 …): use the semantic tokens;
//   - window.confirm: use useConfirm() from lib/confirm;
//   - toLocaleString / toLocaleDateString / toLocaleTimeString / Intl.DateTimeFormat: use lib/format.
// Every file: a class string with `control` or `control-lg` (fixed control height, index.css) may not also set
// vertical padding or a height (py-*, pt-*, pb-*, h-*, min-h-*, max-h-*), which would fight it.
// Every other file: a line added since the merge base with main may not add text below 12px.
// Without git or a merge base that part is skipped with a notice.
//
// Usage: node web/scripts/check-styles.mjs [--root <dir to scan>] [--base <git ref>]
// Exits 1 and prints `file:line: message` for each finding.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OPT_IN = "// @ui-tokens";
const HUES =
  "zinc|slate|gray|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const PALETTE = new RegExp(`(?<![\\w-])((?:[\\w-]+:)*[a-z]+(?:-[a-z]+)*)-(${HUES})-(\\d+)(?:\\/\\d+)?(?![\\w-])`, "g");
const TEXT_PX = /(?<![\w-])text-\[(\d+(?:\.\d+)?)px\]/g;
const TEXT_REM = /(?<![\w-])text-\[(\d*\.?\d+)rem\]/g;
const TEXT_HINT = /(?<![\w-])text-hint(?![\w-])/g;
const CLASS_STRING = /"[^"\n]*"|`[^`]{0,800}`/g; // bounded: a stray backtick (in a regex) must not pair across the file
const CONTROL = /(?<![\w-])control(?:-lg)?(?![\w-])/;
const CONTROL_CLASH = /(?<![\w\[-])(?:[\w-]+:)*(?:py|pt|pb|h|min-h|max-h)-[\w.\[\]]+/g;
const KBD_OPEN = /<kbd\b[^>]*>/g;
const BANNED = [
  [/\bwindow\.confirm\s*\(/g, "window.confirm", "use useConfirm() from lib/confirm"],
  [/\.toLocaleString\s*\(/g, "toLocaleString", "use formatNumber / formatTime from lib/format"],
  [/\.toLocaleDateString\s*\(/g, "toLocaleDateString", "use formatTime / formatLongDate from lib/format"],
  [/\.toLocaleTimeString\s*\(/g, "toLocaleTimeString", "use formatTime / formatFullTime from lib/format"],
  [/\bIntl\.DateTimeFormat\b/g, "Intl.DateTimeFormat", "use lib/format"],
];

const TOKEN_FOR_HUE = {
  red: "danger", rose: "danger", orange: "warning", amber: "warning", yellow: "warning",
  green: "success", emerald: "success", lime: "success", teal: "success",
  indigo: "accent", violet: "accent", purple: "accent", blue: "accent", sky: "accent", cyan: "accent", fuchsia: "accent", pink: "accent",
};

function tokenHint(prefix, hue) {
  const utility = prefix.split(":").pop();
  const base = utility.split("-")[0];
  if (TOKEN_FOR_HUE[hue]) return `${utility}-${TOKEN_FOR_HUE[hue]}`;
  if (base === "bg") return "bg-surface or bg-raised";
  if (base === "text" || base === "placeholder") return `${utility}-fg or ${utility}-fg-muted`;
  return `${utility}-line`;
}

function parseArgs(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = { root: resolve(here, "../src"), base: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") args.root = resolve(argv[++i]);
    else if (argv[i] === "--base") args.base = argv[++i];
  }
  // git prints real paths (macOS /var → /private/var); compare like with like.
  args.root = realpathSync(args.root);
  return args;
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" ? [] : walk(p);
    // Tests are not UI, and their fixtures quote the very classes this check bans.
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

function lineAt(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function kbdSpans(text) {
  return [...text.matchAll(KBD_OPEN)].map((m) => [m.index, m.index + m[0].length]);
}

const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b);

/** Sub-12px text findings in `text`, as [index, class, message]. */
function smallText(text) {
  const spans = kbdSpans(text);
  const out = [];
  for (const m of text.matchAll(TEXT_PX)) {
    const px = Number(m[1]);
    if (px >= 12) continue;
    if (px === 11 && inSpans(spans, m.index)) continue;
    out.push([m.index, m[0], `${m[0]} is below 12px; use text-caption (12px), or text-hint inside a <kbd>`]);
  }
  for (const m of text.matchAll(TEXT_REM)) {
    if (Number(m[1]) >= 0.75) continue;
    out.push([m.index, m[0], `${m[0]} is below 0.75rem (12px); use text-caption`]);
  }
  for (const m of text.matchAll(TEXT_HINT)) {
    if (inSpans(spans, m.index)) continue;
    out.push([m.index, m[0], "text-hint (11px) is only for <kbd> keyboard hints; use text-caption (12px)"]);
  }
  return out;
}

/** Class strings that pair `control` with a vertical padding or height class. */
function controlClash(text) {
  const out = [];
  for (const m of text.matchAll(CLASS_STRING)) {
    if (!CONTROL.test(m[0])) continue;
    for (const c of m[0].matchAll(CONTROL_CLASH)) {
      if (/^(?:[\w-]+:)*h-(?:full|auto)$/.test(c[0])) continue;
      out.push([m.index + c.index, c[0], `${c[0]} fights \`control\` (fixed control height); drop it`]);
    }
  }
  return out;
}

function checkOptedIn(text) {
  const out = smallText(text);
  for (const m of text.matchAll(PALETTE)) {
    out.push([m.index, m[0], `raw palette class ${m[0]}; use a token: ${tokenHint(m[1], m[2])}`]);
  }
  for (const [re, name, fix] of BANNED) {
    for (const m of text.matchAll(re)) out.push([m.index, name, `${name} is not allowed here; ${fix}`]);
  }
  return out;
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/** Lines added since the merge base with main, as Map<absolute path, Set<line>>; null if unavailable. */
function addedLines(root, baseRef) {
  try {
    const candidates = baseRef ? [baseRef] : ["origin/main", "main"];
    let base = null;
    for (const ref of candidates) {
      try {
        base = git(root, ["merge-base", "HEAD", ref]).trim();
        break;
      } catch {
        /* try the next ref */
      }
    }
    if (!base) return null;
    const top = git(root, ["rev-parse", "--show-toplevel"]).trim();
    // Working tree against the merge base, so uncommitted edits count too; untracked files are new.
    const diff = git(root, ["diff", "-U0", "--no-color", base, "--", "."]);
    const added = new Map();
    let file = null;
    for (const line of diff.split("\n")) {
      if (line.startsWith("+++ ")) {
        file = line === "+++ /dev/null" ? null : resolve(top, line.slice(6));
      } else if (file && line.startsWith("@@")) {
        const m = /\+(\d+)(?:,(\d+))?/.exec(line);
        const start = Number(m[1]);
        const count = m[2] === undefined ? 1 : Number(m[2]);
        const set = added.get(file) ?? new Set();
        for (let i = 0; i < count; i++) set.add(start + i);
        added.set(file, set);
      }
    }
    const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "--full-name", "--", "."]);
    for (const f of untracked.split("\n").filter(Boolean)) added.set(resolve(top, f), "all");
    return added;
  } catch {
    return null;
  }
}

function main() {
  const { root, base } = parseArgs(process.argv.slice(2));
  const files = walk(root);
  const added = addedLines(root, base);
  if (!added) {
    console.log("check-styles: no git merge base with main; skipped the added-lines check for files without // @ui-tokens");
  }
  const findings = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const rel = relative(process.cwd(), file);
    for (const [i, , msg] of controlClash(text)) findings.push(`${rel}:${lineAt(text, i)}: ${msg}`);
    if (text.split("\n", 1)[0].trim() === OPT_IN) {
      for (const [i, , msg] of checkOptedIn(text)) findings.push(`${rel}:${lineAt(text, i)}: ${msg}`);
      continue;
    }
    const lines = added?.get(file);
    if (!lines) continue;
    for (const [i, , msg] of smallText(text)) {
      const n = lineAt(text, i);
      if (lines === "all" || lines.has(n)) findings.push(`${rel}:${n}: ${msg} (new line)`);
    }
  }
  if (findings.length) {
    console.error(findings.join("\n"));
    console.error(`check-styles: ${findings.length} finding${findings.length === 1 ? "" : "s"}`);
    process.exit(1);
  }
  console.log(`check-styles: ${files.length} files OK`);
}

main();

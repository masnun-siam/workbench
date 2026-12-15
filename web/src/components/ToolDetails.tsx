// @ui-tokens
/**
 * Readable rendering of a tool call's input and output, for the run transcript and the
 * front-door chat. Inputs become labelled fields (paths, text, an Edit's before/after) and
 * JSON values become an indented key/value outline, never a raw JSON dump.
 */

export type ToolField =
  | { kind: "path"; label: string; value: string }
  | { kind: "inline"; label: string; value: string }
  | { kind: "block"; label: string; value: string }
  | { kind: "diff"; label: string; before: string; after: string };

const PATH_KEYS = new Set([
  "file_path",
  "path",
  "notebook_path",
  "cwd",
  "Path",
  "AbsolutePath",
  "TargetFile",
  "DirectoryPath",
  "SearchPath",
]);
const DIFF_PAIRS: [string, string][] = [
  ["old_string", "new_string"],
  ["old_str", "new_str"],
  ["TargetContent", "ReplacementContent"],
];
const INLINE_MAX = 100;

/** `file_path` → "file path", `TargetFile` → "target file". */
export function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isScalar(v: unknown): boolean {
  return v === null || ["string", "number", "boolean"].includes(typeof v);
}

/**
 * An indented outline of any JSON value: `key: value` lines, `- ` list items, multi-line
 * strings indented under their key. No braces, quotes or commas.
 */
export function toReadable(value: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  if (value === null || value === undefined) return `${pad}—`;
  if (typeof value === "string") {
    return value
      .split("\n")
      .map((l) => `${pad}${l}`)
      .join("\n");
  }
  if (typeof value !== "object") return `${pad}${String(value)}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}(none)`;
    return value
      .map((item) => {
        if (isScalar(item) && !(typeof item === "string" && item.includes("\n"))) {
          return `${pad}- ${item === null ? "—" : String(item)}`;
        }
        const body = toReadable(item, indent + 1);
        return `${pad}- ${body.slice(pad.length + 2)}`;
      })
      .join("\n");
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return `${pad}(empty)`;
  return entries
    .map(([k, v]) => {
      if (isScalar(v) && !(typeof v === "string" && v.includes("\n"))) {
        return `${pad}${k}: ${v === null ? "—" : String(v)}`;
      }
      if (Array.isArray(v) && v.length === 0) return `${pad}${k}: (none)`;
      if (isPlainObject(v) && Object.keys(v).length === 0) return `${pad}${k}: (empty)`;
      return `${pad}${k}:\n${toReadable(v, indent + 1)}`;
    })
    .join("\n");
}

/** A tool's output text, with a JSON object or array turned into a readable outline. */
export function formatToolOutput(text: string): string {
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return text;
  try {
    const parsed: unknown = JSON.parse(t);
    if (parsed && typeof parsed === "object") return toReadable(parsed);
  } catch {
    // Not JSON after all: show it as written.
  }
  return text;
}

/** The labelled fields of a tool call's input, in input order. */
export function describeToolInput(input: unknown): ToolField[] {
  if (!isPlainObject(input)) {
    return input === undefined || input === null ? [] : [{ kind: "block", label: "input", value: toReadable(input) }];
  }
  const fields: ToolField[] = [];
  const used = new Set<string>();
  for (const [beforeKey, afterKey] of DIFF_PAIRS) {
    const before = input[beforeKey];
    const after = input[afterKey];
    if (typeof before === "string" && typeof after === "string") {
      fields.push({ kind: "diff", label: "change", before, after });
      used.add(beforeKey);
      used.add(afterKey);
    }
  }
  for (const [key, value] of Object.entries(input)) {
    if (used.has(key) || value === undefined || value === null || value === "") continue;
    const label = humanizeKey(key);
    if (typeof value === "string") {
      if (PATH_KEYS.has(key) && !value.includes("\n")) {
        fields.push({ kind: "path", label, value });
      } else if (value.includes("\n") || value.length > INLINE_MAX) {
        fields.push({ kind: "block", label, value });
      } else {
        fields.push({ kind: "inline", label, value });
      }
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push({ kind: "inline", label, value: String(value) });
    } else if (Array.isArray(value) && value.every((v) => isScalar(v)) && value.join(", ").length <= INLINE_MAX) {
      fields.push({ kind: "inline", label, value: value.length ? value.join(", ") : "(none)" });
    } else {
      fields.push({ kind: "block", label, value: toReadable(value) });
    }
  }
  // Diffs read best after the file they change.
  return [...fields.filter((f) => f.kind !== "diff"), ...fields.filter((f) => f.kind === "diff")];
}

function DiffBlock({ before, after }: { before: string; after: string }) {
  const lines = (s: string) => (s === "" ? [] : s.split("\n"));
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface/60 p-2 font-mono text-caption">
      {lines(before).map((l, i) => (
        <div key={`b${i}`} className="bg-danger/10 text-danger">
          - {l}
        </div>
      ))}
      {lines(after).map((l, i) => (
        <div key={`a${i}`} className="bg-success/10 text-success">
          + {l}
        </div>
      ))}
    </pre>
  );
}

/** A tool call's input as labelled fields. */
export function ToolInputView({ input, compact = false }: { input: unknown; compact?: boolean }) {
  const fields = describeToolInput(input);
  if (fields.length === 0) {
    return <div className="text-caption text-fg-muted">(no arguments)</div>;
  }
  const blockMax = compact ? "max-h-32" : "max-h-48";
  return (
    <dl className="space-y-1.5 text-caption">
      {fields.map((f, i) => (
        <div
          key={`${f.label}${i}`}
          className={f.kind === "inline" || f.kind === "path" ? "flex min-w-0 items-baseline gap-2" : "space-y-1"}
        >
          <dt className="shrink-0 text-fg-muted">{f.label}</dt>
          <dd className="min-w-0">
            {f.kind === "path" && <span className="break-all font-mono text-fg">{f.value}</span>}
            {f.kind === "inline" && <span className="break-words text-fg">{f.value}</span>}
            {f.kind === "block" && (
              <pre
                className={`${blockMax} overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface/60 p-2 font-mono text-caption text-fg`}
              >
                {f.value}
              </pre>
            )}
            {f.kind === "diff" && <DiffBlock before={f.before} after={f.after} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

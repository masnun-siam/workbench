// @ui-tokens
import { Copy } from "lucide-react";
import { IconButton } from "../ui/IconButton";

/** `[a, b]` as chips; null when the value is not an inline array. */
function parseArray(value: string): string[] | null {
  const m = /^\[(.*)\]$/.exec(value.trim());
  if (!m) return null;
  return m[1]
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

const isPath = (v: string) => /^(~\/|\/|\.{1,2}\/|[A-Za-z]:\\)/.test(v.trim());

/** Frontmatter as a collapsed "Properties" block: arrays as chips, paths monospace with Copy (D-22). */
export function PropertiesBlock({ entries }: { entries: [string, string][] }) {
  if (entries.length === 0) return null;
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
  };
  return (
    <details className="rounded-xl border border-line bg-raised/60 px-3 py-2">
      <summary className="hit-target cursor-pointer text-body font-medium text-fg">
        Properties <span className="text-caption font-normal text-fg-muted">({entries.length})</span>
      </summary>
      <dl className="mt-2 space-y-2">
        {entries.map(([k, v]) => {
          const items = parseArray(v);
          return (
            <div key={k} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-caption">
              <dt className="w-28 shrink-0 font-semibold text-fg-muted">{k}</dt>
              <dd className="min-w-0 flex-1 text-fg">
                {items ? (
                  <span className="flex flex-wrap gap-1">
                    {items.map((it) => (
                      <span key={it} className="rounded-full border border-line bg-surface px-2 py-0.5">
                        {it}
                      </span>
                    ))}
                  </span>
                ) : isPath(v) ? (
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 break-all font-mono">{v}</span>
                    <IconButton label={`Copy ${k}`} onClick={() => copy(v)}>
                      <Copy className="h-3.5 w-3.5" aria-hidden />
                    </IconButton>
                  </span>
                ) : (
                  <span className="break-words">{v}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </details>
  );
}

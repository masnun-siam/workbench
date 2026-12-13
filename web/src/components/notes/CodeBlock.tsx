// @ui-tokens
import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { useToast, type ToastApi } from "../../lib/toast";
import { useResolvedTheme } from "../../lib/theme";
import { highlightCode, LANGUAGES, type CodeToken } from "../../lib/shiki";

const ALIASES: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  mjs: "javascript",
  py: "python",
  rs: "rust",
  rb: "ruby",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  yml: "yaml",
  md: "markdown",
  dockerfile: "docker",
  makefile: "make",
  "c++": "cpp",
  "c#": "csharp",
  cs: "csharp",
  kt: "kotlin",
  tf: "hcl",
};

/** The Shiki grammar name for a fence language, or null when there is none. */
export function grammarFor(lang: string | null): string | null {
  if (!lang) return null;
  const l = lang.toLowerCase();
  const name = ALIASES[l] ?? l;
  return name in LANGUAGES ? name : null;
}

/** `useToast`, or null outside a provider (markdown renders in places without one). */
function useOptionalToast(): ToastApi | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useToast();
  } catch {
    return null;
  }
}

/** A fenced code block: language label, Copy, highlighting loaded on demand (plain text until then). */
export function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const theme = useResolvedTheme();
  const toast = useOptionalToast();
  const [tokens, setTokens] = useState<CodeToken[][] | null>(null);
  const grammar = grammarFor(lang);

  useEffect(() => {
    setTokens(null);
    if (!grammar) return;
    let cancelled = false;
    highlightCode(code, grammar, theme)
      .then((t) => {
        if (!cancelled) setTokens(t);
      })
      .catch(() => {
        /* stays plain text */
      });
    return () => {
      cancelled = true;
    };
  }, [code, grammar, theme]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast?.info("Copied code");
    } catch {
      toast?.error("Could not copy to the clipboard");
    }
  };

  return (
    <div className="my-2 max-w-full overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-raised pl-3 pr-1">
        <span className="font-mono text-caption text-fg-muted">{lang || "text"}</span>
        <IconButton label="Copy code" onClick={copy}>
          <Copy className="h-3.5 w-3.5" aria-hidden />
        </IconButton>
      </div>
      <pre className="max-w-full overflow-x-auto p-3 font-mono text-caption text-fg">
        <code className="whitespace-pre">
          {tokens
            ? tokens.map((line, i) => (
                <span key={i}>
                  {line.map((t, j) => (
                    <span key={j} style={t.color ? { color: t.color } : undefined}>
                      {t.content}
                    </span>
                  ))}
                  {i < tokens.length - 1 ? "\n" : ""}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
}

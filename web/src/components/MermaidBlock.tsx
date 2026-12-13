import { useEffect, useId, useRef, useState } from "react";
import { useResolvedTheme, type ResolvedTheme } from "../lib/theme";

type MermaidModule = typeof import("mermaid");
type Mermaid = MermaidModule["default"];

let mermaidPromise: Promise<Mermaid> | null = null;
let renderCounter = 0;

/** Diagram colours per theme (FR-5): the surface, raised and accent tokens' values. */
const MERMAID_THEMES: Record<ResolvedTheme, { theme: "dark" | "default"; themeVariables: Record<string, string | boolean> }> = {
  dark: {
    theme: "dark",
    themeVariables: {
      darkMode: true,
      background: "#09090b",
      primaryColor: "#27272a",
      primaryTextColor: "#e4e4e7",
      primaryBorderColor: "#6366f1",
      lineColor: "#71717a",
      secondaryColor: "#18181b",
      tertiaryColor: "#18181b",
    },
  },
  light: {
    theme: "default",
    themeVariables: {
      darkMode: false,
      background: "#fcfcfc",
      primaryColor: "#e4e4e7",
      primaryTextColor: "#18181b",
      primaryBorderColor: "#4f46e5",
      lineColor: "#52525b",
      secondaryColor: "#f4f4f5",
      tertiaryColor: "#f4f4f5",
    },
  },
};

function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import("mermaid").then((mod) => mod.default);
  return mermaidPromise;
}

/** Mermaid keeps one global config, so set the theme right before each render. */
function configure(mermaid: Mermaid, theme: ResolvedTheme) {
  const t = MERMAID_THEMES[theme];
  mermaid.initialize({
    startOnLoad: false,
    theme: t.theme,
    securityLevel: "strict",
    suppressErrorRendering: true,
    themeVariables: { ...t.themeVariables, fontFamily: "ui-sans-serif, system-ui, sans-serif" },
  });
}

interface MermaidBlockProps {
  chart: string;
}

export function MermaidBlock({ chart }: MermaidBlockProps) {
  const reactId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const bindFunctionsRef = useRef<((element: Element) => void) | undefined>(undefined);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const theme = useResolvedTheme();

  useEffect(() => {
    let cancelled = false;
    const trimmed = chart.trim();
    if (!trimmed) {
      bindFunctionsRef.current = undefined;
      setSvg(null);
      setError(null);
      return;
    }

    const safeId = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}-${++renderCounter}`;

    loadMermaid()
      .then(async (mermaid) => {
        configure(mermaid, theme);
        const result = await mermaid.render(safeId, trimmed);
        if (cancelled) return;
        bindFunctionsRef.current = result.bindFunctions;
        setSvg(result.svg);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // Clean up any temporary element mermaid may have left in the DOM.
        document.getElementById(`d${safeId}`)?.remove();
        document.getElementById(safeId)?.remove();
        bindFunctionsRef.current = undefined;
        setSvg(null);
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [chart, reactId, theme]);

  useEffect(() => {
    if (!showSource && svg && containerRef.current && bindFunctionsRef.current) {
      bindFunctionsRef.current(containerRef.current);
    }
  }, [svg, showSource]);

  if (error) {
    return (
      <div className="my-2 rounded-lg border border-amber-500/30 bg-zinc-950 p-3">
        <div className="mb-2 flex items-center justify-between gap-2 text-xs text-amber-400">
          <span>Mermaid render error</span>
        </div>
        <p className="mb-2 font-mono text-caption text-amber-300/80 whitespace-pre-wrap break-words">
          {error}
        </p>
        <pre className="max-w-full overflow-x-auto rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-xs text-zinc-300">
          <code>{chart}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="my-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-caption font-medium uppercase tracking-wider text-zinc-500">
          mermaid
        </span>
        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          className="rounded px-1.5 py-0.5 text-caption text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
        >
          {showSource ? "Diagram" : "Source"}
        </button>
      </div>
      {showSource ? (
        <pre className="max-w-full overflow-x-auto font-mono text-xs text-zinc-200">
          <code className="whitespace-pre">{chart}</code>
        </pre>
      ) : svg ? (
        <div
          ref={containerRef}
          className="overflow-x-auto [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="py-4 text-center text-xs text-zinc-500">
          Rendering diagram...
        </div>
      )}
    </div>
  );
}

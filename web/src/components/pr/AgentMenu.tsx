import { useEffect, useRef, useState } from "react";
import { Bot, ChevronDown, Play } from "lucide-react";
import type { Engine, PermissionMode } from "../../types";

export interface PrAgent {
  id: string;
  label: string;
  hint: string;
  skill_id: string;
  /** builds the skill prompt; `mode` is only used by pr-grind */
  prompt: (pr: { number: number; url: string }, mode: "simple" | "full") => string;
  title: (n: number) => string;
  dot: string;
  hasMode?: boolean;
}

export const PR_AGENTS: PrAgent[] = [
  {
    id: "review",
    label: "Review PR",
    hint: "/blubird:pr-review — evidence-backed findings and a verdict",
    skill_id: "blubird:pr-review",
    prompt: (pr) => `${pr.number}`,
    title: (n) => `PR Review #${n}`,
    dot: "text-indigo-400",
  },
  {
    id: "fix",
    label: "Fix review comments",
    hint: "/blubird:pr-review --fix — answer every comment, get CI green, set ready",
    skill_id: "blubird:pr-review",
    prompt: (pr) => `${pr.number} --fix`,
    title: (n) => `Fix review comments #${n}`,
    dot: "text-rose-400",
  },
  {
    id: "qa",
    label: "QA review",
    hint: "/blubird:qa-review — test locally like QA, pass/fail with evidence",
    skill_id: "blubird:qa-review",
    prompt: (pr) => pr.url,
    title: (n) => `QA Review #${n}`,
    dot: "text-emerald-400",
  },
  {
    id: "grind",
    label: "Grind PR",
    hint: "/pr-grind — drive the Slack reviewer loop until approved",
    skill_id: "workflow:pr-grind",
    prompt: (pr, mode) => `${pr.url} --mode ${mode}`,
    title: (n) => `PR Grind #${n}`,
    dot: "text-amber-400",
    hasMode: true,
  },
];

export interface LaunchOptions {
  engine: Engine;
  permission_mode: PermissionMode;
  mode: "simple" | "full";
}

interface Props {
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onLaunch: (agent: PrAgent, opts: LaunchOptions) => Promise<void>;
  /** opened from the keyboard shortcut */
  openSignal?: number;
  /** jev's pick of the most fitting action (id of PR_AGENTS), already confidence-filtered */
  suggestion?: { kind: string; confidence: number } | null;
}

export function AgentMenu({ defaultEngine, defaultPermissionMode, onLaunch, openSignal, suggestion }: Props) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<PrAgent | null>(null);
  const [opts, setOpts] = useState<LaunchOptions>({ engine: defaultEngine, permission_mode: defaultPermissionMode, mode: "simple" });
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setPicked(null);
      }
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setPicked(null);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const pick = (a: PrAgent) => {
    setPicked(a);
    setOpts({ engine: defaultEngine, permission_mode: defaultPermissionMode, mode: "simple" });
  };

  const launch = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await onLaunch(picked, opts);
      setOpen(false);
      setPicked(null);
    } finally {
      setBusy(false);
    }
  };

  const seg = (on: boolean) =>
    `flex-1 rounded-md px-2 py-1.5 md:py-1 text-[11px] ${on ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"}`;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => {
          setOpen((v) => !v);
          setPicked(null);
        }}
        aria-expanded={open}
        className="inline-flex min-h-10 md:min-h-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
        title="Run an agent on this PR (g)"
      >
        <Bot className="h-3.5 w-3.5 text-indigo-400" /> Run agent <ChevronDown className="h-3 w-3" />
        {suggestion && !open && <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" title={`jev suggests: ${suggestion.kind}`} />}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-[min(20rem,calc(100vw-2rem))] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-h-[70vh] max-sm:overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950 p-1.5 shadow-2xl">
          {!picked ? (
            PR_AGENTS.map((a) => (
              <button
                key={a.id}
                onClick={() => pick(a)}
                className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-zinc-900 ${
                  suggestion?.kind === a.id ? "bg-indigo-500/10 ring-1 ring-indigo-500/30" : ""
                }`}
              >
                <Play className={`mt-0.5 h-3 w-3 shrink-0 ${a.dot}`} />
                <span className="min-w-0">
                  <span className="block text-xs text-zinc-100">
                    {a.label}
                    {suggestion?.kind === a.id && (
                      <span className="ml-1.5 rounded bg-indigo-500/20 px-1 text-[9px] text-indigo-200" title={`jev ${suggestion.confidence.toFixed(2)}`}>
                        suggested
                      </span>
                    )}
                  </span>
                  <span className="block text-[10px] text-zinc-500">{a.hint}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="space-y-2.5 p-2">
              <div className="text-xs font-semibold text-zinc-100">{picked.label}</div>
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wide text-zinc-500">Engine</div>
                <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1">
                  {(["claude", "agy"] as Engine[]).map((e) => (
                    <button key={e} className={seg(opts.engine === e)} onClick={() => setOpts({ ...opts, engine: e })}>
                      {e}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wide text-zinc-500">Permission mode</div>
                <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1">
                  {(["accept-edits", "auto", "plan", "bypass"] as PermissionMode[]).map((m) => (
                    <button key={m} className={seg(opts.permission_mode === m)} onClick={() => setOpts({ ...opts, permission_mode: m })}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              {picked.hasMode && (
                <div>
                  <div className="mb-1 text-[10px] uppercase tracking-wide text-zinc-500">Grind mode</div>
                  <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1">
                    {(["simple", "full"] as const).map((m) => (
                      <button key={m} className={seg(opts.mode === m)} onClick={() => setOpts({ ...opts, mode: m })}>
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex justify-between gap-2 pt-1">
                <button onClick={() => setPicked(null)} className="min-h-10 md:min-h-0 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300">
                  Back
                </button>
                <button
                  onClick={launch}
                  disabled={busy}
                  className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Play className="h-3 w-3" /> {busy ? "Launching…" : "Launch"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

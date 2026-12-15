// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { Bot, ChevronDown, Play } from "lucide-react";
import type { Engine, PermissionMode } from "../../types";
import { useAgents } from "../../lib/agents";
import { useDialogLayer } from "../ui/Dialog";
import { PermissionModeChip } from "../ui/PermissionModeChip";
import { PermissionModeSelect } from "../ui/PermissionModeSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Tooltip } from "../ui/Tooltip";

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
    dot: "text-accent",
  },
  {
    id: "fix",
    label: "Fix review comments",
    hint: "/blubird:pr-review --fix — answer every comment, get CI green, set ready",
    skill_id: "blubird:pr-review",
    prompt: (pr) => `${pr.number} --fix`,
    title: (n) => `Fix review comments #${n}`,
    dot: "text-danger",
  },
  {
    id: "qa",
    label: "QA review",
    hint: "/blubird:qa-review — test locally like QA, pass/fail with evidence",
    skill_id: "blubird:qa-review",
    prompt: (pr) => pr.url,
    title: (n) => `QA Review #${n}`,
    dot: "text-success",
  },
  {
    id: "grind",
    label: "Grind PR",
    hint: "/pr-grind — drive the Slack reviewer loop until approved",
    skill_id: "workflow:pr-grind",
    prompt: (pr, mode) => `${pr.url} --mode ${mode}`,
    title: (n) => `PR Grind #${n}`,
    dot: "text-warning",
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
  const agents = useAgents();
  const [opts, setOpts] = useState<LaunchOptions>({ engine: defaultEngine, permission_mode: defaultPermissionMode, mode: "simple" });
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    setPicked(null);
    if (returnFocus) triggerRef.current?.focus();
  };

  // Escape closes only the innermost layer (a dropdown inside this menu goes first).
  useDialogLayer(open, { onEscape: () => close(true), modal: false });

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  // Focus moves in on open and again when the view inside changes.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("button, select, input")?.focus();
  }, [open, picked]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (ref.current && !ref.current.contains(t as Node) && !t?.closest?.("[data-layer-popover]")) close(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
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
      close(true);
    } finally {
      setBusy(false);
    }
  };

  const suggested = suggestion ? PR_AGENTS.find((a) => a.id === suggestion.kind) : undefined;
  const label = "mb-1 text-caption text-fg-muted";

  return (
    <div ref={ref} className="relative flex items-center gap-1.5">
      <PermissionModeChip mode={picked ? opts.permission_mode : defaultPermissionMode} />
      <Tooltip content="Run an agent on this PR (g)">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            if (open) close(false);
            else {
              setOpen(true);
              setPicked(null);
            }
          }}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 text-caption text-fg hover:bg-line"
        >
          <Bot className="h-3.5 w-3.5 text-fg-muted" aria-hidden /> Run agent <ChevronDown className="h-3 w-3" aria-hidden />
          {suggestion && !open && (
            <span
              role="img"
              className="h-1.5 w-1.5 rounded-full bg-accent"
              aria-label={`Suggested: ${suggested?.label ?? suggestion.kind}`}
            />
          )}
        </button>
      </Tooltip>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Run an agent"
          className="absolute right-0 top-full z-30 mt-1 w-[min(20rem,calc(100vw-2rem))] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-h-[70vh] max-sm:overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-2xl"
        >
          {!picked ? (
            PR_AGENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => pick(a)}
                className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-raised ${
                  suggestion?.kind === a.id ? "bg-accent/10 ring-1 ring-accent/30" : ""
                }`}
              >
                <Play className="mt-0.5 h-3 w-3 shrink-0 text-fg-muted" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-caption text-fg">
                    {a.label}
                    {suggestion?.kind === a.id && (
                      <Tooltip content={`Suggested for this PR (confidence ${suggestion.confidence.toFixed(2)})`}>
                        <span className="ml-1.5 rounded bg-accent/20 px-1 text-caption text-accent">suggested</span>
                      </Tooltip>
                    )}
                  </span>
                  <span className="block text-caption text-fg-muted">{a.hint}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="space-y-2.5 p-2">
              <div className="text-caption font-semibold text-fg">{picked.label}</div>
              <div>
                <div className={label}>Engine</div>
                <SegmentedControl
                  label="Engine"
                  value={opts.engine}
                  onChange={(v) => setOpts({ ...opts, engine: v as Engine })}
                  options={agents.map((a) => ({ value: a.id, label: a.id }))}
                />
              </div>
              <div>
                <div className={label}>Permission mode</div>
                <PermissionModeSelect
                  value={opts.permission_mode}
                  onChange={(m) => setOpts({ ...opts, permission_mode: m })}
                  className="w-full"
                />
              </div>
              {picked.hasMode && (
                <div>
                  <div className={label}>Grind mode</div>
                  <SegmentedControl
                    label="Grind mode"
                    value={opts.mode}
                    onChange={(v) => setOpts({ ...opts, mode: v as "simple" | "full" })}
                    options={[
                      { value: "simple", label: "simple" },
                      { value: "full", label: "full" },
                    ]}
                  />
                </div>
              )}
              <div className="flex justify-between gap-2 pt-1">
                <button type="button" onClick={() => setPicked(null)} className="control rounded-md border border-line px-2.5 text-caption text-fg hover:bg-line">
                  Back
                </button>
                <button
                  type="button"
                  onClick={launch}
                  disabled={busy}
                  className="control inline-flex items-center gap-1 rounded-md bg-accent px-3 text-caption font-semibold text-surface disabled:opacity-50"
                >
                  <Play className="h-3 w-3" aria-hidden /> {busy ? "Launching…" : "Launch"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

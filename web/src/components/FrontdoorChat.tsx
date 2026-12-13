// @ui-tokens
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Check, ChevronRight, Copy, Loader2, RotateCcw, Send, ShieldQuestion, Square, X } from "lucide-react";
import { api, withAuthQuery } from "../api";
import { onFrontdoorPrompt, takeFrontdoorPrompt } from "../lib/quickNoteDraft";
import type { Confirmation, FrontdoorEngine, FrontdoorModel, RunEventRecord, RunRecord } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { DictateButton, DictationBanner, useDictationInput } from "./DictationControls";
import { parseToolResult, ToolResultImages, type ToolResultImage } from "./RunTranscript";
import { humanizeToolName } from "../lib/humanizeToolName";
import { useMediaQuery } from "../lib/useMediaQuery";

const NOISE = new Set(["stream_event", "rate_limit_event", "tool_progress", "system", "thinking", "step_update", "init"]);

function safeParse(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface ToolInfo {
  id?: string;
  name: string;
  input: unknown;
  result?: { text: string; images: ToolResultImage[]; isError: boolean };
}

type Item =
  | { kind: "user"; key: string; text: string; modelNote?: string; toolsNote?: string }
  | { kind: "assistant"; key: string; text: string; modelBadge?: string }
  | { kind: "tools"; key: string; tools: ToolInfo[] }
  | { kind: "error"; key: string; text: string };

function formatModelBadge(p: Record<string, unknown>): string | undefined {
  const m = typeof p.model_used === "string" && p.model_used.trim() ? p.model_used.trim() : undefined;
  const prov = typeof p.provider_used === "string" && p.provider_used.trim() ? p.provider_used.trim() : undefined;
  if (!m) return undefined;
  const shortModel = m.replace(/:free$/, "").split("/").pop() || m;
  return prov ? `${shortModel} · ${prov}` : shortModel;
}

function buildItems(events: RunEventRecord[]): Item[] {
  const results = new Map<string, { text: string; images: ToolResultImage[]; isError: boolean }>();
  for (const ev of events) {
    if (ev.event_type !== "tool_result") continue;
    const list = safeParse(ev.payload_json).results;
    if (!Array.isArray(list)) continue;
    for (const r of list as Record<string, unknown>[]) {
      if (typeof r.tool_use_id === "string") {
        const parsed = parseToolResult(r.content);
        results.set(r.tool_use_id, { text: parsed.text, images: parsed.images, isError: r.is_error === true });
      }
    }
  }
  const out: Item[] = [];
  for (const ev of events) {
    const p = safeParse(ev.payload_json);
    switch (ev.event_type) {
      case "user_message":
        out.push({
          kind: "user",
          key: `u${ev.seq}`,
          text: String(p.text ?? ""),
          modelNote: typeof p.model_reason === "string" && p.model_reason ? p.model_reason : undefined,
          toolsNote: typeof p.tools_reason === "string" && p.tools_reason ? p.tools_reason : undefined,
        });
        break;
      case "assistant":
      case "assistant_delta": {
        const text = String(p.text ?? "");
        if (!text.trim() && ev.event_type === "assistant") break;
        const badge = formatModelBadge(p);
        const last = out[out.length - 1];
        if (ev.event_type === "assistant_delta" && last?.kind === "assistant") {
          last.text += text;
          if (badge) last.modelBadge = badge;
        } else if (text) {
          out.push({ kind: "assistant", key: `a${ev.seq}`, text, modelBadge: badge });
        }
        break;
      }
      case "tool_use": {
        const text = typeof p.text === "string" ? p.text : "";
        if (text.trim()) out.push({ kind: "assistant", key: `a${ev.seq}`, text });
        const raw = Array.isArray(p.tools) ? (p.tools as Record<string, unknown>[]) : [];
        const tools: ToolInfo[] = raw.map((t) => {
          const id = typeof t.id === "string" ? t.id : undefined;
          return { id, name: typeof t.name === "string" ? t.name : "tool", input: t.input, result: id ? results.get(id) : undefined };
        });
        const last = out[out.length - 1];
        if (last?.kind === "tools") last.tools.push(...tools);
        else out.push({ kind: "tools", key: `t${ev.seq}`, tools });
        break;
      }
      case "result":
        if (p.is_error === true) {
          out.push({ kind: "error", key: `r${ev.seq}`, text: String(p.result ?? p.error ?? "The agent turn failed.") });
        } else {
          const badge = formatModelBadge(p);
          if (badge) {
            for (let i = out.length - 1; i >= 0; i--) {
              const item = out[i];
              if (item.kind === "assistant") {
                if (!item.modelBadge) item.modelBadge = badge;
                break;
              }
              if (item.kind === "user") break;
            }
          }
        }
        break;
      case "error":
        out.push({ kind: "error", key: `x${ev.seq}`, text: String(p.message ?? p.text ?? p.error ?? "Error") });
        break;
      default:
        break;
    }
  }
  return out;
}

const isBusy = (r: RunRecord | null) => r?.status === "running" || r?.status === "queued";

interface Props {
  chatId: string | null;
  onChatCreated: (chat: RunRecord) => void;
  /** Current page context, evaluated when a message is sent. */
  getContext: () => Record<string, unknown>;
  /** Return true when an answer link was handled in-app. */
  onLink: (href: string) => boolean;
  /** Notify parent that chat list data changed (e.g. new chat, turn finished). */
  onChanged?: () => void;
  autoFocus?: boolean;
  /** Changing this value re-focuses the input (keyboard shortcut from the host). */
  focusTick?: number;
  /** Shortcut hint shown under the input. */
  hint?: string;
  engine: FrontdoorEngine;
  model: FrontdoorModel;
  onOpenSettings?: () => void;
  onSwitchEngine?: (e: FrontdoorEngine) => void;
}

export function FrontdoorChat({ chatId, onChatCreated, getContext, onLink, onChanged, autoFocus, focusTick, hint, engine, model, onOpenSettings, onSwitchEngine }: Props) {
  const qc = useQueryClient();
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [actingToken, setActingToken] = useState<string | null>(null);
  const seen = useRef(new Set<number>());
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wasBusy = useRef(false);
  const touch = useMediaQuery("(pointer: coarse)");

  const dictation = useDictationInput({
    value: input,
    onChange: setInput,
    inputRef,
  });

  // Accept prefilled prompts handed off from Quick Notes ("Ask AI").
  useEffect(() => {
    const initial = takeFrontdoorPrompt();
    if (initial) {
      setInput(initial);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    return onFrontdoorPrompt((prompt) => {
      const consumed = takeFrontdoorPrompt() ?? prompt;
      setInput(consumed);
      requestAnimationFrame(() => inputRef.current?.focus());
    });
  }, []);

  const addEvents = useCallback((batch: RunEventRecord[]) => {
    const fresh = batch.filter((e) => {
      if (NOISE.has(e.event_type) || seen.current.has(e.seq)) return false;
      seen.current.add(e.seq);
      return true;
    });
    if (fresh.length) setEvents((prev) => [...prev, ...fresh].sort((a, b) => a.seq - b.seq));
  }, []);

  // Load history and follow the live stream for the open chat.
  useEffect(() => {
    setEvents([]);
    setRun(null);
    setError("");
    seen.current = new Set();
    if (!chatId) return;
    let cancelled = false;
    api.getRun(chatId).then((r) => !cancelled && setRun(r)).catch(() => {});
    api.getRunEvents(chatId).then((evs) => !cancelled && addEvents(evs)).catch(() => {});
    const es = new EventSource(withAuthQuery(`/api/runs/${encodeURIComponent(chatId)}/stream`));
    es.onmessage = (msg) => {
      if (cancelled) return;
      try {
        const data = JSON.parse(msg.data);
        if (data.kind === "event" && data.event) {
          addEvents([data.event as RunEventRecord]);
        } else if (data.kind === "status" && data.status) {
          setRun((prev) => (prev ? { ...prev, status: data.status } : prev));
          api.getRun(chatId).then((r) => !cancelled && setRun(r)).catch(() => {});
        }
      } catch {
        // ignore malformed chunk
      }
    };
    return () => {
      cancelled = true;
      es.close();
    };
  }, [chatId, addEvents]);

  const busy = isBusy(run) || sending;

  // While a turn runs, poll the run record as a safety net for a missed status event.
  useEffect(() => {
    if (!chatId || !isBusy(run)) return;
    const t = window.setInterval(() => {
      api.getRun(chatId).then(setRun).catch(() => {});
    }, 4000);
    return () => window.clearInterval(t);
  }, [chatId, run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: confirmations = [] } = useQuery({
    queryKey: ["fd-confirmations", chatId],
    queryFn: () => api.mcpConfirmations(chatId!, "pending"),
    enabled: !!chatId,
    refetchInterval: 3000,
    retry: false,
  });

  const effectiveEngine: FrontdoorEngine = chatId && run ? (run.engine === "claude" ? "claude" : "hermes") : engine;

  const { data: hermesStatus } = useQuery({
    queryKey: ["hermes-status"],
    queryFn: () => api.hermesStatus(),
    enabled: effectiveEngine === "hermes",
    staleTime: 15_000,
    retry: false,
  });

  const hermesNeedsSetup =
    effectiveEngine === "hermes" &&
    hermesStatus != null &&
    (!hermesStatus.installed || !hermesStatus.providers.some((p) => p.configured));

  // Turn ended: refresh confirmations + chat lists.
  useEffect(() => {
    if (wasBusy.current && !busy) {
      qc.invalidateQueries({ queryKey: ["fd-confirmations", chatId] });
      qc.invalidateQueries({ queryKey: ["fd-chats"] });
      onChanged?.();
    }
    wasBusy.current = busy;
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = useMemo(() => buildItems(events), [events]);

  // Stick to bottom unless the user scrolled up.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [items, confirmations.length, busy]);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus, chatId, focusTick]);

  const send = async (overrideMessage?: string) => {
    const message = (overrideMessage ?? input).trim();
    if (!message || busy) return;
    setSending(true);
    setError("");
    try {
      if (chatId) {
        await api.frontdoorSend(chatId, {
          message,
          model: effectiveEngine === "claude" ? model : undefined,
          context: getContext(),
        });
        setRun((prev) => (prev ? { ...prev, status: "running" } : prev));
      } else {
        const { chat } = await api.frontdoorCreateChat({
          message,
          engine,
          model: engine === "claude" ? model : undefined,
          context: getContext(),
        });
        onChatCreated(chat);
      }
      setInput("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send");
    } finally {
      setSending(false);
    }
  };

  const decide = async (c: Confirmation, approve: boolean) => {
    setActingToken(c.token);
    setError("");
    try {
      if (approve) await api.mcpApprove(c.token);
      else await api.mcpDeny(c.token);
      qc.invalidateQueries({ queryKey: ["fd-confirmations", chatId] });
      if (chatId) api.getRun(chatId).then(setRun).catch(() => {});
      qc.invalidateQueries({ queryKey: ["mcp-calls"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    } finally {
      setActingToken(null);
    }
  };

  const cancel = async () => {
    if (!chatId) return;
    try {
      await api.frontdoorCancel(chatId);
      api.getRun(chatId).then(setRun).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cancel failed");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scrollerRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {hermesNeedsSetup && (
          <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-xs text-warning space-y-2">
            <div className="font-medium text-warning">
              {!hermesStatus?.installed
                ? "Hermes binary not found on PATH"
                : "No free-model provider API key configured"}
            </div>
            <p className="text-caption text-warning/80">
              {!hermesStatus?.installed
                ? "Install Hermes Agent or set a binary path in Settings, or switch to Claude."
                : "Add an OpenRouter, Gemini, NVIDIA NIM, Groq, or Cerebras key in Settings to use Hermes with automatic free-model failover."}
            </p>
            <div className="flex flex-wrap gap-2">
              {onOpenSettings && (
                <button
                  onClick={onOpenSettings}
                  className="rounded-md bg-warning/20 px-2.5 py-1 text-caption font-medium text-warning hover:bg-warning/30"
                >
                  Open Settings
                </button>
              )}
              {onSwitchEngine && (
                <button
                  onClick={() => onSwitchEngine("claude")}
                  className="rounded-md border border-line bg-raised px-2.5 py-1 text-caption font-medium text-fg hover:bg-line"
                >
                  Use Claude
                </button>
              )}
            </div>
          </div>
        )}
        {!chatId && items.length === 0 && (
          <div className="flex min-h-full flex-col items-center justify-center space-y-4 py-6 text-center text-xs text-fg-muted">
            <div className="space-y-1">
              <p className="text-sm font-medium text-fg">Ask Workbench</p>
              <p>Query projects, PRs, runs, notes and tasks, or have the agent act on them.</p>
              <p>Risky actions always wait for your approval.</p>
            </div>
            <div className="mx-auto flex max-w-md flex-wrap justify-center gap-1.5">
              {[
                {
                  label: "Morning brief",
                  prompt: "Run my morning-brief: summarize open PRs, active or stuck runs, and today's tasks.",
                },
                {
                  label: "PRs needing me",
                  prompt: "Triage my open PRs: check CI failures, unresolved review comments, and what's ready to merge.",
                },
                {
                  label: "What's blocked?",
                  prompt: "What runs are waiting for input, failed, or blocked across my projects and tasks?",
                },
                {
                  label: "Slack catchup",
                  prompt: "Catch me up on recent Slack activity and anything that needs my reply.",
                },
                {
                  label: "Capture task…",
                  prompt: "Add a task: ",
                },
              ].map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setInput(chip.prompt);
                    inputRef.current?.focus();
                  }}
                  className="hit-target rounded-full border border-line bg-raised px-3 text-caption text-fg transition hover:border-accent/50 hover:bg-accent/10 disabled:opacity-40"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.map((it, idx) => {
          if (it.kind === "user") {
            return (
              <div key={it.key} className="flex flex-col items-end gap-0.5">
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-accent px-3 py-2 text-sm text-surface">
                  {it.text}
                </div>
                {it.modelNote && (
                  <span className="rounded bg-line/80 px-1.5 py-0.5 font-mono text-caption text-fg-muted" title="Model chosen for this message">
                    {it.modelNote}
                  </span>
                )}
                {it.toolsNote && (
                  <span className="rounded bg-line/80 px-1.5 py-0.5 font-mono text-caption text-fg-muted" title="Tools chosen for this message">
                    {it.toolsNote}
                  </span>
                )}
              </div>
            );
          }
          if (it.kind === "assistant") {
            return (
              <div key={it.key} className="space-y-1">
                <div className="min-w-0 rounded-2xl rounded-bl-sm border border-line/80 bg-raised/70 px-3 py-2">
                  <MarkdownContent content={it.text} compact onLinkClick={onLink} />
                </div>
                <div className="flex items-center gap-1 px-1">
                  <AssistantActions
                    text={it.text}
                    canRetry={!busy && previousUserText(items, idx) !== null}
                    onRetry={() => {
                      const prev = previousUserText(items, idx);
                      if (prev) void send(prev);
                    }}
                  />
                  {it.modelBadge && (
                    <span className="font-mono text-caption text-fg-muted" title="Model that answered">
                      {it.modelBadge}
                    </span>
                  )}
                </div>
              </div>
            );
          }
          if (it.kind === "error") {
            return (
              <div key={it.key} className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{it.text}</span>
              </div>
            );
          }
          return (
            <div key={it.key} className="space-y-1">
              {it.tools.map((t, i) => (
                <ToolChip key={t.id ?? i} tool={t} />
              ))}
            </div>
          );
        })}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-success" /> Thinking…
          </div>
        )}
        {confirmations.map((c) => (
          <ConfirmationCard key={c.token} c={c} acting={actingToken === c.token} onDecide={decide} />
        ))}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="shrink-0 space-y-1.5 border-t border-line p-2.5 pb-safe">
        <DictationBanner dictation={dictation} />
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (dictation.handleKeyDown(e)) return;
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            aria-label="Message"
            placeholder={busy ? "Agent is working…" : touch ? "Ask anything" : "Ask anything (Enter to send)"}
            className={`block max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-lg border bg-surface px-3 py-2.5 text-base text-fg text-fg-muted outline-none transition-shadow focus:border-accent md:text-xs ${
              dictation.isRecording
                ? "border-danger/60 ring-2 ring-danger/15"
                : dictation.isBusy
                  ? "border-warning/50 ring-2 ring-warning/10"
                  : "border-line"
            }`}
          />
          <DictateButton
            dictation={dictation}
            variant="standalone"
            className="h-11 w-11"
          />
          {isBusy(run) && chatId ? (
            <button
              onClick={cancel}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-line text-fg hover:bg-line"
              aria-label="Cancel turn"
              title="Cancel turn"
            >
              <Square className="h-4 w-4" />
            </button>
          ) : (
            <button
              onClick={() => void send()}
              disabled={!input.trim() || busy}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-accent text-surface hover:opacity-90 disabled:opacity-40"
              aria-label="Send"
              title={busy ? "Wait for the agent to finish" : !input.trim() ? "Type a message to send" : "Send"}
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </div>
        {hint && <p className="mt-1.5 hidden truncate px-0.5 text-caption text-fg-muted md:block">{hint}</p>}
      </div>
    </div>
  );
}

function ToolChip({ tool }: { tool: ToolInfo }) {
  const [open, setOpen] = useState(false);
  const name = humanizeToolName(tool.name);
  const errorLine = tool.result?.isError ? (tool.result.text.split("\n").find((l) => l.trim()) ?? "").trim() : "";
  const inputStr = JSON.stringify(tool.input ?? {}, null, 2);
  const out = tool.result?.text ?? "";
  const images = tool.result?.images ?? [];
  return (
    <details
      className="group rounded-lg border border-line bg-surface/60"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2 py-1 text-caption [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3 w-3 shrink-0 text-fg-muted transition-transform group-open:rotate-90" />
        {!tool.result ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-success" />
        ) : tool.result.isError ? (
          <X className="h-3 w-3 shrink-0 text-danger" />
        ) : (
          <Check className="h-3 w-3 shrink-0 text-success" />
        )}
        <span className="min-w-0 truncate font-mono text-accent">{name}</span>
        {errorLine && <span className="min-w-0 flex-1 truncate text-caption text-danger">{errorLine}</span>}
      </summary>
      {open && (
        <div className="space-y-1.5 px-2 pb-2">
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-raised/60 p-2 font-mono text-caption text-fg-muted">
            {inputStr}
          </pre>
          {tool.result && (
            <>
              {images.length > 0 && <ToolResultImages images={images} altPrefix={name} />}
              {(out || images.length === 0) && (
                <pre
                  className={`max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border p-2 font-mono text-caption ${
                    tool.result.isError ? "border-danger/30 text-danger" : "border-line text-fg-muted"
                  }`}
                >
                  {out.length > 4000 ? `${out.slice(0, 4000)}\n… (${out.length - 4000} more chars)` : out || "(no output)"}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}

const RISK_LABELS = ["Harmless", "Local, easy to undo", "Visible to others", "Hard to reverse", "Production / everyone"];

/** Approve-button styling by risk level; a missing score keeps the plain button. */
function riskInfo(level: number | null | undefined) {
  if (level == null || !Number.isFinite(level)) {
    return { label: "", button: "bg-success hover:opacity-90", confirmTwice: false };
  }
  const r = Math.min(4, Math.max(0, Math.round(level)));
  const label = `Risk ${r}: ${RISK_LABELS[r]}`;
  if (r >= 3) return { label, button: "bg-danger hover:opacity-90", confirmTwice: true };
  if (r === 2) return { label, button: "bg-warning hover:opacity-90", confirmTwice: false };
  return { label, button: "bg-success hover:opacity-90", confirmTwice: false };
}

function ConfirmationCard({
  c,
  acting,
  onDecide,
}: {
  c: Confirmation;
  acting: boolean;
  onDecide: (c: Confirmation, approve: boolean) => void;
}) {
  const [armed, setArmed] = useState(false);
  const risk = riskInfo(c.risk_level);
  const approve = () => {
    if (risk.confirmTwice && !armed) {
      setArmed(true);
      return;
    }
    onDecide(c, true);
  };
  return (
    <div className="rounded-xl border border-warning/40 bg-warning/10 p-3">
      <div className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wider text-warning">
        <ShieldQuestion className="h-3.5 w-3.5" /> Needs your approval
        <span className="ml-auto rounded bg-raised px-1.5 py-0.5 font-mono normal-case text-warning">{c.tool}</span>
      </div>
      <p className="mt-1.5 break-words text-sm text-fg md:text-xs">{c.summary}</p>
      <details className="mt-1.5">
        <summary className="cursor-pointer text-caption text-fg-muted">Arguments</summary>
        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface p-2 font-mono text-caption text-fg-muted">
          {JSON.stringify(c.args, null, 2)}
        </pre>
      </details>
      <div className="mt-2.5 flex gap-2">
        <button
          disabled={acting}
          onClick={approve}
          title={risk.label ? `${risk.label}${c.risk_confidence != null ? ` (confidence ${c.risk_confidence.toFixed(2)})` : ""}` : undefined}
          className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white disabled:opacity-50 md:min-h-0 ${risk.button}`}
        >
          {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {armed ? "Click again to approve — high risk" : risk.label ? `Approve · ${risk.label}` : "Approve"}
        </button>
        <button
          disabled={acting}
          onClick={() => onDecide(c, false)}
          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-line px-3 py-2 text-xs font-semibold text-fg hover:bg-line disabled:opacity-50 md:min-h-0"
        >
          <X className="h-3.5 w-3.5" /> Deny
        </button>
      </div>
    </div>
  );
}

function previousUserText(items: Item[], idx: number): string | null {
  for (let i = idx - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "user") return it.text;
  }
  return null;
}

function AssistantActions({ text, canRetry, onRetry }: { text: string; canRetry: boolean; onRetry: () => void }) {
  const [copied, setCopied] = useState(false);
  const btn =
    "hit-target inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-40";
  return (
    <>
      <button
        type="button"
        className={btn}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            },
            () => {},
          );
        }}
      >
        {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
        {copied ? "Copied" : "Copy"}
      </button>
      <button type="button" className={btn} disabled={!canRetry} onClick={onRetry}>
        <RotateCcw className="h-3 w-3" aria-hidden /> Retry
      </button>
    </>
  );
}

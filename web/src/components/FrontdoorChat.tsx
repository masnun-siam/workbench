// @ui-tokens
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowUpRight, Check, ChevronRight, Copy, ImagePlus, Loader2, RotateCcw, Send, ShieldQuestion, Sparkles, Square, Terminal, X } from "lucide-react";
import { api, withAuthQuery } from "../api";
import { onFrontdoorPrompt, takeFrontdoorPrompt } from "../lib/quickNoteDraft";
import type { Confirmation, FrontdoorAttachment, FrontdoorEngine, FrontdoorModel, HermesStatus, RunEventRecord, RunRecord } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { DictateButton, DictationBanner, useDictationInput } from "./DictationControls";
import { parseToolResult, ToolResultImages, type ToolResultImage } from "./RunTranscript";
import { humanizeToolName } from "../lib/humanizeToolName";
import { formatToolOutput, ToolInputView } from "./ToolDetails";
import { useMediaQuery } from "../lib/useMediaQuery";
import { markFrontdoorActivity } from "../lib/frontdoorSession";
import { EngineSelect } from "./AgentSelect";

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
  | { kind: "user"; key: string; text: string; attachments?: FrontdoorAttachment[]; modelNote?: string; toolsNote?: string }
  | { kind: "assistant"; key: string; text: string; modelBadge?: string }
  | { kind: "tools"; key: string; tools: ToolInfo[] }
  | { kind: "status"; key: string; text: string }
  | { kind: "error"; key: string; text: string };

interface Recipe {
  command: string;
  label: string;
  description: string;
  prompt: string;
}

const BUILTIN_RECIPES: Recipe[] = [
  {
    command: "/morning-brief",
    label: "Morning brief",
    description: "Summarize open PRs, active runs, attention alerts, and today's tasks",
    prompt: "Run my morning-brief: summarize open PRs, active or stuck runs, attention alerts, and today's tasks.",
  },
  {
    command: "/attention",
    label: "Needs attention",
    description: "Check the Needs Attention inbox right now",
    prompt: "Check attention_list (with refresh=true) and tell me what needs my attention right now, grouped by urgency.",
  },
  {
    command: "/pr-triage",
    label: "PRs needing me",
    description: "Check CI failures, review comments, and merge-ready PRs",
    prompt: "Triage my open PRs: check CI failures, unresolved review comments, and what's ready to merge.",
  },
  {
    command: "/slack-catchup",
    label: "Slack catchup",
    description: "Recent Slack activity and messages needing a reply",
    prompt: "Catch me up on recent Slack activity and anything that needs my reply.",
  },
  {
    command: "/task-capture",
    label: "Capture task…",
    description: "Create a new tsk task",
    prompt: "Add a task: ",
  },
  {
    command: "/schedule",
    label: "Schedule brief…",
    description: "Create or list scheduled front-door briefs and routines",
    prompt: "Schedule a front-door routine: ",
  },
  {
    command: "/docs",
    label: "Lookup docs…",
    description: "Search library/API documentation via ketch docs",
    prompt: "Look up docs using web_docs: ",
  },
  {
    command: "/code",
    label: "Search code…",
    description: "Search open-source code examples via ketch code",
    prompt: "Search open-source code using web_code: ",
  },
  {
    command: "/waiting",
    label: "Anyone waiting in Slack?",
    description: "Check who needs a reply from me in Slack (last 24h)",
    prompt: "Is anyone waiting on me in Slack?",
  },
];

export interface WorkbenchAction {
  label: string;
  kind: "navigate" | "prompt" | "prefill";
  href?: string;
  prompt?: string;
}

const ACTIONS_FENCE_RE = /```([a-zA-Z0-9_-]*(?:[ \t]+[a-zA-Z0-9_-]*)?)?[ \t]*\r?\n([\s\S]*?)```/g;
const ALLOWED_ACTION_KEYS = new Set(["label", "kind", "href", "prompt"]);

function parseActionItem(item: unknown, strictKeys: boolean): WorkbenchAction | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const rec = item as Record<string, unknown>;
  if (strictKeys && Object.keys(rec).some((k) => !ALLOWED_ACTION_KEYS.has(k))) return null;
  const label = typeof rec.label === "string" ? rec.label.trim() : "";
  const kind = rec.kind === "navigate" || rec.kind === "prompt" || rec.kind === "prefill" ? rec.kind : null;
  if (!label || !kind) return null;
  const href = typeof rec.href === "string" && rec.href.trim() ? rec.href.trim() : undefined;
  const prompt = typeof rec.prompt === "string" && rec.prompt.trim() ? rec.prompt.trim() : undefined;
  if (kind === "navigate" && !href) return null;
  if ((kind === "prompt" || kind === "prefill") && !prompt) return null;
  return { label, kind, href, prompt };
}

export function parseWorkbenchActions(markdown: string): { cleanText: string; actions: WorkbenchAction[] } {
  const actions: WorkbenchAction[] = [];
  const cleanText = markdown
    .replace(ACTIONS_FENCE_RE, (full, rawTag: string | undefined, jsonBody: string) => {
      const tag = (rawTag ?? "").trim().toLowerCase().replace(/\s+/g, " ");
      const isExplicit = tag === "workbench-actions" || tag === "workbench-actions json" || tag === "json workbench-actions";
      const isFallback = tag === "" || tag === "json";
      if (!isExplicit && !isFallback) return full;
      try {
        const parsed = JSON.parse(jsonBody.trim());
        const list = Array.isArray(parsed)
          ? parsed
          : isExplicit && parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).actions)
            ? ((parsed as Record<string, unknown>).actions as unknown[])
            : null;
        if (!list || list.length === 0) return full;

        const extracted: WorkbenchAction[] = [];
        for (const item of list) {
          const act = parseActionItem(item, isFallback);
          if (!act) {
            if (isFallback) return full;
            continue;
          }
          extracted.push(act);
        }
        if (extracted.length === 0) return full;
        actions.push(...extracted);
        return "";
      } catch {
        return full;
      }
    })
    .trim();
  return { cleanText, actions };
}

function formatModelBadge(p: Record<string, unknown>): string | undefined {
  const m = typeof p.model_used === "string" && p.model_used.trim() ? p.model_used.trim() : undefined;
  const prov = typeof p.provider_used === "string" && p.provider_used.trim() ? p.provider_used.trim() : undefined;
  const tier = typeof p.tier === "string" && p.tier.trim() ? p.tier.trim() : undefined;
  const ttftMs = typeof p.ttft_ms === "number" && Number.isFinite(p.ttft_ms) && p.ttft_ms > 0 ? p.ttft_ms : undefined;
  const costUsd = typeof p.estimated_cost_usd === "number" && Number.isFinite(p.estimated_cost_usd) && p.estimated_cost_usd > 0 ? p.estimated_cost_usd : undefined;
  if (!m) return undefined;
  const shortModel = m.replace(/:free$/, "").split("/").pop() || m;
  const parts = [shortModel];
  if (prov) parts.push(prov);
  if (tier) parts.push(tier);
  if (ttftMs !== undefined) parts.push(ttftMs >= 1000 ? `${(ttftMs / 1000).toFixed(1)}s` : `${Math.round(ttftMs)}ms`);
  if (costUsd !== undefined) parts.push(costUsd < 0.001 ? "<$0.001" : `$${costUsd.toFixed(3)}`);
  return parts.join(" · ");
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
      case "user_message": {
        const rawAtts = Array.isArray(p.attachments) ? (p.attachments as FrontdoorAttachment[]) : [];
        out.push({
          kind: "user",
          key: `u${ev.seq}`,
          text: String(p.text ?? ""),
          attachments: rawAtts.length > 0 ? rawAtts : undefined,
          modelNote: typeof p.model_reason === "string" && p.model_reason ? p.model_reason : undefined,
          toolsNote: typeof p.tools_reason === "string" && p.tools_reason ? p.tools_reason : undefined,
        });
        break;
      }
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
      case "status": {
        const text = typeof p.text === "string" ? p.text.trim() : "";
        if (text) out.push({ kind: "status", key: `s${ev.seq}`, text });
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
  /** Called when a turn starts or ends (the floating bubble's activity ring). */
  onBusyChange?: (busy: boolean) => void;
  engine: FrontdoorEngine;
  model: FrontdoorModel;
  onOpenSettings?: () => void;
  onSwitchEngine?: (e: FrontdoorEngine) => void;
}

/** Setup banner only when Hermes can't run: binary missing, or no provider key and no active custom endpoint. */
export function hermesNeedsSetup(engine: FrontdoorEngine, status: HermesStatus | undefined): boolean {
  if (engine !== "hermes" || !status) return false;
  return !status.installed || (!status.providers.some((p) => p.configured) && !status.custom.active);
}

export function FrontdoorChat({ chatId, onChatCreated, getContext, onLink, onChanged, autoFocus, focusTick, hint, onBusyChange, engine, model, onOpenSettings, onSwitchEngine }: Props) {
  const qc = useQueryClient();
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [actingToken, setActingToken] = useState<string | null>(null);
  const [batchActing, setBatchActing] = useState(false);
  const [batchArmed, setBatchArmed] = useState(false);
  const [attachments, setAttachments] = useState<FrontdoorAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [escalating, setEscalating] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffProjectId, setHandoffProjectId] = useState("");
  const [handoffEngine, setHandoffEngine] = useState<string>("claude");
  const [handoffExtra, setHandoffExtra] = useState("");
  const [handoffLaunching, setHandoffLaunching] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
    if (fresh.length) {
      markFrontdoorActivity();
      setEvents((prev) => [...prev, ...fresh].sort((a, b) => a.seq - b.seq));
    }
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

  const { data: hermesSkills = [] } = useQuery({
    queryKey: ["hermes-skills"],
    queryFn: () => api.hermesListSkills(),
    staleTime: 60_000,
    retry: false,
  });

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
    enabled: handoffOpen,
    staleTime: 30_000,
    retry: false,
  });

  const recipes = useMemo<Recipe[]>(() => {
    const seenCmds = new Set(BUILTIN_RECIPES.map((r) => r.command));
    const dynamic: Recipe[] = hermesSkills
      .filter((s) => s.name && !seenCmds.has(`/${s.name}`))
      .map((s) => ({
        command: `/${s.name}`,
        label: s.name.replace(/[-_]+/g, " "),
        description: s.description || `Run Hermes skill ${s.name}`,
        prompt: `Run the ${s.name} skill`,
      }));
    return [...BUILTIN_RECIPES, ...dynamic];
  }, [hermesSkills]);

  const slashQuery = input.startsWith("/") && !input.includes("\n") && !input.includes(" ") ? input.toLowerCase() : null;
  const slashMatches = useMemo(() => {
    if (!slashQuery) return [];
    return recipes.filter(
      (r) => r.command.toLowerCase().startsWith(slashQuery) || r.label.toLowerCase().includes(slashQuery.slice(1))
    );
  }, [slashQuery, recipes]);

  const showHermesSetup = hermesNeedsSetup(effectiveEngine, hermesStatus);

  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    onBusyChangeRef.current?.(busy);
  }, [busy]);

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
    const pendingAttachments = overrideMessage ? [] : attachments;
    if ((!message && pendingAttachments.length === 0) || busy) return;
    setSending(true);
    setError("");
    try {
      markFrontdoorActivity();
      if (chatId) {
        await api.frontdoorSend(chatId, {
          message,
          model: effectiveEngine === "claude" ? model : undefined,
          context: getContext(),
          attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        });
        setRun((prev) => (prev ? { ...prev, status: "running" } : prev));
      } else {
        const { chat } = await api.frontdoorCreateChat({
          message,
          engine,
          model: engine === "claude" ? model : undefined,
          context: getContext(),
          attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        });
        onChatCreated(chat);
      }
      if (!overrideMessage) {
        setInput("");
        setAttachments([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send");
    } finally {
      setSending(false);
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length === 0) return;
    setUploading(true);
    setError("");
    try {
      const uploaded = await Promise.all(list.map((f) => api.frontdoorUploadAsset(f)));
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Image upload failed");
    } finally {
      setUploading(false);
    }
  };

  const retryWithClaude = async (messageOverride?: string) => {
    if (!chatId || escalating) return;
    setEscalating(true);
    setError("");
    try {
      const { chat } = await api.frontdoorRetryWithClaude(chatId, {
        model,
        message: messageOverride,
        context: getContext(),
      });
      onSwitchEngine?.("claude");
      onChatCreated(chat);
      qc.invalidateQueries({ queryKey: ["fd-chats"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to retry with Claude");
    } finally {
      setEscalating(false);
    }
  };

  const launchHandoff = async () => {
    if (!chatId || handoffLaunching) return;
    setHandoffLaunching(true);
    setError("");
    try {
      const res = await api.frontdoorHandoff(chatId, {
        project_id: handoffProjectId || undefined,
        engine: handoffEngine,
        extra_instructions: handoffExtra.trim() || undefined,
        launch: true,
      });
      setHandoffOpen(false);
      setHandoffExtra("");
      if (res.run?.id) {
        onLink(`/?tab=runs&run=${encodeURIComponent(res.run.id)}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Handoff failed");
    } finally {
      setHandoffLaunching(false);
    }
  };

  const decideBatch = async (approve: boolean) => {
    if (confirmations.length === 0 || batchActing) return;
    const hasHighRisk = confirmations.some((c) => c.risk_level != null && Math.round(c.risk_level) >= 3);
    if (approve && hasHighRisk && !batchArmed) {
      setBatchArmed(true);
      return;
    }
    setBatchActing(true);
    setBatchArmed(false);
    setError("");
    try {
      await api.mcpBatchConfirm(
        confirmations.map((c) => c.token),
        approve ? "approve" : "deny"
      );
      qc.invalidateQueries({ queryKey: ["fd-confirmations", chatId] });
      if (chatId) api.getRun(chatId).then(setRun).catch(() => {});
      qc.invalidateQueries({ queryKey: ["mcp-calls"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Batch action failed");
    } finally {
      setBatchActing(false);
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
        {showHermesSetup && (
          <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-caption text-warning space-y-2">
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
                  className="control rounded-md bg-warning/20 px-2.5 text-caption font-medium text-warning hover:bg-warning/30"
                >
                  Open settings
                </button>
              )}
              {onSwitchEngine && (
                <button
                  onClick={() => onSwitchEngine("claude")}
                  className="control rounded-md border border-line bg-raised px-2.5 text-caption font-medium text-fg hover:bg-line"
                >
                  Use Claude
                </button>
              )}
            </div>
          </div>
        )}
        {!chatId && items.length === 0 && (
          <div className="flex min-h-full flex-col justify-end gap-3">
            <div className="space-y-1 px-1">
              <p className="text-heading font-semibold text-fg">What should we look at?</p>
              <p className="text-caption text-fg-muted">
                Ask about projects, PRs, runs, notes and tasks, or have the agent act on them. Anything risky waits for your OK.
              </p>
            </div>
            <ul aria-label="Recipes" className="-mx-1">
              {recipes.slice(0, 8).map((chip) => (
                <li key={chip.command}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setInput(chip.prompt);
                      inputRef.current?.focus();
                    }}
                    className="group grid w-full grid-cols-[1fr_auto] items-baseline gap-x-3 rounded-lg px-2 py-1 text-left transition-colors hover:bg-line/60 focus-visible:bg-line/60 disabled:opacity-40"
                  >
                    <span className="truncate text-body text-fg">{chip.label.replace(/…$/, "")}</span>
                    <span className="font-mono text-caption text-fg-muted transition-colors group-hover:text-accent">
                      {chip.command}
                    </span>
                    <span className="col-span-2 truncate text-caption text-fg-muted">{chip.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {items.map((it, idx) => {
          if (it.kind === "user") {
            return (
              <div key={it.key} className="flex flex-col items-end gap-0.5">
                <div className="max-w-[85%] space-y-2 whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-accent px-3 py-2 text-body text-on-accent">
                  {it.attachments && it.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {it.attachments.map((att) => (
                        <a
                          key={att.id}
                          href={withAuthQuery(att.url)}
                          target="_blank"
                          rel="noreferrer"
                          className="block overflow-hidden rounded-lg border border-surface/30"
                        >
                          <img
                            src={withAuthQuery(att.url)}
                            alt={att.name ?? "Attachment"}
                            className="h-20 w-20 object-cover"
                          />
                        </a>
                      ))}
                    </div>
                  )}
                  {it.text && <div>{it.text}</div>}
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
            const { cleanText, actions } = parseWorkbenchActions(it.text);
            return (
              <div key={it.key} className="space-y-1">
                <div className="min-w-0 rounded-2xl rounded-bl-sm border border-line/80 bg-raised/70 px-3 py-2">
                  {cleanText && <MarkdownContent content={cleanText} compact onLinkClick={onLink} />}
                  {actions.length > 0 && (
                    <div className={`${cleanText ? "mt-2 border-t border-line/60 pt-2 " : ""}flex flex-wrap gap-1.5`}>
                      {actions.map((act, ai) => (
                        <button
                          key={`${act.kind}-${ai}-${act.label}`}
                          type="button"
                          disabled={act.kind === "prompt" && busy}
                          onClick={() => {
                            if (act.kind === "navigate" && act.href) {
                              if (!onLink(act.href)) window.open(act.href, "_blank", "noopener,noreferrer");
                            } else if (act.kind === "prompt" && act.prompt) {
                              void send(act.prompt);
                            } else if (act.kind === "prefill" && act.prompt) {
                              setInput(act.prompt);
                              requestAnimationFrame(() => inputRef.current?.focus());
                            }
                          }}
                          className={
                            act.kind === "navigate"
                              ? "control inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-2 text-caption font-medium text-accent hover:bg-accent/20"
                              : "control inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 text-caption font-medium text-fg hover:bg-raised disabled:opacity-40"
                          }
                          title={act.kind === "navigate" ? act.href : act.prompt}
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1 px-1">
                  <AssistantActions
                    text={cleanText}
                    canRetry={!busy && previousUserText(items, idx) !== null}
                    onRetry={() => {
                      const prev = previousUserText(items, idx);
                      if (prev) void send(prev);
                    }}
                    canEscalate={effectiveEngine === "hermes" && !!chatId && !busy && !escalating}
                    onEscalate={() => {
                      const prev = previousUserText(items, idx) ?? undefined;
                      void retryWithClaude(prev);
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
          if (it.kind === "status") {
            return (
              <div key={it.key} className="flex items-center gap-1.5 px-1 text-caption text-fg-muted">
                <RotateCcw className="h-3 w-3 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0 break-words">{it.text}</span>
              </div>
            );
          }
          if (it.kind === "error") {
            return (
              <div key={it.key} className="space-y-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{it.text}</span>
                </div>
                {effectiveEngine === "hermes" && chatId && (
                  <button
                    type="button"
                    disabled={escalating || busy}
                    onClick={() => void retryWithClaude(previousUserText(items, idx) ?? undefined)}
                    className="control inline-flex items-center gap-1 rounded-md border border-danger/30 bg-surface px-2 text-caption font-medium text-fg hover:bg-raised disabled:opacity-40"
                  >
                    {escalating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-accent" />}
                    Retry with Claude
                  </button>
                )}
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
          <div className="flex items-center gap-2 text-caption text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-success" /> Thinking…
          </div>
        )}
        {confirmations.length >= 2 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/15 px-3 py-2 text-caption">
            <span className="font-semibold text-warning">{confirmations.length} actions waiting for approval</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={batchActing}
                onClick={() => void decideBatch(true)}
                className="control inline-flex items-center gap-1 rounded-lg bg-success px-2.5 text-caption font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {batchActing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                {batchArmed ? "Click again — includes high risk" : `Approve all (${confirmations.length})`}
              </button>
              <button
                type="button"
                disabled={batchActing}
                onClick={() => void decideBatch(false)}
                className="control inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-caption font-semibold text-fg hover:bg-raised disabled:opacity-50"
              >
                <X className="h-3 w-3" /> Deny all
              </button>
            </div>
          </div>
        )}
        {confirmations.map((c) => (
          <ConfirmationCard key={c.token} c={c} acting={actingToken === c.token || batchActing} onDecide={decide} />
        ))}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="shrink-0 space-y-1.5 border-t border-line p-2.5 pb-safe">
        {chatId && items.length > 0 && (
          <div className="flex items-center justify-between gap-2 px-0.5">
            <button
              type="button"
              onClick={() => setHandoffOpen((v) => !v)}
              className="control inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg"
              title="Promote this conversation into a coding agent run"
            >
              <Terminal className="h-3 w-3" /> Hand off to Run
            </button>
            {effectiveEngine === "hermes" && (
              <button
                type="button"
                disabled={escalating || busy}
                onClick={() => void retryWithClaude()}
                className="control inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-40"
                title="Escalate this conversation to a Claude chat"
              >
                {escalating ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowUpRight className="h-3 w-3" />}
                Escalate to Claude
              </button>
            )}
          </div>
        )}
        {handoffOpen && chatId && (
          <div className="space-y-2 rounded-xl border border-line bg-raised p-2.5 text-caption">
            <div className="flex items-center justify-between font-medium text-fg">
              <span>Hand off conversation to Agent Run</span>
              <button type="button" onClick={() => setHandoffOpen(false)} className="text-fg-muted hover:text-fg">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={handoffProjectId}
                onChange={(e) => setHandoffProjectId(e.target.value)}
                className="control min-w-[10rem] flex-1 rounded-lg border border-line bg-surface px-2 text-caption text-fg"
              >
                <option value="">Default workspace</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <EngineSelect
                value={handoffEngine}
                onChange={setHandoffEngine}
                className="control rounded-lg border border-line bg-surface px-2 text-caption text-fg"
              />
            </div>
            <input
              type="text"
              value={handoffExtra}
              onChange={(e) => setHandoffExtra(e.target.value)}
              placeholder="Optional extra instructions for the coding agent…"
              className="control w-full rounded-lg border border-line bg-surface px-2.5 text-caption text-fg outline-none focus:border-accent"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setHandoffOpen(false)}
                className="control rounded-lg border border-line px-2.5 text-caption text-fg-muted hover:bg-line"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={handoffLaunching}
                onClick={() => void launchHandoff()}
                className="control inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:opacity-90 disabled:opacity-40"
              >
                {handoffLaunching ? <Loader2 className="h-3 w-3 animate-spin" /> : <Terminal className="h-3 w-3" />}
                Start Run
              </button>
            </div>
          </div>
        )}
        {slashMatches.length > 0 && (
          <div className="max-h-44 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-lg">
            {slashMatches.map((r) => (
              <button
                key={r.command}
                type="button"
                onClick={() => {
                  setInput(r.prompt);
                  inputRef.current?.focus();
                }}
                className="flex w-full items-baseline justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption hover:bg-accent/10"
              >
                <span className="font-mono font-semibold text-accent">{r.command}</span>
                <span className="min-w-0 flex-1 truncate text-fg-muted">{r.description}</span>
              </button>
            ))}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {attachments.map((att) => (
              <div key={att.id} className="relative overflow-hidden rounded-lg border border-line bg-raised">
                <img src={withAuthQuery(att.url)} alt={att.name ?? "Attachment"} className="h-14 w-14 object-cover" />
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                  className="absolute right-0.5 top-0.5 rounded-full bg-surface/90 p-0.5 text-fg hover:bg-danger hover:text-white"
                  aria-label="Remove attachment"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        <DictationBanner dictation={dictation} />
        <div
          className={`rounded-xl border bg-surface transition-[border-color,box-shadow] ${
            dictation.isRecording
              ? "border-danger/60 ring-2 ring-danger/15"
              : dictation.isBusy
                ? "border-warning/50 ring-2 ring-warning/10"
                : "border-line focus-within:border-focus-quiet focus-within:ring-2 focus-within:ring-accent/10"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void uploadFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items ?? []);
              const imgFiles = items
                .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
                .map((it) => it.getAsFile())
                .filter((f): f is File => f !== null);
              if (imgFiles.length > 0) {
                e.preventDefault();
                void uploadFiles(imgFiles);
              }
            }}
            onKeyDown={(e) => {
              if (dictation.handleKeyDown(e)) return;
              if (slashMatches.length > 0 && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
                e.preventDefault();
                setInput(slashMatches[0].prompt);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            aria-label="Message"
            placeholder={busy ? "Agent is working…" : touch ? "Ask anything" : "Ask anything, or type / for recipes"}
            data-own-ring=""
            className="block max-h-40 min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-base text-fg placeholder:text-fg-muted outline-none md:text-body"
          />
          <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
            <button
              type="button"
              disabled={busy || uploading}
              onClick={() => fileInputRef.current?.click()}
              className="control flex shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-line hover:text-fg disabled:opacity-40"
              aria-label="Attach image"
              title="Attach image (or paste screenshot)"
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
            </button>
            <DictateButton
              dictation={dictation}
              variant="standalone"
              className={`rounded-lg ${dictation.isRecording || dictation.isBusy ? "" : "!border-transparent !bg-transparent hover:!bg-line"}`}
            />
            <span className="flex-1" />
            {isBusy(run) && chatId ? (
              <button
                onClick={cancel}
                className="control flex shrink-0 items-center justify-center rounded-lg bg-line text-fg hover:bg-danger/15 hover:text-danger"
                aria-label="Cancel turn"
                title="Cancel turn"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                onClick={() => void send()}
                disabled={(!input.trim() && attachments.length === 0) || busy}
                className="control flex shrink-0 items-center justify-center rounded-lg bg-accent text-on-accent transition-opacity hover:opacity-90 disabled:bg-line disabled:text-fg-muted"
                aria-label="Send"
                title={busy ? "Wait for the agent to finish" : !input.trim() && attachments.length === 0 ? "Type a message to send" : "Send"}
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        {hint && (
          <div aria-hidden className="hidden items-center gap-x-2.5 overflow-hidden whitespace-nowrap px-1 text-caption text-fg-muted md:flex">
            {hint.split(" · ").map((seg) => {
              const words = seg.split(" ");
              const n = words.findIndex((w) => /[a-z]/.test(w));
              const keys = words.slice(0, n < 0 ? words.length : n).join(" ");
              const label = n < 0 ? [] : words.slice(n);
              return (
                <span key={seg} className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-line px-1 font-mono text-hint text-fg-muted">{keys}</kbd>
                  {label.join(" ")}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function ToolChip({ tool }: { tool: ToolInfo }) {
  const [open, setOpen] = useState(false);
  const name = humanizeToolName(tool.name);
  const errorLine = tool.result?.isError ? (tool.result.text.split("\n").find((l) => l.trim()) ?? "").trim() : "";
  const out = formatToolOutput(tool.result?.text ?? "");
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
          <div className="rounded border border-line bg-raised/60 p-2">
            <ToolInputView input={tool.input} compact />
          </div>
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
      <div className="flex items-center gap-1.5 text-caption font-semibold text-warning">
        <ShieldQuestion className="h-3.5 w-3.5" /> Needs your approval
        <span className="ml-auto rounded bg-raised px-1.5 py-0.5 font-mono normal-case text-warning">{c.tool}</span>
      </div>
      <p className="mt-1.5 break-words text-body text-fg md:text-caption">{c.summary}</p>
      <details className="mt-1.5">
        <summary className="cursor-pointer text-caption text-fg-muted">Arguments</summary>
        <div className="mt-1 max-h-48 overflow-auto rounded border border-line bg-surface p-2">
          <ToolInputView input={c.args} compact />
        </div>
      </details>
      <div className="mt-2.5 flex gap-2">
        <button
          disabled={acting}
          onClick={approve}
          title={risk.label ? `${risk.label}${c.risk_confidence != null ? ` (confidence ${c.risk_confidence.toFixed(2)})` : ""}` : undefined}
          className={`control inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-caption font-semibold text-white disabled:opacity-50 ${risk.button}`}
        >
          {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {armed ? "Click again to approve — high risk" : risk.label ? `Approve · ${risk.label}` : "Approve"}
        </button>
        <button
          disabled={acting}
          onClick={() => onDecide(c, false)}
          className="control inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption font-semibold text-fg hover:bg-line disabled:opacity-50"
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

function AssistantActions({
  text,
  canRetry,
  onRetry,
  canEscalate,
  onEscalate,
}: {
  text: string;
  canRetry: boolean;
  onRetry: () => void;
  canEscalate?: boolean;
  onEscalate?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const btn =
    "control inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-40";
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
      {canEscalate && onEscalate && (
        <button type="button" className={btn} onClick={onEscalate}>
          <Sparkles className="h-3 w-3" aria-hidden /> Retry with Claude
        </button>
      )}
    </>
  );
}

import { useEffect, useState } from "react";
import {
  Bell,
  Check,
  FileText,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Terminal as TerminalIcon,
  Wrench,
  X,
} from "lucide-react";
import type { RunEventRecord } from "../types";
import { MarkdownContent } from "./MarkdownContent";

// Raw protocol chatter that carries no value in the timeline.
export const NOISE_EVENT_TYPES = new Set([
  "stream_event",
  "rate_limit_event",
  "tool_progress",
  "system",
  "thinking",
  "step_update",
]);

export interface ToolResultImage {
  src: string;
  mediaType?: string;
}

export interface ToolInfo {
  id?: string;
  name: string;
  input: Record<string, unknown>;
  result?: { text: string; images: ToolResultImage[]; isError: boolean };
}

export type DisplayItem =
  | { kind: "event"; key: string; ev: RunEventRecord }
  | { kind: "tools"; key: string; tools: ToolInfo[] };

export function safeParse(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const SAFE_IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;

function sniffImageMime(b64: string): string {
  if (b64.startsWith("iVBOR")) return "image/png";
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("R0lGOD")) return "image/gif";
  if (b64.startsWith("UklGR")) return "image/webp";
  if (b64.startsWith("PHN2Z")) return "image/svg+xml";
  return "image/png";
}

function toBase64Image(data: string, rawMime: unknown): ToolResultImage {
  if (/^data:image\//i.test(data)) {
    return { src: data };
  }
  const mediaType =
    typeof rawMime === "string" && SAFE_IMAGE_MIME.test(rawMime.trim())
      ? rawMime.trim()
      : sniffImageMime(data);
  return { src: `data:${mediaType};base64,${data}`, mediaType };
}

export function extractImageBlock(block: unknown): ToolResultImage | null {
  if (typeof block === "string") {
    return /^data:image\/[a-z0-9.+-]+;base64,/i.test(block) ? { src: block } : null;
  }
  if (!block || typeof block !== "object") return null;
  const o = block as Record<string, unknown>;

  // Anthropic / Claude Code: { type?: "image", source: { type?: "base64"|"url", media_type?, data?, url? } }
  if (o.source && typeof o.source === "object") {
    const src = o.source as Record<string, unknown>;
    if (typeof src.data === "string" && src.data.length > 0) {
      return toBase64Image(src.data, src.media_type ?? src.mimeType ?? src.mime_type);
    }
    if (typeof src.url === "string" && /^https?:\/\//i.test(src.url)) {
      return { src: src.url };
    }
  }

  // MCP image content block: { type: "image", data: "...", mimeType: "image/png" }
  if (o.type === "image" && typeof o.data === "string" && o.data.length > 0) {
    return toBase64Image(o.data, o.mimeType ?? o.mime_type ?? o.media_type);
  }

  // OpenAI-style: { type: "image_url", image_url: { url: "..." } | "..." }
  if (o.type === "image_url") {
    const url =
      typeof o.image_url === "string"
        ? o.image_url
        : o.image_url && typeof o.image_url === "object"
          ? (o.image_url as Record<string, unknown>).url
          : undefined;
    if (typeof url === "string" && (/^data:image\//i.test(url) || /^https?:\/\//i.test(url))) {
      return { src: url };
    }
  }

  return null;
}

export function parseToolResult(content: unknown): { text: string; images: ToolResultImage[] } {
  if (typeof content === "string") {
    const img = extractImageBlock(content);
    return img ? { text: "", images: [img] } : { text: content, images: [] };
  }
  if (Array.isArray(content)) {
    const textParts: string[] = [];
    const images: ToolResultImage[] = [];
    for (const c of content) {
      const img = extractImageBlock(c);
      if (img) {
        images.push(img);
        continue;
      }
      if (typeof c === "string") {
        textParts.push(c);
      } else if (c && typeof c === "object") {
        const o = c as { text?: unknown; tool_name?: unknown };
        if (typeof o.text === "string") textParts.push(o.text);
        else if (typeof o.tool_name === "string") textParts.push(`→ ${o.tool_name}`);
        else textParts.push(JSON.stringify(c));
      } else {
        textParts.push(String(c));
      }
    }
    return { text: textParts.join("\n"), images };
  }
  if (content == null) return { text: "", images: [] };
  const img = extractImageBlock(content);
  if (img) return { text: "", images: [img] };
  return { text: JSON.stringify(content, null, 2), images: [] };
}

export function resultToText(content: unknown): string {
  return parseToolResult(content).text;
}

export function firstLine(s: string, max = 140): string {
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export function toolSummary(name: string, input: Record<string, unknown>): string {
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  if (name === "Bash") return str("description") || firstLine(str("command"));
  // Antigravity tools: run_command, read_file, … carry a summary and PascalCase args.
  if (str("toolSummary")) return firstLine(str("toolSummary"));
  const pick =
    str("description") ||
    str("file_path") ||
    str("path") ||
    str("pattern") ||
    str("query") ||
    str("url") ||
    str("command") ||
    str("prompt") ||
    str("CommandLine") ||
    str("Path");
  if (pick) return firstLine(pick);
  const firstStr = Object.values(input).find((v) => typeof v === "string") as
    | string
    | undefined;
  return firstStr ? firstLine(firstStr) : "";
}

export function isMarkdownHref(href: string): boolean {
  const t = href.trim();
  if (!t) return false;
  const cleaned = t.split("#")[0].split("?")[0].replace(/:L?\d+(?:-L?\d+)?$/i, "");
  if (!cleaned.toLowerCase().endsWith(".md")) return false;
  if (/^https?:\/\//i.test(cleaned)) {
    return /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(blob|raw)\/.+\.md$/i.test(cleaned);
  }
  return true;
}

export function extractToolMarkdownPath(input: Record<string, unknown>): string | null {
  for (const key of ["file_path", "path", "Path", "TargetFile"]) {
    const val = input[key];
    if (typeof val === "string" && isMarkdownHref(val)) {
      return val.trim();
    }
  }
  return null;
}

export function buildDisplayItems(events: RunEventRecord[], showRaw = false): DisplayItem[] {
  if (showRaw) {
    return events.map((ev) => ({ kind: "event", key: `e${ev.seq}`, ev }));
  }

  // Pair each tool call with its result.
  const results = new Map<string, { text: string; images: ToolResultImage[]; isError: boolean }>();
  for (const ev of events) {
    if (ev.event_type !== "tool_result") continue;
    const p = safeParse(ev.payload_json);
    const list = Array.isArray(p.results) ? (p.results as Record<string, unknown>[]) : [];
    for (const r of list) {
      const id = typeof r.tool_use_id === "string" ? r.tool_use_id : "";
      if (id) {
        const parsed = parseToolResult(r.content);
        results.set(id, {
          text: parsed.text,
          images: parsed.images,
          isError: r.is_error === true,
        });
      }
    }
  }

  const out: DisplayItem[] = [];
  for (const ev of events) {
    if (NOISE_EVENT_TYPES.has(ev.event_type) || ev.event_type === "tool_result") {
      continue;
    }

    if (ev.event_type === "tool_use") {
      const p = safeParse(ev.payload_json);
      const text = typeof p.text === "string" ? p.text : "";
      if (text.trim()) {
        out.push({
          kind: "event",
          key: `e${ev.seq}-t`,
          ev: { ...ev, event_type: "assistant", payload_json: JSON.stringify({ text }) },
        });
      }
      const rawTools = Array.isArray(p.tools) ? (p.tools as Record<string, unknown>[]) : [];
      const tools: ToolInfo[] = rawTools.map((t) => {
        const id = typeof t.id === "string" ? t.id : undefined;
        return {
          id,
          name: typeof t.name === "string" ? t.name : "tool",
          input:
            t.input && typeof t.input === "object"
              ? (t.input as Record<string, unknown>)
              : {},
          result: id ? results.get(id) : undefined,
        };
      });
      const last = out[out.length - 1];
      if (last && last.kind === "tools") {
        last.tools.push(...tools);
      } else {
        out.push({ kind: "tools", key: `tools${ev.seq}`, tools });
      }
      continue;
    }

    if (ev.event_type === "assistant_delta") {
      const last = out[out.length - 1];
      if (
        last &&
        last.kind === "event" &&
        (last.ev.event_type === "assistant_delta" || last.ev.event_type === "assistant")
      ) {
        const prev = safeParse(last.ev.payload_json) as { text?: string };
        const curr = safeParse(ev.payload_json) as { text?: string };
        last.ev = {
          ...last.ev,
          event_type: "assistant",
          payload_json: JSON.stringify({
            ...prev,
            text: `${prev.text || ""}${curr.text || ""}`,
          }),
        };
        continue;
      }
    }

    out.push({ kind: "event", key: `e${ev.seq}`, ev });
  }
  return out;
}

export function getCurrentActivity(displayItems: DisplayItem[]): string | null {
  for (let i = displayItems.length - 1; i >= 0; i--) {
    const it = displayItems[i];
    if (it.kind === "tools") {
      const pending = [...it.tools].reverse().find((t) => !t.result);
      if (pending) return `${pending.name}: ${toolSummary(pending.name, pending.input)}`;
      return null;
    }
    return null;
  }
  return null;
}

export function ToolGroup({
  tools,
  onOpenMarkdownPath,
}: {
  tools: ToolInfo[];
  onOpenMarkdownPath?: (path: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
      <div className="flex items-center gap-1.5 border-b border-zinc-800/70 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
        <Wrench className="h-3 w-3" />
        {tools.length} step{tools.length === 1 ? "" : "s"}
      </div>
      <div className="divide-y divide-zinc-800/50">
        {tools.map((t, i) => (
          <ToolRow key={t.id || i} tool={t} onOpenMarkdownPath={onOpenMarkdownPath} />
        ))}
      </div>
    </div>
  );
}

export function ToolResultImages({
  images,
  altPrefix = "Tool output image",
}: {
  images: ToolResultImage[];
  altPrefix?: string;
}) {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!lightboxSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxSrc(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxSrc]);

  if (images.length === 0) return null;

  return (
    <>
      <div className="space-y-2">
        {images.map((img, i) => (
          <div
            key={i}
            className="overflow-hidden rounded border border-zinc-800 bg-zinc-900/40 p-2"
          >
            <button
              type="button"
              onClick={() => setLightboxSrc(img.src)}
              className="block max-w-full cursor-zoom-in rounded focus:outline-none focus:ring-2 focus:ring-indigo-500/60"
              title="Click to view full size"
            >
              <img
                src={img.src}
                alt={images.length > 1 ? `${altPrefix} (${i + 1})` : altPrefix}
                className="max-h-[480px] max-w-full rounded object-contain"
                loading="lazy"
              />
            </button>
          </div>
        ))}
      </div>
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs"
          onClick={() => setLightboxSrc(null)}
          role="dialog"
          aria-modal="true"
          aria-label={altPrefix}
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="absolute right-4 top-4 rounded-lg border border-zinc-700 bg-zinc-900/90 p-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white"
            aria-label="Close image preview"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={lightboxSrc}
            alt={altPrefix}
            className="max-h-[92vh] max-w-[95vw] rounded-lg object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}

function ToolRow({
  tool,
  onOpenMarkdownPath,
}: {
  tool: ToolInfo;
  onOpenMarkdownPath?: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = toolSummary(tool.name, tool.input);
  const mdPath = onOpenMarkdownPath ? extractToolMarkdownPath(tool.input) : null;
  const rawCommand = tool.input.command ?? tool.input.CommandLine;
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const output = tool.result?.text ?? "";
  const images = tool.result?.images ?? [];
  const trimmed = output.length > 6000 ? `${output.slice(0, 6000)}\n… (${output.length - 6000} more chars)` : output;

  return (
    <details
      className="group"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-xs hover:bg-zinc-900/60 [&::-webkit-details-marker]:hidden">
        {!tool.result ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
        ) : tool.result.isError ? (
          <X className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}
        <span className="shrink-0 rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
          {tool.name.replace(/^mcp__/, "")}
        </span>
        <span className="min-w-0 flex-1 truncate text-zinc-300">{summary}</span>
        {images.length > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-400">
            <ImageIcon className="h-3 w-3" />
            {images.length > 1 ? images.length : "img"}
          </span>
        )}
        {mdPath && onOpenMarkdownPath && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenMarkdownPath(mdPath);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/25 hover:text-indigo-200"
            title="Open in Markdown Preview"
          >
            <FileText className="h-3 w-3" />
            Preview
          </button>
        )}
      </summary>
      {open && (
        <div className="space-y-2 bg-zinc-950 px-3 pb-3 pt-1">
          {command ? (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-[11px] text-zinc-300">
              $ {command}
            </pre>
          ) : (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-[11px] text-zinc-400">
              {JSON.stringify(tool.input, null, 2)}
            </pre>
          )}
          {tool.result && (
            <>
              {images.length > 0 && (
                <ToolResultImages images={images} altPrefix={summary || tool.name} />
              )}
              {(trimmed || images.length === 0) && (
                <pre
                  className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border p-2 font-mono text-[11px] ${
                    tool.result.isError
                      ? "border-rose-500/30 bg-rose-500/5 text-rose-200"
                      : "border-zinc-800 bg-zinc-900/40 text-zinc-400"
                  }`}
                >
                  {trimmed || "(no output)"}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}

export function EventRow({
  event,
  showRaw = false,
  onOpenMarkdownPath,
}: {
  event: RunEventRecord;
  showRaw?: boolean;
  onOpenMarkdownPath?: (path: string) => void;
}) {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(event.payload_json);
  } catch {
    payload = { text: event.payload_json };
  }

  if (showRaw && event.raw_json) {
    return (
      <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-400">
        {event.raw_json}
      </pre>
    );
  }

  switch (event.event_type) {
    case "user_prompt":
    case "user_reply": {
      const raw = String(payload.prompt || payload.text || "");
      if (raw.includes("<task-notification>")) return <TaskNotificationRow text={raw} />;
      return (
        <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
            {event.event_type === "user_prompt" ? "Prompt" : "Your Reply"}
          </div>
          <div className="mt-1 whitespace-pre-wrap font-mono text-xs text-zinc-100">
            {raw}
          </div>
        </div>
      );
    }
    case "assistant":
    case "assistant_delta": {
      const text = String(payload.text || "");
      if (!text.trim()) return null;
      return (
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/70 px-4 py-3">
          <MarkdownContent
            content={text}
            onLinkClick={
              onOpenMarkdownPath
                ? (href) => {
                    if (isMarkdownHref(href)) {
                      onOpenMarkdownPath(href);
                      return true;
                    }
                    return false;
                  }
                : undefined
            }
            onMarkdownPathClick={onOpenMarkdownPath}
          />
        </div>
      );
    }
    case "question": {
      type Opt = { label?: string; description?: string };
      type Q = { question?: string; header?: string | null; options?: Opt[]; multi_select?: boolean };
      const list: Q[] =
        Array.isArray(payload.questions) && payload.questions.length > 0
          ? (payload.questions as Q[])
          : [
              {
                question: String(payload.question || "Agent is waiting for input"),
                options: Array.isArray(payload.options) ? (payload.options as Opt[]) : [],
              },
            ];
      return (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
            <HelpCircle className="h-3.5 w-3.5" />
            {list.length > 1 ? `${list.length} Questions` : "Question"}
            {payload.step_type ? ` (${String(payload.step_type)})` : ""}
          </div>
          <div className="mt-1 space-y-2.5">
            {list.map((q, qi) => (
              <div key={qi}>
                {list.length > 1 && (
                  <div className="text-[10px] font-medium text-amber-300/80">
                    {qi + 1}. {q.header || "Question"}
                    {q.multi_select ? " · multi-select" : ""}
                  </div>
                )}
                <div className="text-xs text-zinc-100">{q.question || "Agent is waiting for input"}</div>
                {(q.options?.length ?? 0) > 0 && (() => {
                  const hasDescriptions = q.options!.some((o) => Boolean(o.description?.trim()));
                  return hasDescriptions ? (
                    <div className="mt-2 space-y-1.5">
                      {q.options!.map((opt, idx) => {
                        const desc = opt.description?.trim();
                        return (
                          <div
                            key={idx}
                            className="rounded-md border border-amber-500/25 bg-zinc-900/80 px-2.5 py-1.5"
                          >
                            <div className="text-[11px] font-medium text-amber-200">
                              {opt.label || "Option"}
                            </div>
                            {desc && (
                              <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                                {desc}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {q.options!.map((opt, idx) => (
                        <span
                          key={idx}
                          className="rounded border border-amber-500/30 bg-zinc-900 px-2 py-0.5 text-[11px] text-amber-200"
                        >
                          {opt.label || "Option"}
                        </span>
                      ))}
                    </div>
                  );
                })()}
              </div>
            ))}
          </div>
        </div>
      );
    }
    case "tool_use": {
      const tools = Array.isArray(payload.tools) ? payload.tools : [];
      return (
        <details className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
          <summary className="flex cursor-pointer items-center gap-2 text-xs font-medium text-zinc-300">
            <Wrench className="h-3.5 w-3.5 text-sky-400" />
            Tool call:{" "}
            <span className="font-mono text-sky-300">
              {tools.map((t: { name?: string }) => t.name || "tool").join(", ")}
            </span>
          </summary>
          <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    }
    case "tool_result":
      return (
        <details className="rounded-lg border border-zinc-800/60 bg-zinc-950/40 px-3 py-1.5">
          <summary className="cursor-pointer font-mono text-[11px] text-zinc-500">
            Tool result
          </summary>
          <pre className="mt-1.5 max-h-48 overflow-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    case "result":
      return (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            payload.is_error
              ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/25 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <div className="flex items-center justify-between font-medium">
            <span>{payload.is_error ? "Run Failed" : "Turn Complete"}</span>
            <span className="font-mono text-[11px] opacity-80">
              {payload.duration_ms ? `${payload.duration_ms}ms` : ""}
              {payload.duration_seconds
                ? `${Number(payload.duration_seconds).toFixed(1)}s`
                : ""}
              {payload.total_cost_usd
                ? ` · $${Number(payload.total_cost_usd).toFixed(4)}`
                : ""}
            </span>
          </div>
        </div>
      );
    case "stderr":
    case "error":
      return (
        <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 font-mono text-[11px] text-rose-300">
          {String(payload.message || payload.text || JSON.stringify(payload))}
        </div>
      );
    case "terminal_started":
    case "terminal_resumed":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-[10px] text-zinc-500">
          <TerminalIcon className="h-3 w-3" />
          {event.event_type === "terminal_started" ? "started in terminal" : "resumed in terminal"}
          {payload.terminal ? ` ${String(payload.terminal)}` : ""}
        </div>
      );
    case "auto_ended":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-[10px] text-zinc-500">
          <TerminalIcon className="h-3 w-3" />
          {String(payload.text || "session ended")}
        </div>
      );
    case "init": {
      const model = payload.model ? String(payload.model) : "";
      const cwd = payload.cwd ? String(payload.cwd) : "";
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 font-mono text-[10px] text-zinc-500">
          <span>session started</span>
          {model && <span>{model}</span>}
          {cwd && <span className="truncate">{cwd}</span>}
        </div>
      );
    }
    case "thinking":
    case "system":
    case "stream_event":
    case "rate_limit_event":
    case "tool_progress":
      return null;
    default:
      return (
        <details className="rounded border border-zinc-800/50 px-2.5 py-1">
          <summary className="cursor-pointer font-mono text-[11px] text-zinc-500">
            {event.event_type}
          </summary>
          <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-zinc-400">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
  }
}

// ---- Task notifications (`<task-notification>` blocks injected as user turns) ----

type TaskNotification = { fields: Record<string, string>; events: string[] };

function parseTaskNotifications(text: string): { items: TaskNotification[]; rest: string } {
  const items: TaskNotification[] = [];
  const rest = text
    .replace(/<task-notification>([\s\S]*?)<\/task-notification>/g, (_, body: string) => {
      const events = [...body.matchAll(/<event>([\s\S]*?)<\/event>/g)].map((m) => m[1].trim());
      const fields: Record<string, string> = {};
      for (const m of body.replace(/<event>[\s\S]*?<\/event>/g, "").matchAll(/<([\w-]+)>([\s\S]*?)<\/\1>/g)) {
        fields[m[1]] = m[2].trim();
      }
      items.push({ fields, events });
      return "";
    })
    .trim();
  return { items, rest };
}

const LEVEL_STYLES: Record<string, string> = {
  ERROR: "bg-rose-500/15 text-rose-300",
  FATAL: "bg-rose-500/15 text-rose-300",
  WARN: "bg-amber-500/15 text-amber-300",
  WARNING: "bg-amber-500/15 text-amber-300",
  INFO: "bg-sky-500/15 text-sky-300",
  DEBUG: "bg-zinc-700/40 text-zinc-400",
};

/** Monitor lines look like `2026-12-10 13:12:42\tERROR\t233\tmessage`; anything else stays plain. */
function NotificationEvent({ line }: { line: string }) {
  const parts = line.split("\t");
  const levelIdx = parts.findIndex((p) => LEVEL_STYLES[p.trim().toUpperCase()]);
  if (parts.length < 2 || levelIdx < 0) {
    return <div className="whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-300">{line}</div>;
  }
  const level = parts[levelIdx].trim().toUpperCase();
  const before = parts.slice(0, levelIdx).join(" ");
  const after = parts.slice(levelIdx + 1);
  const code = after.length > 1 && /^\d+$/.test(after[0].trim()) ? after.shift()!.trim() : "";
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px]">
      {before && <span className="font-mono text-zinc-500">{before}</span>}
      <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${LEVEL_STYLES[level]}`}>{level}</span>
      {code && <span className="font-mono text-zinc-500">#{code}</span>}
      <span className="min-w-0 break-words text-zinc-200">{after.join(" ")}</span>
    </div>
  );
}

function TaskNotificationRow({ text }: { text: string }) {
  const { items, rest } = parseTaskNotifications(text);
  return (
    <div className="space-y-2">
      {items.map(({ fields, events }, i) => {
        const { summary, status, "task-id": taskId, ...other } = fields;
        const hasError = events.some((e) => /\t(ERROR|FATAL)\t/i.test(e)) || /fail|error|killed/i.test(status ?? "");
        return (
          <div
            key={i}
            className={`rounded-lg border px-3.5 py-2.5 ${
              hasError ? "border-rose-500/30 bg-rose-500/5" : "border-violet-500/25 bg-violet-500/5"
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-semibold uppercase tracking-wider text-violet-300">
              <Bell className="h-3.5 w-3.5" />
              Task notification
              {status && (
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono normal-case tracking-normal text-zinc-300">
                  {status}
                </span>
              )}
              {taskId && (
                <span className="ml-auto font-mono font-normal normal-case tracking-normal text-zinc-500">{taskId}</span>
              )}
            </div>
            {summary && <div className="mt-1 text-xs text-zinc-100">{summary}</div>}
            {events.length > 0 && (
              <div className="mt-2 space-y-1 rounded border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5">
                {events.map((e, j) => (
                  <NotificationEvent key={j} line={e} />
                ))}
              </div>
            )}
            {Object.entries(other).map(([k, v]) => (
              <details key={k} className="mt-1.5">
                <summary className="cursor-pointer font-mono text-[10px] text-zinc-500">{k}</summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-400">
                  {v}
                </pre>
              </details>
            ))}
          </div>
        );
      })}
      {rest && (
        <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3.5 py-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">Your Reply</div>
          <div className="mt-1 whitespace-pre-wrap font-mono text-xs text-zinc-100">{rest}</div>
        </div>
      )}
    </div>
  );
}

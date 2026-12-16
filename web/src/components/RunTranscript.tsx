// @ui-tokens
import { useState } from "react";
import {
  Bell,
  Check,
  ChevronRight,
  Copy,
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
import { FrontdoorRequestCard } from "./FrontdoorRequestCard";
import { useDialogLayer } from "./ui/Dialog";
import { formatToolOutput, ToolInputView, toReadable } from "./ToolDetails";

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

/** Absolute paths in a collapsed summary keep their last two segments: `/Users/a/b/src/x.ts` -> `…/src/x.ts`. */
export function shortenPaths(s: string): string {
  return s.replace(/(?<![\w.~])(?:\/[^\s/'"`]+){4,}/g, (p) => `…/${p.split("/").slice(-2).join("/")}`);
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

/** Events in `seq` order, one per `seq`: arrival order (SSE reconnects, late results) must not matter (B-47). */
export function sortEventsBySeq(events: readonly RunEventRecord[]): RunEventRecord[] {
  const bySeq = new Map<number, RunEventRecord>();
  for (const ev of events) if (!bySeq.has(ev.seq)) bySeq.set(ev.seq, ev);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function buildDisplayItems(input: RunEventRecord[], showRaw = false): DisplayItem[] {
  const events = sortEventsBySeq(input);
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
  const [open, setOpen] = useState(true);
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`hit-target flex w-full items-center gap-1.5 px-3 text-left text-caption font-semibold text-fg-muted hover:bg-line ${
          open ? "border-b border-line/70" : ""
        }`}
      >
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <Wrench className="h-3.5 w-3.5" aria-hidden />
        {tools.length} step{tools.length === 1 ? "" : "s"}
      </button>
      {open && (
        <div className="divide-y divide-line/50">
          {tools.map((t, i) => (
            <ToolRow key={t.id || i} tool={t} onOpenMarkdownPath={onOpenMarkdownPath} />
          ))}
        </div>
      )}
    </div>
  );
}

function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useDialogLayer(true, { onEscape: onClose });
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      <button
        type="button"
        onClick={onClose}
        className="hit-target absolute right-4 top-4 inline-flex items-center justify-center rounded-lg border border-line bg-raised/90 text-fg-muted hover:bg-line hover:text-fg"
        aria-label="Close image preview"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
      <img
        src={src}
        alt={alt}
        className="max-h-[92vh] max-w-[95vw] rounded-lg object-contain shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      />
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

  if (images.length === 0) return null;

  return (
    <>
      <div className="space-y-2">
        {images.map((img, i) => (
          <div
            key={i}
            className="overflow-hidden rounded border border-line bg-surface/40 p-2"
          >
            <button
              type="button"
              onClick={() => setLightboxSrc(img.src)}
              className="block max-w-full cursor-zoom-in rounded focus:ring-2 focus:ring-accent/60"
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
      {lightboxSrc && <ImageLightbox src={lightboxSrc} alt={altPrefix} onClose={() => setLightboxSrc(null)} />}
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
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const summary = shortenPaths(toolSummary(tool.name, tool.input));
  const mdPath = onOpenMarkdownPath ? extractToolMarkdownPath(tool.input) : null;
  const rawCommand = tool.input.command ?? tool.input.CommandLine;
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const output = formatToolOutput(tool.result?.text ?? "");
  const images = tool.result?.images ?? [];
  const trimmed = output.length > 6000 ? `${output.slice(0, 6000)}\n… (${output.length - 6000} more chars)` : output;

  return (
    <>
    <details
      className="group"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex min-h-11 lg:min-h-8 cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-caption hover:bg-line/60 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-90" aria-hidden />
        {!tool.result ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-success" />
        ) : tool.result.isError ? (
          <X className="h-3.5 w-3.5 shrink-0 text-danger" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-success" />
        )}
        <span className="shrink-0 rounded bg-accent/10 px-1.5 py-0.5 font-mono text-caption text-accent">
          {tool.name.replace(/^mcp__/, "")}
        </span>
        <span className="min-w-0 flex-1 truncate text-fg">{summary}</span>
        {images.length > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setPreview(true);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-raised/80 px-1.5 py-0.5 text-caption text-fg-muted hover:text-fg"
          >
            <ImageIcon className="h-3.5 w-3.5" aria-hidden />
            {images.length} {images.length === 1 ? "image" : "images"}
          </button>
        )}
        {mdPath && onOpenMarkdownPath && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenMarkdownPath(mdPath);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-accent/40 bg-accent/15 px-2 py-0.5 text-caption font-medium text-accent hover:bg-accent/25 hover:text-accent"
            title="Open in Markdown Preview"
          >
            <FileText className="h-3 w-3" />
            Preview
          </button>
        )}
      </summary>
      {open && (
        <div className="space-y-2 bg-surface px-3 pb-3 pt-1">
          {command ? (
            <div className="relative">
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface/60 p-2 pr-20 font-mono text-caption text-fg">
                $ {command}
              </pre>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(command).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                  });
                }}
                className="absolute right-1 top-1 inline-flex items-center gap-1 rounded border border-line bg-raised px-2 py-0.5 text-caption text-fg-muted hover:text-fg"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden />
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          ) : (
            <ToolInputView input={tool.input} />
          )}
          {tool.result && (
            <>
              {images.length > 0 && (
                <ToolResultImages images={images} altPrefix={summary || tool.name} />
              )}
              {(trimmed || images.length === 0) && (
                <pre
                  className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border p-2 font-mono text-caption ${
                    tool.result.isError
                      ? "border-danger/30 bg-danger/5 text-danger"
                      : "border-line bg-surface/40 text-fg-muted"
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
      {preview && images[0] && (
        <ImageLightbox src={images[0].src} alt={summary || tool.name} onClose={() => setPreview(false)} />
      )}
    </>
  );
}

export function EventRow({
  event,
  showRaw = false,
  runEnded = false,
  onOpenMarkdownPath,
}: {
  event: RunEventRecord;
  showRaw?: boolean;
  /** The run is completed, failed or cancelled: a question in it can no longer be answered. */
  runEnded?: boolean;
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
      <pre className="overflow-x-auto rounded-lg border border-line bg-surface p-2.5 font-mono text-caption text-fg-muted">
        {event.raw_json}
      </pre>
    );
  }

  switch (event.event_type) {
    case "frontdoor_request":
      return <FrontdoorRequestCard event={event} />;
    case "user_prompt":
    case "user_reply": {
      const { text: raw, from } = unwrapHcMessage(String(payload.prompt || payload.text || ""));
      if (raw.includes("<task-notification>")) return <TaskNotificationRow text={raw} />;
      return (
        <PromptBubble
          label={event.event_type === "user_prompt" ? "Prompt" : "Your Reply"}
          from={from}
          text={raw}
        />
      );
    }
    case "assistant":
    case "assistant_delta": {
      const text = String(payload.text || "");
      if (!text.trim()) return null;
      return (
        <div className="rounded-lg border border-line/80 bg-surface/70 px-4 py-3">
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
        <div
          className={`rounded-lg border px-3.5 py-2.5 ${
            runEnded ? "border-line bg-raised/40 opacity-70" : "border-warning/35 bg-warning/10"
          }`}
        >
          <div
            className={`flex items-center gap-1.5 text-caption font-semibold ${
              runEnded ? "text-fg-muted" : "text-warning"
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden />
            {list.length > 1 ? `${list.length} Questions` : "Question"}
            {payload.step_type ? ` (${String(payload.step_type)})` : ""}
            {runEnded && <span className="ml-auto normal-case tracking-normal">Run ended</span>}
          </div>
          <div className="mt-1 space-y-2.5">
            {list.map((q, qi) => (
              <div key={qi}>
                {list.length > 1 && (
                  <div className="text-caption font-medium text-warning/80">
                    {qi + 1}. {q.header || "Question"}
                    {q.multi_select ? " · multi-select" : ""}
                  </div>
                )}
                <div className="text-caption text-fg">{q.question || "Agent is waiting for input"}</div>
                {(q.options?.length ?? 0) > 0 && (() => {
                  const hasDescriptions = q.options!.some((o) => Boolean(o.description?.trim()));
                  return hasDescriptions ? (
                    <div className="mt-2 space-y-1.5">
                      {q.options!.map((opt, idx) => {
                        const desc = opt.description?.trim();
                        return (
                          <div
                            key={idx}
                            className="rounded-md border border-warning/25 bg-surface/80 px-2.5 py-1.5"
                          >
                            <div className="text-caption font-medium text-warning">
                              {opt.label || "Option"}
                            </div>
                            {desc && (
                              <p className="mt-0.5 text-caption leading-snug text-fg-muted">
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
                          className="rounded border border-warning/30 bg-surface px-2 py-0.5 text-caption text-warning"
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
        <details className="rounded-lg border border-line bg-surface/70 px-3 py-2">
          <summary className="flex cursor-pointer items-center gap-2 text-caption font-medium text-fg">
            <Wrench className="h-3.5 w-3.5 text-accent" />
            Tool call:{" "}
            <span className="font-mono text-accent">
              {tools.map((t: { name?: string }) => t.name || "tool").join(", ")}
            </span>
          </summary>
          <pre className="mt-2 overflow-x-auto font-mono text-caption text-fg-muted">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    }
    case "tool_result":
      return (
        <details className="rounded-lg border border-line/60 bg-surface/40 px-3 py-1.5">
          <summary className="cursor-pointer font-mono text-caption text-fg-muted">
            Tool result
          </summary>
          <pre className="mt-1.5 max-h-48 overflow-auto font-mono text-caption text-fg-muted">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      );
    case "result":
      return (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-caption ${
            payload.is_error
              ? "border-danger/30 bg-danger/10 text-danger"
              : "border-success/25 bg-success/10 text-success"
          }`}
        >
          <div className="flex items-center justify-between font-medium">
            <span>{payload.is_error ? "Run Failed" : "Turn Complete"}</span>
            <span className="font-mono text-caption opacity-80">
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
        <div className="rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 font-mono text-caption text-danger">
          {String(payload.message || payload.text || JSON.stringify(payload))}
        </div>
      );
    case "terminal_started":
    case "terminal_resumed":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-caption text-fg-muted">
          <TerminalIcon className="h-3 w-3" />
          {event.event_type === "terminal_started" ? "started in terminal" : "resumed in terminal"}
          {payload.terminal ? ` ${String(payload.terminal)}` : ""}
        </div>
      );
    case "auto_ended":
      return (
        <div className="flex items-center gap-1.5 px-1 font-mono text-caption text-fg-muted">
          <TerminalIcon className="h-3 w-3" />
          {String(payload.text || "session ended")}
        </div>
      );
    case "init": {
      const model = payload.model ? String(payload.model) : "";
      const cwd = payload.cwd ? String(payload.cwd) : "";
      return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 font-mono text-caption text-fg-muted">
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
        <details className="rounded border border-line/50 px-2.5 py-1">
          <summary className="cursor-pointer font-mono text-caption text-fg-muted">
            {event.event_type}
          </summary>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-caption text-fg-muted">
            {showRaw ? JSON.stringify(payload, null, 2) : toReadable(payload)}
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
  ERROR: "bg-danger/15 text-danger",
  FATAL: "bg-danger/15 text-danger",
  WARN: "bg-warning/15 text-warning",
  WARNING: "bg-warning/15 text-warning",
  INFO: "bg-accent/15 text-accent",
  DEBUG: "bg-raised/40 text-fg-muted",
};

/** Monitor lines look like `2026-12-10 13:12:42\tERROR\t233\tmessage`; anything else stays plain. */
function NotificationEvent({ line }: { line: string }) {
  const parts = line.split("\t");
  const levelIdx = parts.findIndex((p) => LEVEL_STYLES[p.trim().toUpperCase()]);
  if (parts.length < 2 || levelIdx < 0) {
    return <div className="whitespace-pre-wrap break-words font-mono text-caption text-fg">{line}</div>;
  }
  const level = parts[levelIdx].trim().toUpperCase();
  const before = parts.slice(0, levelIdx).join(" ");
  const after = parts.slice(levelIdx + 1);
  const code = after.length > 1 && /^\d+$/.test(after[0].trim()) ? after.shift()!.trim() : "";
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-caption">
      {before && <span className="font-mono text-fg-muted">{before}</span>}
      <span className={`rounded px-1.5 py-0.5 font-mono text-caption font-semibold ${LEVEL_STYLES[level]}`}>{level}</span>
      {code && <span className="font-mono text-fg-muted">#{code}</span>}
      <span className="min-w-0 break-words text-fg">{after.join(" ")}</span>
    </div>
  );
}

const LONG_PROMPT_LINES = 12;
const LONG_PROMPT_CHARS = 800;

export function isLongPrompt(text: string): boolean {
  if (text.length > LONG_PROMPT_CHARS) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
      if (lines > LONG_PROMPT_LINES) return true;
    }
  }
  return false;
}

/** `hc send` from another hc terminal wraps the text as `<hc from="t1">…</hc>`. */
export function unwrapHcMessage(text: string): { text: string; from: string | null } {
  let from: string | null = null;
  const out = text.replace(/<hc\s+from="([^"]*)"\s*>([\s\S]*?)<\/hc>/g, (_, f: string, body: string) => {
    from ??= f;
    return body.trim();
  });
  return { text: out.trim(), from };
}

function PromptBubble({ label, text, from }: { label: string; text: string; from?: string | null }) {
  const collapsible = isLongPrompt(text);
  const [expanded, setExpanded] = useState(false);
  const lineCount = text.split("\n").length;
  const shown = collapsible && !expanded
    ? `${text.split("\n").slice(0, 6).join("\n").slice(0, 480)}…`
    : text;

  return (
    <div className="rounded-lg border border-accent/25 bg-accent/10 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-caption font-semibold text-accent">
          {label}
          {from && (
            <span className="rounded bg-raised px-1.5 py-0.5 font-mono font-normal text-fg-muted">from {from}</span>
          )}
        </div>
        {collapsible && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-caption font-medium text-accent hover:underline"
          >
            {expanded ? "Collapse" : `Show full prompt (${lineCount} lines)`}
          </button>
        )}
      </div>
      <div className="mt-1 whitespace-pre-wrap font-mono text-caption text-fg">
        {shown}
      </div>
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
              hasError ? "border-danger/30 bg-danger/5" : "border-accent/25 bg-accent/5"
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption font-semibold text-accent">
              <Bell className="h-3.5 w-3.5" />
              Task notification
              {status && (
                <span className="rounded bg-raised px-1.5 py-0.5 font-mono normal-case tracking-normal text-fg">
                  {status}
                </span>
              )}
              {taskId && (
                <span className="ml-auto font-mono font-normal normal-case tracking-normal text-fg-muted">{taskId}</span>
              )}
            </div>
            {summary && <div className="mt-1 text-caption text-fg">{summary}</div>}
            {events.length > 0 && (
              <div className="mt-2 space-y-1 rounded border border-line bg-surface/60 px-2.5 py-1.5">
                {events.map((e, j) => (
                  <NotificationEvent key={j} line={e} />
                ))}
              </div>
            )}
            {Object.entries(other).map(([k, v]) => (
              <details key={k} className="mt-1.5">
                <summary className="cursor-pointer font-mono text-caption text-fg-muted">{k}</summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-caption text-fg-muted">
                  {v}
                </pre>
              </details>
            ))}
          </div>
        );
      })}
      {rest && (
        <div className="rounded-lg border border-accent/25 bg-accent/10 px-3.5 py-2.5">
          <div className="text-caption font-semibold text-accent">Your Reply</div>
          <div className="mt-1 whitespace-pre-wrap font-mono text-caption text-fg">{unwrapHcMessage(rest).text}</div>
        </div>
      )}
    </div>
  );
}

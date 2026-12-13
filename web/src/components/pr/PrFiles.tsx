// @ui-tokens
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { VoiceTextarea } from "../DictationControls";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { CollapsiblePane } from "../ui/ListDetail";
import { Switch } from "../ui/Switch";
import { Time } from "../ui/Time";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eye,
  FileCode,
  Folder,
  FolderTree,
  MessageSquarePlus,
  Rows2,
  Trash2,
} from "lucide-react";
import type { DiffFile, DiffLine } from "../../types";
import { Tooltip } from "../ui/Tooltip";
import { tokenKey, useHighlightedFile, type LineTokens } from "./highlight";
import {
  buildFileTree,
  hideWhitespace,
  toSplitRows,
  treeFileOrder,
  type Thread,
  type TreeNode,
} from "./prUtils";

export interface DraftInlineComment {
  id: string;
  path: string;
  line: number;
  side: "RIGHT" | "LEFT";
  body: string;
}

export interface DraftReply {
  id: string;
  commentId: number;
  path: string;
  body: string;
}

interface Props {
  files: DiffFile[];
  threads: Thread[];
  cacheKey: string;
  activeIdx: number;
  onActiveIdx: (i: number) => void;
  viewed: Set<string>;
  onToggleViewed: (path: string) => void;
  split: boolean;
  onSplit: (v: boolean) => void;
  ignoreWs: boolean;
  onIgnoreWs: (v: boolean) => void;
  drafts: DraftInlineComment[];
  onAddDraft: (d: Omit<DraftInlineComment, "id">) => void;
  onRemoveDraft: (id: string) => void;
  replies: DraftReply[];
  onQueueReply: (r: Omit<DraftReply, "id">) => void;
  onRemoveReply: (id: string) => void;
  onReplyNow: (commentId: number, body: string) => Promise<void>;
  /** bumps when keyboard "n"/"p" picks a thread to show */
  focusThread: number | null;
}

type Target = { path: string; line: number; side: "RIGHT" | "LEFT" };

export function PrFiles(p: Props) {
  const [treeOpen, setTreeOpen] = useState(false); // drawer below 1024px
  const wide = useMediaQuery("(min-width: 1024px)");
  const [tappedLine, setTappedLine] = useState<string | null>(null); // touch: line whose comment button shows
  const [composer, setComposer] = useState<Target | null>(null);
  const [composerText, setComposerText] = useState("");
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const on = () => setIsNarrow(window.innerWidth < 768);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  const tree = useMemo(() => buildFileTree(p.files), [p.files]);
  const order = useMemo(() => treeFileOrder(tree), [tree]);
  const file = p.files[p.activeIdx] || null;
  const shownFile = useMemo<DiffFile | null>(
    () => (file && p.ignoreWs ? { ...file, hunks: hideWhitespace(file.hunks) } : file),
    [file, p.ignoreWs]
  );
  const tokens = useHighlightedFile(shownFile, `${p.cacheKey}:${p.ignoreWs ? "w" : ""}`);
  const split = p.split && !isNarrow;

  useEffect(() => {
    setComposer(null);
    setComposerText("");
    setTappedLine(null);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [p.activeIdx]);

  useEffect(() => {
    if (p.focusThread == null) return;
    const el = document.getElementById(`thread-${p.focusThread}`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [p.focusThread, p.activeIdx]);

  const pos = order.indexOf(p.activeIdx);
  const go = (delta: number) => {
    const next = order[pos + delta];
    if (next !== undefined) p.onActiveIdx(next);
  };

  const fileThreads = useMemo(
    () => (file ? p.threads.filter((t) => t.path === file.new_path || t.path === file.old_path) : []),
    [p.threads, file]
  );
  const outdated = fileThreads.filter((t) => t.outdated);

  const threadsAt = (line: number | null | undefined, side: "LEFT" | "RIGHT") =>
    line == null ? [] : fileThreads.filter((t) => !t.outdated && t.line === line && t.side === side);
  const draftsAt = (line: number | null | undefined, side: "LEFT" | "RIGHT") =>
    line == null || !file ? [] : p.drafts.filter((d) => d.path === file.new_path && d.line === line && d.side === side);

  const startComment = (t: Target) => {
    setComposer(t);
    setComposerText("");
  };

  const lineTarget = (l: DiffLine): Target | null => {
    if (!file) return null;
    const side = l.kind === "del" ? "LEFT" : "RIGHT";
    const line = side === "LEFT" ? l.old_line : l.new_line;
    return line != null ? { path: file.new_path, line, side } : null;
  };

  const renderAnnotations = (targets: (Target | null)[]) => {
    const out: ReactNode[] = [];
    for (const t of targets) {
      if (!t) continue;
      threadsAt(t.line, t.side).forEach((th) =>
        out.push(
          <ThreadView
            key={`t${th.rootId}`}
            thread={th}
            replies={p.replies.filter((r) => th.comments.some((c) => c.id === r.commentId))}
            onQueueReply={(body) => p.onQueueReply({ commentId: th.rootId, path: th.path, body })}
            onRemoveReply={p.onRemoveReply}
            onReplyNow={(body) => p.onReplyNow(th.rootId, body)}
          />
        )
      );
      draftsAt(t.line, t.side).forEach((dc) =>
        out.push(<DraftView key={dc.id} draft={dc} onRemove={() => p.onRemoveDraft(dc.id)} />)
      );
      if (composer && composer.path === t.path && composer.line === t.line && composer.side === t.side) {
        out.push(
          <div key="composer" className="mx-2 sm:mx-8 my-2 rounded-lg border border-accent/40 bg-raised p-3 font-sans">
            <div className="mb-1.5 font-mono text-caption text-accent">
              {t.path}:{t.line} ({t.side === "LEFT" ? "old" : "new"})
            </div>
            <VoiceTextarea
              autoFocus
              rows={3}
              value={composerText}
              onValueChange={setComposerText}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && composerText.trim()) {
                  p.onAddDraft({ ...t, body: composerText.trim() });
                  setComposer(null);
                } else if (e.key === "Escape") setComposer(null);
              }}
              placeholder="Comment… (⌘/Ctrl+Enter to add)"
              className="w-full rounded-lg border border-line bg-surface p-2 text-caption text-fg focus:border-accent"
            />
            <div className="mt-2 flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button onClick={() => setComposer(null)} className="hit-target rounded-md border border-line px-2.5 py-1 text-caption text-fg-muted">
                Cancel
              </button>
              <button
                disabled={!composerText.trim()}
                onClick={() => {
                  p.onAddDraft({ ...t, body: composerText.trim() });
                  setComposer(null);
                }}
                className="hit-target rounded-md bg-accent px-3 py-1 text-caption font-semibold text-surface disabled:opacity-50"
              >
                Add to review
              </button>
            </div>
          </div>
        );
      }
    }
    return out;
  };

  const viewedCount = p.files.filter((f) => p.viewed.has(f.new_path)).length;

  const treeEl = (
    <FileTree
      nodes={tree}
      files={p.files}
      activeIdx={p.activeIdx}
      viewed={p.viewed}
      threads={p.threads}
      onPick={(i) => {
        p.onActiveIdx(i);
        setTreeOpen(false);
      }}
    />
  );

  if (p.files.length === 0) {
    return <div className="flex flex-1 items-center justify-center p-6 text-caption text-fg-muted">No diff to display.</div>;
  }

  return (
    <div className="flex flex-1 min-h-0">
      {/* Tree: a collapsible pane from 1024px, a drawer below it */}
      {wide ? (
        <CollapsiblePane id="pr-tree" label="Files" side="left" width={256}>
          <div className="border-b border-line px-3 py-2 text-caption text-fg-muted">
            {p.files.length} {p.files.length === 1 ? "file" : "files"} · {viewedCount}/{p.files.length} viewed
          </div>
          <div className="h-1 bg-raised">
            <div className="h-1 bg-success/70 transition-all" style={{ width: `${(viewedCount / p.files.length) * 100}%` }} />
          </div>
          <div className="flex-1 overflow-y-auto py-1">{treeEl}</div>
        </CollapsiblePane>
      ) : (
        <Dialog open={treeOpen} onClose={() => setTreeOpen(false)} label="Files" variant="drawer" side="left">
          <div className="px-3 pb-2 pt-2 text-caption text-fg-muted">
            {p.files.length} {p.files.length === 1 ? "file" : "files"} · {viewedCount}/{p.files.length} viewed
          </div>
          <div className="py-1">{treeEl}</div>
        </Dialog>
      )}

      <div className="flex flex-1 min-w-0 flex-col">
        {/* File toolbar */}
        {file && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-surface/40 px-2 sm:px-3 py-1.5">
            {!wide && (
              <IconButton label="Show files" onClick={() => setTreeOpen(true)} className="border border-line">
                <FolderTree className="h-4 w-4" aria-hidden />
              </IconButton>
            )}
            <IconButton label="Previous file (k)" onClick={() => go(-1)} disabled={pos <= 0}>
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </IconButton>
            <span className="text-caption text-fg-muted tabular-nums">
              {pos + 1}/{order.length}
            </span>
            <IconButton label="Next file (j)" onClick={() => go(1)} disabled={pos >= order.length - 1}>
              <ChevronRight className="h-4 w-4" aria-hidden />
            </IconButton>
            <Tooltip content={file.new_path}>
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-fg">
                {file.status === "renamed" && file.old_path !== file.new_path ? `${file.old_path} → ` : ""}
                {file.new_path}
              </span>
            </Tooltip>
            <span className="font-mono text-caption">
              <span className="text-success">+{file.additions}</span> <span className="text-danger">-{file.deletions}</span>
            </span>
            <div className="flex w-full sm:w-auto items-center gap-1.5">
              <Switch
                checked={p.viewed.has(file.new_path)}
                onChange={() => p.onToggleViewed(file.new_path)}
                label="Viewed"
              />
              <Tooltip content="Hide whitespace-only changes (w)">
                <button
                  type="button"
                  onClick={() => p.onIgnoreWs(!p.ignoreWs)}
                  aria-pressed={p.ignoreWs}
                  className={`hit-target rounded-md border px-2 py-1 text-caption ${p.ignoreWs ? "border-accent/50 bg-accent/15 text-accent" : "border-line text-fg-muted hover:text-fg"}`}
                >
                  Hide whitespace
                </button>
              </Tooltip>
              <Tooltip content="Side-by-side diff (s)">
                <button
                  type="button"
                  onClick={() => p.onSplit(!p.split)}
                  aria-pressed={p.split}
                  className={`hit-target hidden items-center gap-1 rounded-md border px-2 py-1 text-caption md:inline-flex ${p.split ? "border-accent/50 bg-accent/15 text-accent" : "border-line text-fg-muted hover:text-fg"}`}
                >
                  {p.split ? <Columns2 className="h-3.5 w-3.5" aria-hidden /> : <Rows2 className="h-3.5 w-3.5" aria-hidden />}
                  Split view
                </button>
              </Tooltip>
            </div>
          </div>
        )}

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto p-2 sm:p-3 font-mono text-caption">
          {outdated.length > 0 && (
            <div className="mb-3 space-y-1">
              <div className="font-sans text-caption text-fg-muted">Outdated comments on this file</div>
              {outdated.map((th) => (
                <ThreadView
                  key={th.rootId}
                  thread={th}
                  replies={p.replies.filter((r) => th.comments.some((c) => c.id === r.commentId))}
                  onQueueReply={(body) => p.onQueueReply({ commentId: th.rootId, path: th.path, body })}
                  onRemoveReply={p.onRemoveReply}
                  onReplyNow={(body) => p.onReplyNow(th.rootId, body)}
                />
              ))}
            </div>
          )}
          {shownFile && shownFile.hunks.length === 0 ? (
            <div className="py-12 text-center font-sans text-caption text-fg-muted">
              {p.ignoreWs ? "Only whitespace changes in this file." : "No textual changes (binary, rename or mode change)."}
            </div>
          ) : shownFile && p.viewed.has(shownFile.new_path) ? (
            <button
              onClick={() => p.onToggleViewed(shownFile.new_path)}
              className="w-full rounded-xl border border-dashed border-line py-8 text-center font-sans text-caption text-fg-muted hover:text-fg-muted"
            >
              <Eye className="mx-auto mb-1 h-4 w-4" /> Marked as viewed — click to expand
            </button>
          ) : (
            shownFile && (
              <div className="overflow-x-auto rounded-xl border border-line bg-surface">
                <div className={split ? "" : "w-max min-w-full"}>
                {shownFile.hunks.map((hunk, hIdx) => (
                  <div key={hIdx}>
                    <div className="border-y border-line/80 bg-raised/90 px-3 py-1 text-caption text-accent break-words">{hunk.header}</div>
                    {split
                      ? toSplitRows(hunk.lines).map((row, rIdx) => {
                          const lt = row.left ? (row.left.kind === "context" ? null : lineTarget(row.left)) : null;
                          const rt = row.right ? lineTarget(row.right) : null;
                          return (
                            <Fragment key={rIdx}>
                              <div className="flex items-stretch">
                                <SplitCell line={row.left} side="LEFT" tokens={tokens} onComment={startComment} target={lt} tapped={tappedLine} onTap={setTappedLine} />
                                <div className="w-px shrink-0 bg-line" />
                                <SplitCell line={row.right} side="RIGHT" tokens={tokens} onComment={startComment} target={rt} tapped={tappedLine} onTap={setTappedLine} />
                              </div>
                              {renderAnnotations([lt, rt])}
                            </Fragment>
                          );
                        })
                      : hunk.lines.map((line, lIdx) => {
                          const t = lineTarget(line);
                          return (
                            <Fragment key={lIdx}>
                              <UnifiedRow line={line} tokens={tokens} target={t} onComment={startComment} tapped={tappedLine} onTap={setTappedLine} />
                              {renderAnnotations([t])}
                            </Fragment>
                          );
                        })}
                  </div>
                ))}
                </div>
              </div>
            )
          )}
          {file && pos < order.length - 1 && (
            <div className="mt-3 flex justify-end font-sans">
              <button
                onClick={() => {
                  if (!p.viewed.has(file.new_path)) p.onToggleViewed(file.new_path);
                  go(1);
                }}
                className="inline-flex hit-target items-center gap-1 rounded-lg border border-line bg-line px-3 py-1.5 text-caption text-fg hover:bg-line"
              >
                Mark viewed & next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- rows ---------------- */

const BG: Record<string, string> = {
  add: "bg-success/10",
  del: "bg-danger/10",
  context: "",
};

function Code({ line, tokens }: { line: DiffLine; tokens: LineTokens | null }) {
  const key = tokenKey(line.kind, line.old_line, line.new_line);
  const toks = key && tokens ? tokens.get(key) : undefined;
  if (!toks) {
    const cls = line.kind === "add" ? "text-success" : line.kind === "del" ? "text-danger" : "text-fg-muted";
    return <span className={cls}>{line.content}</span>;
  }
  return (
    <>
      {toks.map((t, i) => (
        <span key={i} style={t.color ? { color: t.color } : undefined}>
          {t.content}
        </span>
      ))}
    </>
  );
}

const lineKey = (t: Target | null) => (t ? `${t.side}:${t.line}` : null);

/** On touch the button only shows for the tapped line; with a mouse it shows on hover or focus. */
function CommentBtn({ target, onComment, tapped }: { target: Target | null; onComment: (t: Target) => void; tapped: string | null }) {
  const shown = target !== null && lineKey(target) === tapped;
  return (
    <span className={`w-7 shrink-0 items-center justify-center flex ${shown ? "" : "max-md:hidden pointer-coarse:hidden"}`}>
      {target && (
        // The hit area is 32px (44px on touch) and overflows the row through negative margins, so rows keep their height.
        <button
          type="button"
          onClick={() => onComment(target)}
          className="hit-target group/cb -mx-0.5 -my-1.5 inline-flex items-center justify-center transition-opacity focus:opacity-100 max-md:-mx-2 max-md:-my-3 pointer-coarse:-mx-2 pointer-coarse:-my-3 md:pointer-fine:pointer-events-none md:pointer-fine:opacity-0 md:pointer-fine:group-hover:pointer-events-auto md:pointer-fine:group-hover:opacity-100"
          aria-label={`Comment on ${target.side === "LEFT" ? "old" : "new"} line ${target.line}`}
        >
          <span className="rounded bg-accent p-1.5 text-surface md:p-0.5">
            <MessageSquarePlus className="h-3 w-3" aria-hidden />
          </span>
        </button>
      )}
    </span>
  );
}

function UnifiedRow({
  line,
  tokens,
  target,
  onComment,
  tapped,
  onTap,
}: {
  line: DiffLine;
  tokens: LineTokens | null;
  target: Target | null;
  onComment: (t: Target) => void;
  tapped: string | null;
  onTap: (key: string | null) => void;
}) {
  const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
  const key = lineKey(target);
  return (
    <div
      onClick={key ? () => onTap(tapped === key ? null : key) : undefined}
      className={`group flex items-stretch ${BG[line.kind] ?? ""} ${line.kind === "context" ? "hover:bg-raised/60" : ""}`}
    >
      <span className="hidden w-10 shrink-0 select-none border-r border-line/60 px-1.5 py-0.5 text-right text-caption text-fg-muted sm:block">{line.old_line ?? ""}</span>
      <span className="w-9 sm:w-10 shrink-0 select-none border-r border-line/60 px-1.5 py-0.5 text-right text-caption text-fg-muted">{line.new_line ?? ""}</span>
      <CommentBtn target={target} onComment={onComment} tapped={tapped} />
      <pre className="min-w-0 flex-1 whitespace-pre px-2 py-0.5">
        <span className="select-none text-fg-muted">{sign}</span>
        <Code line={line} tokens={tokens} />
      </pre>
    </div>
  );
}

function SplitCell({
  line,
  side,
  tokens,
  target,
  onComment,
  tapped,
  onTap,
}: {
  line: DiffLine | null;
  side: "LEFT" | "RIGHT";
  tokens: LineTokens | null;
  target: Target | null;
  onComment: (t: Target) => void;
  tapped: string | null;
  onTap: (key: string | null) => void;
}) {
  if (!line) return <div className="w-1/2 min-w-0 bg-raised/40" />;
  const num = side === "LEFT" ? line.old_line : line.new_line;
  const bg = line.kind === "context" ? "" : BG[line.kind];
  const key = lineKey(target);
  return (
    <div
      onClick={key ? () => onTap(tapped === key ? null : key) : undefined}
      className={`group flex w-1/2 min-w-0 items-stretch ${bg}`}
    >
      <span className="w-10 shrink-0 select-none border-r border-line/60 px-1.5 py-0.5 text-right text-caption text-fg-muted">{num ?? ""}</span>
      <CommentBtn target={target} onComment={onComment} tapped={tapped} />
      <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all px-2 py-0.5">
        <Code line={line} tokens={tokens} />
      </pre>
    </div>
  );
}

/* ---------------- comments ---------------- */

function ThreadView({
  thread,
  replies,
  onQueueReply,
  onRemoveReply,
  onReplyNow,
}: {
  thread: Thread;
  replies: DraftReply[];
  onQueueReply: (body: string) => void;
  onRemoveReply: (id: string) => void;
  onReplyNow: (body: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div id={`thread-${thread.rootId}`} className="mx-2 sm:mx-8 my-1.5 rounded-lg border border-line bg-raised font-sans text-caption">
      <button
        onClick={() => setCollapsed((v) => !v)}
        className="flex w-full items-center gap-1.5 border-b border-line px-2.5 py-1.5 text-left text-caption text-fg-muted"
      >
        <ChevronDown className={`h-3 w-3 transition-transform ${collapsed ? "-rotate-90" : ""}`} />
        {thread.comments.length} comment{thread.comments.length === 1 ? "" : "s"}
        {thread.outdated && <span className="rounded bg-line px-1 text-warning">outdated</span>}
        {thread.outdated && thread.line != null && <span className="font-mono">L{thread.line}</span>}
      </button>
      {!collapsed && (
        <div className="space-y-2.5 p-2.5">
          {thread.comments.map((c) => (
            <div key={c.id}>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-fg-muted">{c.user?.login || "reviewer"}</span>
                <Time value={c.created_at} className="text-caption text-fg-muted" />
              </div>
              <div className="mt-0.5 whitespace-pre-wrap break-words text-fg">{c.body}</div>
            </div>
          ))}
          {replies.map((r) => (
            <div key={r.id} className="flex items-start justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 p-2">
              <div className="min-w-0">
                <div className="text-caption font-semibold text-warning">Pending reply</div>
                <div className="whitespace-pre-wrap break-words text-fg">{r.body}</div>
              </div>
              <button onClick={() => onRemoveReply(r.id)} className="shrink-0 p-1 text-fg-muted hover:text-danger" aria-label="Remove pending reply">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          {open ? (
            <div>
              <VoiceTextarea
                autoFocus
                rows={2}
                value={text}
                onValueChange={setText}
                onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
                placeholder="Reply…"
                className="w-full rounded-md border border-line bg-surface p-2 text-caption text-fg focus:border-accent"
              />
              {err && <p className="mt-1 text-caption text-danger break-words">{err}</p>}
              <div className="mt-1.5 flex flex-col-reverse sm:flex-row justify-end gap-1.5">
                <button onClick={() => setOpen(false)} className="hit-target rounded-md border border-line px-2.5 py-1 text-caption text-fg-muted">
                  Cancel
                </button>
                <button
                  disabled={!text.trim() || busy}
                  onClick={() => {
                    onQueueReply(text.trim());
                    setText("");
                    setOpen(false);
                  }}
                  className="hit-target rounded-md border border-accent/40 bg-accent/15 px-2.5 py-1 text-caption text-accent disabled:opacity-50"
                >
                  Add to review
                </button>
                <button
                  disabled={!text.trim() || busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr("");
                    try {
                      await onReplyNow(text.trim());
                      setText("");
                      setOpen(false);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : "Reply failed");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="hit-target rounded-md bg-accent px-3 py-1 text-caption font-semibold text-surface disabled:opacity-50"
                >
                  {busy ? "Posting…" : "Reply now"}
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setOpen(true)} className="w-full rounded-md border border-line bg-surface px-2 py-2 md:py-1.5 text-left text-fg-muted hover:text-fg-muted">
              Reply…
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DraftView({ draft, onRemove }: { draft: DraftInlineComment; onRemove: () => void }) {
  return (
    <div className="mx-2 sm:mx-8 my-1.5 flex items-start justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 font-sans text-caption">
      <div className="min-w-0">
        <div className="text-caption font-semibold text-warning">
          Pending comment ({draft.side === "LEFT" ? "old" : "new"} L{draft.line})
        </div>
        <div className="mt-0.5 whitespace-pre-wrap break-words text-fg">{draft.body}</div>
      </div>
      <button onClick={onRemove} className="shrink-0 p-2 -m-1 md:p-0 md:m-0 text-fg-muted hover:text-danger" aria-label="Remove comment">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/* ---------------- tree ---------------- */

function FileTree({
  nodes,
  files,
  activeIdx,
  viewed,
  threads,
  onPick,
  depth = 0,
}: {
  nodes: TreeNode[];
  files: DiffFile[];
  activeIdx: number;
  viewed: Set<string>;
  threads: Thread[];
  onPick: (i: number) => void;
  depth?: number;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  return (
    <ul>
      {nodes.map((n) => {
        if (n.fileIdx === undefined) {
          const isClosed = closed.has(n.path);
          return (
            <li key={`d:${n.path}`}>
              <button
                onClick={() =>
                  setClosed((s) => {
                    const next = new Set(s);
                    if (next.has(n.path)) next.delete(n.path);
                    else next.add(n.path);
                    return next;
                  })
                }
                className="flex w-full items-center gap-1 py-1.5 md:py-1 pr-2 text-left text-caption text-fg-muted hover:bg-raised"
                style={{ paddingLeft: 8 + depth * 12 }}
              >
                <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${isClosed ? "-rotate-90" : ""}`} />
                <Folder className="h-3 w-3 shrink-0 text-fg-muted" />
                <span className="truncate">{n.name}</span>
              </button>
              {!isClosed && (
                <FileTree nodes={n.children} files={files} activeIdx={activeIdx} viewed={viewed} threads={threads} onPick={onPick} depth={depth + 1} />
              )}
            </li>
          );
        }
        const f = files[n.fileIdx];
        const isViewed = viewed.has(f.new_path);
        const nComments = threads.filter((t) => t.path === f.new_path).length;
        const active = n.fileIdx === activeIdx;
        return (
          <li key={`f:${n.path}:${n.fileIdx}`}>
            <Tooltip content={f.new_path}>
            <button
              onClick={() => onPick(n.fileIdx!)}
              className={`flex w-full items-center gap-1.5 py-1.5 md:py-1 pr-2 text-left text-caption ${
                active ? "bg-accent/15 text-accent" : isViewed ? "text-fg-muted hover:bg-raised" : "text-fg-muted hover:bg-raised"
              }`}
              style={{ paddingLeft: 20 + depth * 12 }}
            >
              <FileCode className={`h-3 w-3 shrink-0 ${f.status === "added" ? "text-success" : f.status === "deleted" ? "text-danger" : "text-fg-muted"}`} />
              <span className={`min-w-0 flex-1 truncate ${isViewed ? "line-through decoration-line" : ""}`}>{n.name}</span>
              {nComments > 0 && <span className="shrink-0 rounded bg-line px-1 text-caption text-fg-muted">{nComments}</span>}
              <span className="shrink-0 font-mono text-caption">
                <span className="text-success">+{f.additions}</span> <span className="text-danger">-{f.deletions}</span>
              </span>
            </button>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

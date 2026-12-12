import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { VoiceTextarea } from "../DictationControls";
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
  X,
} from "lucide-react";
import type { DiffFile, DiffLine } from "../../types";
import { tokenKey, useHighlightedFile, type LineTokens } from "./highlight";
import {
  buildFileTree,
  hideWhitespace,
  timeAgo,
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
  const [treeOpen, setTreeOpen] = useState(false); // mobile drawer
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
          <div key="composer" className="mx-2 sm:mx-8 my-2 rounded-lg border border-indigo-500/40 bg-zinc-900 p-3 font-sans">
            <div className="mb-1.5 font-mono text-[10px] text-indigo-300">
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
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs text-zinc-100 outline-none focus:border-indigo-500"
            />
            <div className="mt-2 flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button onClick={() => setComposer(null)} className="min-h-10 md:min-h-0 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300">
                Cancel
              </button>
              <button
                disabled={!composerText.trim()}
                onClick={() => {
                  p.onAddDraft({ ...t, body: composerText.trim() });
                  setComposer(null);
                }}
                className="min-h-10 md:min-h-0 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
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
    return <div className="flex flex-1 items-center justify-center p-6 text-xs text-zinc-500">No diff to display.</div>;
  }

  return (
    <div className="flex flex-1 min-h-0">
      {/* Desktop tree */}
      <aside className="hidden md:flex w-64 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/40">
        <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
          <span>
            {p.files.length} files · {viewedCount}/{p.files.length} viewed
          </span>
        </div>
        <div className="h-1 bg-zinc-900">
          <div className="h-1 bg-emerald-500/70 transition-all" style={{ width: `${(viewedCount / p.files.length) * 100}%` }} />
        </div>
        <div className="flex-1 overflow-y-auto py-1">{treeEl}</div>
      </aside>

      {/* Mobile drawer */}
      {treeOpen && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setTreeOpen(false)}>
          <div className="absolute inset-0 bg-black/60" />
          <div className="absolute inset-y-0 left-0 w-[85%] max-w-xs overflow-y-auto border-r border-zinc-800 bg-zinc-950 py-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-3 pb-2 text-xs text-zinc-400">
              <span>
                {viewedCount}/{p.files.length} viewed
              </span>
              <button onClick={() => setTreeOpen(false)} className="p-2 -m-2" aria-label="Close file list">
                <X className="h-4 w-4" />
              </button>
            </div>
            {treeEl}
          </div>
        </div>
      )}

      <div className="flex flex-1 min-w-0 flex-col">
        {/* File toolbar */}
        {file && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800 bg-zinc-950/40 px-2 sm:px-3 py-1.5">
            <button onClick={() => setTreeOpen(true)} className="md:hidden rounded-md border border-zinc-800 p-2 text-zinc-300" aria-label="Show files">
              <FolderTree className="h-4 w-4" />
            </button>
            <button onClick={() => go(-1)} disabled={pos <= 0} className="rounded-md p-2 md:p-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-30" title="Previous file (k)" aria-label="Previous file">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-[10px] text-zinc-500 tabular-nums">
              {pos + 1}/{order.length}
            </span>
            <button onClick={() => go(1)} disabled={pos >= order.length - 1} className="rounded-md p-2 md:p-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-30" title="Next file (j)" aria-label="Next file">
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-200" title={file.new_path}>
              {file.status === "renamed" && file.old_path !== file.new_path ? `${file.old_path} → ` : ""}
              {file.new_path}
            </span>
            <span className="font-mono text-[11px]">
              <span className="text-emerald-400">+{file.additions}</span> <span className="text-rose-400">-{file.deletions}</span>
            </span>
            <div className="flex w-full sm:w-auto items-center gap-1.5">
              <label className="inline-flex min-h-9 md:min-h-0 cursor-pointer items-center gap-1 rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-300" title="Mark viewed (v)">
                <input type="checkbox" checked={p.viewed.has(file.new_path)} onChange={() => p.onToggleViewed(file.new_path)} />
                Viewed
              </label>
              <button
                onClick={() => p.onIgnoreWs(!p.ignoreWs)}
                className={`min-h-9 md:min-h-0 rounded-md border px-2 py-1 text-[11px] ${p.ignoreWs ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200" : "border-zinc-800 text-zinc-400"}`}
                title="Hide whitespace-only changes (w)"
              >
                Hide whitespace
              </button>
              <button
                onClick={() => p.onSplit(!p.split)}
                className="hidden md:inline-flex items-center gap-1 rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                title="Toggle split / unified (s)"
              >
                {p.split ? <Rows2 className="h-3.5 w-3.5" /> : <Columns2 className="h-3.5 w-3.5" />}
                {p.split ? "Unified" : "Split"}
              </button>
            </div>
          </div>
        )}

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto p-2 sm:p-3 font-mono text-xs">
          {outdated.length > 0 && (
            <div className="mb-3 space-y-1">
              <div className="font-sans text-[11px] text-zinc-500">Outdated comments on this file</div>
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
            <div className="py-12 text-center font-sans text-xs text-zinc-500">
              {p.ignoreWs ? "Only whitespace changes in this file." : "No textual changes (binary, rename or mode change)."}
            </div>
          ) : shownFile && p.viewed.has(shownFile.new_path) ? (
            <button
              onClick={() => p.onToggleViewed(shownFile.new_path)}
              className="w-full rounded-xl border border-dashed border-zinc-800 py-8 text-center font-sans text-xs text-zinc-500 hover:text-zinc-300"
            >
              <Eye className="mx-auto mb-1 h-4 w-4" /> Marked as viewed — click to expand
            </button>
          ) : (
            shownFile && (
              <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950">
                {shownFile.hunks.map((hunk, hIdx) => (
                  <div key={hIdx}>
                    <div className="border-y border-zinc-800/80 bg-zinc-900/90 px-3 py-1 text-[11px] text-indigo-300 break-words">{hunk.header}</div>
                    {split
                      ? toSplitRows(hunk.lines).map((row, rIdx) => {
                          const lt = row.left ? (row.left.kind === "context" ? null : lineTarget(row.left)) : null;
                          const rt = row.right ? lineTarget(row.right) : null;
                          return (
                            <Fragment key={rIdx}>
                              <div className="flex items-stretch">
                                <SplitCell line={row.left} side="LEFT" tokens={tokens} onComment={startComment} target={lt} />
                                <div className="w-px shrink-0 bg-zinc-800" />
                                <SplitCell line={row.right} side="RIGHT" tokens={tokens} onComment={startComment} target={rt} />
                              </div>
                              {renderAnnotations([lt, rt])}
                            </Fragment>
                          );
                        })
                      : hunk.lines.map((line, lIdx) => {
                          const t = lineTarget(line);
                          return (
                            <Fragment key={lIdx}>
                              <UnifiedRow line={line} tokens={tokens} target={t} onComment={startComment} />
                              {renderAnnotations([t])}
                            </Fragment>
                          );
                        })}
                  </div>
                ))}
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
                className="inline-flex min-h-10 md:min-h-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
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
  add: "bg-emerald-500/10",
  del: "bg-rose-500/10",
  context: "",
};

function Code({ line, tokens }: { line: DiffLine; tokens: LineTokens | null }) {
  const key = tokenKey(line.kind, line.old_line, line.new_line);
  const toks = key && tokens ? tokens.get(key) : undefined;
  if (!toks) {
    const cls = line.kind === "add" ? "text-emerald-200" : line.kind === "del" ? "text-rose-200" : "text-zinc-300";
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

function CommentBtn({ target, onComment }: { target: Target | null; onComment: (t: Target) => void }) {
  return (
    <span className="w-7 shrink-0 flex items-center justify-center">
      {target && (
        <button
          onClick={() => onComment(target)}
          className="opacity-60 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 rounded bg-indigo-600 p-1.5 md:p-0.5 text-white transition-opacity"
          title={`Comment on line ${target.line}`}
          aria-label={`Comment on ${target.side === "LEFT" ? "old" : "new"} line ${target.line}`}
        >
          <MessageSquarePlus className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

function UnifiedRow({ line, tokens, target, onComment }: { line: DiffLine; tokens: LineTokens | null; target: Target | null; onComment: (t: Target) => void }) {
  const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
  return (
    <div className={`group flex items-stretch ${BG[line.kind] ?? ""} ${line.kind === "context" ? "hover:bg-zinc-900/60" : ""}`}>
      <span className="w-9 sm:w-10 shrink-0 select-none border-r border-zinc-800/60 px-1.5 py-0.5 text-right text-[10px] text-zinc-600">{line.old_line ?? ""}</span>
      <span className="w-9 sm:w-10 shrink-0 select-none border-r border-zinc-800/60 px-1.5 py-0.5 text-right text-[10px] text-zinc-600">{line.new_line ?? ""}</span>
      <CommentBtn target={target} onComment={onComment} />
      <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all px-2 py-0.5">
        <span className="select-none text-zinc-600">{sign}</span>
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
}: {
  line: DiffLine | null;
  side: "LEFT" | "RIGHT";
  tokens: LineTokens | null;
  target: Target | null;
  onComment: (t: Target) => void;
}) {
  if (!line) return <div className="w-1/2 min-w-0 bg-zinc-900/40" />;
  const num = side === "LEFT" ? line.old_line : line.new_line;
  const bg = line.kind === "context" ? "" : BG[line.kind];
  return (
    <div className={`group flex w-1/2 min-w-0 items-stretch ${bg}`}>
      <span className="w-10 shrink-0 select-none border-r border-zinc-800/60 px-1.5 py-0.5 text-right text-[10px] text-zinc-600">{num ?? ""}</span>
      <CommentBtn target={target} onComment={onComment} />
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
    <div id={`thread-${thread.rootId}`} className="mx-2 sm:mx-8 my-1.5 rounded-lg border border-zinc-700 bg-zinc-900 font-sans text-xs">
      <button
        onClick={() => setCollapsed((v) => !v)}
        className="flex w-full items-center gap-1.5 border-b border-zinc-800 px-2.5 py-1.5 text-left text-[10px] text-zinc-500"
      >
        <ChevronDown className={`h-3 w-3 transition-transform ${collapsed ? "-rotate-90" : ""}`} />
        {thread.comments.length} comment{thread.comments.length === 1 ? "" : "s"}
        {thread.outdated && <span className="rounded bg-zinc-800 px-1 text-amber-300">outdated</span>}
        {thread.outdated && thread.line != null && <span className="font-mono">L{thread.line}</span>}
      </button>
      {!collapsed && (
        <div className="space-y-2.5 p-2.5">
          {thread.comments.map((c) => (
            <div key={c.id}>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-zinc-300">{c.user?.login || "reviewer"}</span>
                <span className="text-[10px] text-zinc-500">{timeAgo(c.created_at)}</span>
              </div>
              <div className="mt-0.5 whitespace-pre-wrap break-words text-zinc-200">{c.body}</div>
            </div>
          ))}
          {replies.map((r) => (
            <div key={r.id} className="flex items-start justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase text-amber-300">Pending reply</div>
                <div className="whitespace-pre-wrap break-words text-zinc-100">{r.body}</div>
              </div>
              <button onClick={() => onRemoveReply(r.id)} className="shrink-0 p-1 text-zinc-400 hover:text-rose-400" aria-label="Remove pending reply">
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
                className="w-full rounded-md border border-zinc-800 bg-zinc-950 p-2 text-xs text-zinc-100 outline-none focus:border-indigo-500"
              />
              {err && <p className="mt-1 text-[11px] text-rose-300 break-words">{err}</p>}
              <div className="mt-1.5 flex flex-col-reverse sm:flex-row justify-end gap-1.5">
                <button onClick={() => setOpen(false)} className="min-h-10 md:min-h-0 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300">
                  Cancel
                </button>
                <button
                  disabled={!text.trim() || busy}
                  onClick={() => {
                    onQueueReply(text.trim());
                    setText("");
                    setOpen(false);
                  }}
                  className="min-h-10 md:min-h-0 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-xs text-indigo-200 disabled:opacity-50"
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
                  className="min-h-10 md:min-h-0 rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {busy ? "Posting…" : "Reply now"}
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setOpen(true)} className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 py-2 md:py-1.5 text-left text-zinc-500 hover:text-zinc-300">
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
    <div className="mx-2 sm:mx-8 my-1.5 flex items-start justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 font-sans text-xs">
      <div className="min-w-0">
        <div className="text-[10px] font-semibold uppercase text-amber-300">
          Pending comment ({draft.side === "LEFT" ? "old" : "new"} L{draft.line})
        </div>
        <div className="mt-0.5 whitespace-pre-wrap break-words text-zinc-100">{draft.body}</div>
      </div>
      <button onClick={onRemove} className="shrink-0 p-2 -m-1 md:p-0 md:m-0 text-zinc-400 hover:text-rose-400" aria-label="Remove comment">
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
                className="flex w-full items-center gap-1 py-1.5 md:py-1 pr-2 text-left text-[11px] text-zinc-400 hover:bg-zinc-900"
                style={{ paddingLeft: 8 + depth * 12 }}
              >
                <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${isClosed ? "-rotate-90" : ""}`} />
                <Folder className="h-3 w-3 shrink-0 text-zinc-500" />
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
            <button
              onClick={() => onPick(n.fileIdx!)}
              className={`flex w-full items-center gap-1.5 py-1.5 md:py-1 pr-2 text-left text-[11px] ${
                active ? "bg-indigo-500/15 text-indigo-200" : isViewed ? "text-zinc-600 hover:bg-zinc-900" : "text-zinc-300 hover:bg-zinc-900"
              }`}
              style={{ paddingLeft: 20 + depth * 12 }}
              title={f.new_path}
            >
              <FileCode className={`h-3 w-3 shrink-0 ${f.status === "added" ? "text-emerald-400" : f.status === "deleted" ? "text-rose-400" : "text-zinc-500"}`} />
              <span className={`min-w-0 flex-1 truncate ${isViewed ? "line-through decoration-zinc-700" : ""}`}>{n.name}</span>
              {nComments > 0 && <span className="shrink-0 rounded bg-zinc-800 px-1 text-[9px] text-zinc-300">{nComments}</span>}
              <span className="shrink-0 font-mono text-[9px]">
                <span className="text-emerald-500">+{f.additions}</span> <span className="text-rose-500">-{f.deletions}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

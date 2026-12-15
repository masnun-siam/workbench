// @ui-tokens
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Archive,
  Check,
  CloudDownload,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  History,
  Loader2,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api";
import Select from "../components/Select";
import { Dialog } from "../components/ui/Dialog";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { Menu, type MenuItem } from "../components/ui/Menu";
import { PageHeader } from "../components/ui/PageHeader";
import { useGlobalProject } from "../components/ui/ProjectScope";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tabs } from "../components/ui/Tabs";
import { Time } from "../components/ui/Time";
import { useConfirm } from "../lib/confirm";
import {
  cleanupCandidates,
  diffLineKind,
  fileStatus,
  filterBranches,
  groupFiles,
  localNameOf,
  trackingText,
  type DiffLineKind,
} from "../lib/gitPanel";
import { useToast } from "../lib/toast";
import { useTab, useUrlParam } from "../lib/urlState";
import type { GitBranchInfo, GitFileChange, GitOpRequest, GitOpResult, GitOverview } from "../types";

type View = "changes" | "branches" | "stashes" | "history";
const VIEWS: View[] = ["changes", "branches", "stashes", "history"];

const btn =
  "control inline-flex items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line disabled:cursor-not-allowed disabled:opacity-50 transition-colors";
const primaryBtn =
  "control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 transition-colors";
const inputCls =
  "control w-full rounded-lg border border-line bg-raised px-3 text-body text-fg placeholder:text-fg-muted focus:border-accent md:text-caption";
const card = "rounded-xl border border-line bg-raised/50";

/** Selection in the right pane: a file's diff (staged or not) or a commit. */
type Selection = { kind: "file"; path: string; staged: boolean } | { kind: "commit"; sha: string } | null;

export function GitPage() {
  const { project, projectId } = useGlobalProject();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const activeTab = useTab();
  const [repoParam, setRepoParam] = useUrlParam("repo");
  const [viewParam, setViewParam] = useUrlParam("view");
  const view: View = VIEWS.includes(viewParam as View) ? (viewParam as View) : "changes";
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [last, setLast] = useState<GitOpResult | null>(null);
  const [selection, setSelection] = useState<Selection>(null);

  const summaryQ = useQuery({
    queryKey: ["project-summary", projectId],
    queryFn: () => api.projectSummary(projectId),
    enabled: !!projectId,
    staleTime: 30000,
  });
  const repos = useMemo(() => (summaryQ.data?.repos ?? []).filter((r) => r.exists), [summaryQ.data]);
  const repoPath = repos.find((r) => r.path === repoParam)?.path ?? repos.find((r) => !r.is_docs_repo)?.path ?? repos[0]?.path;
  const repoName = repos.find((r) => r.path === repoPath)?.name ?? project?.name ?? "";

  useEffect(() => {
    setSelection(null);
    setLast(null);
  }, [projectId, repoPath]);

  const ovKey = ["git-overview", projectId, repoPath];
  const ovQ = useQuery({
    queryKey: ovKey,
    queryFn: () => api.gitOverview(projectId, repoPath),
    enabled: !!projectId && !!repoPath,
    refetchInterval: activeTab === "git" ? 10000 : false,
  });
  const ov = ovQ.data;

  /** Runs one op; git's own refusal (conflict, rejected push) is shown, not thrown. */
  const run = async (req: Omit<GitOpRequest, "repo_path">, label: string): Promise<GitOpResult | null> => {
    if (!projectId || !repoPath) return null;
    setBusyOp(label);
    try {
      const res = await api.gitOp(projectId, { ...req, repo_path: repoPath });
      if (res.overview) qc.setQueryData(ovKey, res.overview);
      else void ovQ.refetch();
      setLast(res);
      if (res.ok) toast.info(`${label}: done`);
      void qc.invalidateQueries({ queryKey: ["project-summary", projectId] });
      void qc.invalidateQueries({ queryKey: ["git-diff"] });
      return res;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLast({ ok: false, op: req.op, output: msg, overview: null });
      toast.error(`${label}: ${msg}`);
      return null;
    } finally {
      setBusyOp(null);
    }
  };

  const ask = async (
    opts: { title: string; body: ReactNode; confirmLabel: string; danger?: boolean },
    req: Omit<GitOpRequest, "repo_path">,
    label: string,
  ) => {
    const ok = await confirm({ ...opts, target: `${repoName}${ov?.branch ? ` · ${ov.branch}` : ""}` });
    if (ok) return run(req, label);
    return null;
  };

  const dirty = ov?.files.length ?? 0;

  if (!project) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6 md:pt-6">
        <PageHeader title="Git" />
        <EmptyState title="No project selected" body="Pick a project to see its git status." />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 md:px-6 md:pt-6 space-y-4">
      <PageHeader
        title="Git"
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{project.name}</span>
            {repos.length > 1 && (
              <Select
                value={repoPath ?? ""}
                onChange={(e) => setRepoParam(e.target.value)}
                aria-label="Repository"
                className="min-w-40"
              >
                {repos.map((r) => (
                  <option key={r.path} value={r.path}>
                    {r.name}
                  </option>
                ))}
              </Select>
            )}
          </span>
        }
        actions={
          <IconButton label="Refresh" onClick={() => void ovQ.refetch()} disabled={ovQ.isFetching}>
            <RefreshCw className={`h-4 w-4 ${ovQ.isFetching ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
        }
      />

      {ov && (
        <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Sync with remote">
          <button
            type="button"
            className={btn}
            disabled={!!busyOp}
            onClick={() => void run({ op: "fetch" }, "Fetch")}
            title="git fetch --all --prune"
          >
            <CloudDownload className="h-3.5 w-3.5 text-accent" aria-hidden />
            Fetch
          </button>
          <PullButton
            disabled={!!busyOp || !ov?.upstream}
            behind={ov?.behind ?? 0}
            onPull={(mode) =>
              void ask(
                {
                  title: mode === "rebase" ? "Pull with rebase" : mode === "merge" ? "Pull and merge" : "Pull",
                  body:
                    mode === "rebase"
                      ? `Runs git pull --rebase: your local commits are replayed on top of ${ov?.upstream}.`
                      : mode === "merge"
                        ? `Runs git pull --no-rebase: ${ov?.upstream} is merged into ${ov?.branch}.`
                        : `Runs git pull --ff-only: fast-forwards ${ov?.branch} to ${ov?.upstream}, or stops if they diverged.`,
                  confirmLabel: "Pull",
                },
                { op: "pull", mode },
                "Pull",
              )
            }
          />
          <PushButton
            disabled={!!busyOp || !ov?.branch}
            ahead={ov?.ahead ?? 0}
            hasUpstream={!!ov?.upstream}
            onPush={(force) =>
              void ask(
                force
                  ? {
                      title: "Force push",
                      body: `Runs git push --force-with-lease: rewrites ${ov?.upstream ?? "the remote branch"} to match your local ${ov?.branch}. It stops if someone else pushed since your last fetch.`,
                      confirmLabel: "Force push",
                      danger: true,
                    }
                  : {
                      title: "Push",
                      body: ov?.upstream
                        ? `Pushes ${ov.ahead} commit${ov.ahead === 1 ? "" : "s"} to ${ov.upstream}.`
                        : `Publishes ${ov?.branch} to origin and sets it as the upstream.`,
                      confirmLabel: "Push",
                    },
                { op: "push", force },
                force ? "Force push" : "Push",
              )
            }
          />
        </div>
      )}

      {summaryQ.isLoading || (ovQ.isLoading && !!repoPath) ? (
        <ListSkeleton rows={6} />
      ) : !repoPath ? (
        <EmptyState title="No repository found" body="This project has no git checkout on this machine." />
      ) : ovQ.isError ? (
        <ErrorState message={(ovQ.error as Error).message} onRetry={() => void ovQ.refetch()} />
      ) : ov ? (
        <>
          <StatusStrip ov={ov} dirty={dirty} busyOp={busyOp} />

          {ov.busy && (
            <Banner tone="warning" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>
              An agent run or a terminal is working in this checkout. Switching, merging or discarding here changes files under it.
            </Banner>
          )}

          {ov.operation && (
            <Banner
              tone="danger"
              icon={<GitMerge className="h-4 w-4" aria-hidden />}
              actions={
                <>
                  <button
                    type="button"
                    className={btn}
                    disabled={!!busyOp}
                    onClick={() =>
                      void ask(
                        {
                          title: `Abort ${ov.operation}`,
                          body: `Runs git ${ov.operation} --abort and puts the branch back where it was before.`,
                          confirmLabel: "Abort",
                          danger: true,
                        },
                        { op: "abort" },
                        `Abort ${ov.operation}`,
                      )
                    }
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                    Abort
                  </button>
                  <button
                    type="button"
                    className={primaryBtn}
                    disabled={!!busyOp || groupFiles(ov.files).conflicts.length > 0}
                    title={groupFiles(ov.files).conflicts.length > 0 ? "Resolve and stage every conflict first" : undefined}
                    onClick={() => void run({ op: "continue" }, `Continue ${ov.operation}`)}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden />
                    Continue
                  </button>
                </>
              }
            >
              {ov.operation === "merge" ? "Merge" : ov.operation === "rebase" ? "Rebase" : ov.operation} in progress.{" "}
              {groupFiles(ov.files).conflicts.length > 0
                ? `Resolve ${groupFiles(ov.files).conflicts.length} conflicted file${groupFiles(ov.files).conflicts.length === 1 ? "" : "s"}, stage them, then Continue.`
                : "All conflicts are staged: Continue to finish."}
            </Banner>
          )}

          {last && !last.ok && (
            <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-caption font-semibold text-danger">git {last.op.replace(/_/g, " ")} failed</p>
                <IconButton label="Dismiss" onClick={() => setLast(null)}>
                  <X className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-caption text-fg">{last.output}</pre>
            </div>
          )}

          <Tabs
            label="Git views"
            value={view}
            onChange={(v) => setViewParam(v === "changes" ? null : v)}
            tabs={[
              { id: "changes", label: <TabLabel icon={<GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden />} text="Changes" count={dirty} /> },
              { id: "branches", label: <TabLabel icon={<GitBranch className="h-3.5 w-3.5" aria-hidden />} text="Branches" count={ov.branches.filter((b) => !b.is_remote).length} /> },
              { id: "stashes", label: <TabLabel icon={<Archive className="h-3.5 w-3.5" aria-hidden />} text="Stashes" count={ov.stashes.length} /> },
              { id: "history", label: <TabLabel icon={<History className="h-3.5 w-3.5" aria-hidden />} text="History" /> },
            ]}
          >
            <div className="pt-3">
              {view === "changes" && (
                <ChangesView
                  ov={ov}
                  busy={!!busyOp}
                  selection={selection}
                  onSelect={setSelection}
                  run={run}
                  ask={ask}
                  projectId={projectId}
                  repoPath={repoPath}
                />
              )}
              {view === "branches" && <BranchesView ov={ov} busy={!!busyOp} dirty={dirty} run={run} ask={ask} />}
              {view === "stashes" && <StashesView ov={ov} busy={!!busyOp} dirty={dirty} run={run} ask={ask} />}
              {view === "history" && (
                <HistoryView ov={ov} selection={selection} onSelect={setSelection} projectId={projectId} repoPath={repoPath} />
              )}
            </div>
          </Tabs>
        </>
      ) : null}
    </div>
  );
}

type Run = (req: Omit<GitOpRequest, "repo_path">, label: string) => Promise<GitOpResult | null>;
type Ask = (
  opts: { title: string; body: ReactNode; confirmLabel: string; danger?: boolean },
  req: Omit<GitOpRequest, "repo_path">,
  label: string,
) => Promise<GitOpResult | null>;

function TabLabel({ icon, text, count }: { icon: ReactNode; text: string; count?: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon}
      {text}
      {count !== undefined && count > 0 && (
        <span className="rounded-full bg-accent/15 px-1.5 text-caption font-medium text-accent">{count}</span>
      )}
    </span>
  );
}

function Banner({
  tone,
  icon,
  children,
  actions,
}: {
  tone: "warning" | "danger";
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const cls = tone === "danger" ? "border-danger/40 bg-danger/10 text-danger" : "border-warning/40 bg-warning/10 text-warning";
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${cls}`}>
      <div className="flex min-w-0 items-start gap-2 text-caption">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <span className="text-fg">{children}</span>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

function StatusStrip({ ov, dirty, busyOp }: { ov: GitOverview; dirty: number; busyOp: string | null }) {
  const tracking = trackingText(ov.ahead, ov.behind, ov.upstream);
  return (
    <section className={`${card} flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3`} aria-label="Repository status">
      <div className="flex min-w-0 items-center gap-2">
        <GitBranch className="h-4 w-4 shrink-0 text-accent" aria-hidden />
        <span className="truncate font-mono text-body font-semibold text-fg" title={ov.repo_path}>
          {ov.branch ?? `detached at ${ov.head}`}
        </span>
      </div>
      <Stat label="Upstream" value={ov.upstream ?? "none"} mono />
      <Stat
        label="Sync"
        value={tracking}
        tone={ov.behind > 0 ? "warning" : ov.ahead > 0 ? "accent" : "muted"}
      />
      <Stat label="Changes" value={dirty === 0 ? "clean" : `${dirty} file${dirty === 1 ? "" : "s"}`} tone={dirty ? "warning" : "success"} />
      <Stat label="HEAD" value={ov.head || "no commits"} mono />
      {busyOp && (
        <span className="ml-auto inline-flex items-center gap-1.5 text-caption text-fg-muted" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {busyOp}…
        </span>
      )}
    </section>
  );
}

function Stat({ label, value, mono, tone = "muted" }: { label: string; value: string; mono?: boolean; tone?: "muted" | "warning" | "success" | "accent" }) {
  const toneCls = { muted: "text-fg", warning: "text-warning", success: "text-success", accent: "text-accent" }[tone];
  return (
    <div className="flex items-baseline gap-1.5 text-caption">
      <span className="text-fg-muted">{label}</span>
      <span className={`${toneCls} ${mono ? "font-mono" : "font-medium"}`}>{value}</span>
    </div>
  );
}

function PullButton({ disabled, behind, onPull }: { disabled: boolean; behind: number; onPull: (mode: string) => void }) {
  return (
    <div className="inline-flex">
      <button
        type="button"
        className={`${btn} rounded-r-none`}
        disabled={disabled}
        onClick={() => onPull("ff-only")}
        title="git pull --ff-only"
      >
        <ArrowDownToLine className="h-3.5 w-3.5 text-accent" aria-hidden />
        Pull{behind > 0 ? ` ${behind}` : ""}
      </button>
      <Menu
        label="More pull options"
        className="rounded-l-none rounded-r-lg border border-l-0 border-line bg-raised"
        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden />}
        items={[
          { label: "Pull (fast-forward only)", onSelect: () => onPull("ff-only"), disabled },
          { label: "Pull with rebase", onSelect: () => onPull("rebase"), disabled },
          { label: "Pull and merge", onSelect: () => onPull("merge"), disabled },
        ]}
      />
    </div>
  );
}

function PushButton({
  disabled,
  ahead,
  hasUpstream,
  onPush,
}: {
  disabled: boolean;
  ahead: number;
  hasUpstream: boolean;
  onPush: (force: boolean) => void;
}) {
  return (
    <div className="inline-flex">
      <button type="button" className={`${btn} rounded-r-none`} disabled={disabled} onClick={() => onPush(false)}>
        <ArrowUpFromLine className="h-3.5 w-3.5 text-accent" aria-hidden />
        {hasUpstream ? `Push${ahead > 0 ? ` ${ahead}` : ""}` : "Publish"}
      </button>
      <Menu
        label="More push options"
        className="rounded-l-none rounded-r-lg border border-l-0 border-line bg-raised"
        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden />}
        items={[
          { label: hasUpstream ? "Push" : "Publish branch", onSelect: () => onPush(false), disabled },
          { label: "Force push (with lease)", onSelect: () => onPush(true), danger: true, disabled: disabled || !hasUpstream },
        ]}
      />
    </div>
  );
}

// ---------- Changes ----------

function ChangesView({
  ov,
  busy,
  selection,
  onSelect,
  run,
  ask,
  projectId,
  repoPath,
}: {
  ov: GitOverview;
  busy: boolean;
  selection: Selection;
  onSelect: (s: Selection) => void;
  run: Run;
  ask: Ask;
  projectId: string;
  repoPath: string;
}) {
  const groups = useMemo(() => groupFiles(ov.files), [ov.files]);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const selected = selection?.kind === "file" ? selection : null;

  // Drop a selection whose file left that list.
  useEffect(() => {
    if (!selected) return;
    const list = selected.staged ? groups.staged : [...groups.unstaged, ...groups.conflicts];
    if (!list.some((f) => f.path === selected.path)) onSelect(null);
  }, [groups, selected, onSelect]);

  const commit = async (andPush: boolean) => {
    const res = await run({ op: "commit", message: message.trim(), amend }, amend ? "Amend commit" : "Commit");
    if (res?.ok) {
      setMessage("");
      setAmend(false);
      if (andPush) await run({ op: "push" }, "Push");
    }
  };

  const discard = (paths: string[]) =>
    void ask(
      {
        title: paths.length === 1 ? "Discard changes" : `Discard ${paths.length} files`,
        body:
          paths.length === 1
            ? `Throws away every change to ${paths[0]}, staged or not. New files are deleted. This can't be undone.`
            : "Throws away every change to these files, staged or not. New files are deleted. This can't be undone.",
        confirmLabel: "Discard",
        danger: true,
      },
      { op: "discard", paths },
      "Discard",
    );

  if (ov.files.length === 0) {
    return (
      <div className={card}>
        <EmptyState title="Working tree clean" body={`Nothing to commit on ${ov.branch ?? "this HEAD"}.`} />
      </div>
    );
  }

  const canCommit = (groups.staged.length > 0 || amend) && message.trim().length > 0 && groups.conflicts.length === 0;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,400px)_1fr]">
      <div className="space-y-3">
        {groups.conflicts.length > 0 && (
          <FileList
            title="Conflicts"
            tone="danger"
            list="conflicts"
            files={groups.conflicts}
            selected={selected && !selected.staged ? selected.path : null}
            onOpen={(f) => onSelect({ kind: "file", path: f.path, staged: false })}
            busy={busy}
            rowActions={(f) => [
              { label: "Mark resolved (stage)", icon: <Check className="h-3.5 w-3.5" aria-hidden />, onClick: () => void run({ op: "stage", paths: [f.path] }, "Stage") },
            ]}
          />
        )}
        <FileList
          title="Staged"
          list="staged"
          files={groups.staged}
          selected={selected?.staged ? selected.path : null}
          onOpen={(f) => onSelect({ kind: "file", path: f.path, staged: true })}
          busy={busy}
          headerAction={
            groups.staged.length > 0 ? { label: "Unstage all", onClick: () => void run({ op: "unstage_all" }, "Unstage all") } : undefined
          }
          empty="Nothing staged yet."
          rowActions={(f) => [
            { label: "Unstage", icon: <Minus className="h-3.5 w-3.5" aria-hidden />, onClick: () => void run({ op: "unstage", paths: [f.path] }, "Unstage") },
          ]}
        />
        <FileList
          title="Changes"
          list="unstaged"
          files={groups.unstaged}
          selected={selected && !selected.staged ? selected.path : null}
          onOpen={(f) => onSelect({ kind: "file", path: f.path, staged: false })}
          busy={busy}
          headerAction={
            groups.unstaged.length > 0 ? { label: "Stage all", onClick: () => void run({ op: "stage_all" }, "Stage all") } : undefined
          }
          headerMenu={
            groups.unstaged.length > 0
              ? [{ label: "Discard all changes", danger: true, onSelect: () => discard(groups.unstaged.map((f) => f.path)) }]
              : undefined
          }
          empty="No unstaged changes."
          rowActions={(f) => [
            { label: "Discard", icon: <Undo2 className="h-3.5 w-3.5" aria-hidden />, danger: true, onClick: () => discard([f.path]) },
            { label: "Stage", icon: <Plus className="h-3.5 w-3.5" aria-hidden />, onClick: () => void run({ op: "stage", paths: [f.path] }, "Stage") },
          ]}
        />

        <section className={`${card} space-y-2 p-3`} aria-label="Commit">
          <Field label={`Commit to ${ov.branch ?? "detached HEAD"}`}>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canCommit && !busy) {
                  e.preventDefault();
                  void commit(false);
                }
              }}
              rows={3}
              placeholder="Commit message (⌘/Ctrl + Enter to commit)"
              className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-mono text-body text-fg placeholder:text-fg-muted focus:border-accent md:text-caption"
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-caption text-fg-muted">
              <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} className="accent-accent" />
              Amend last commit
            </label>
            <div className="flex items-center gap-2">
              <button type="button" className={btn} disabled={!canCommit || busy || !ov.branch} onClick={() => void commit(true)}>
                Commit &amp; push
              </button>
              <button type="button" className={primaryBtn} disabled={!canCommit || busy} onClick={() => void commit(false)}>
                <Check className="h-3.5 w-3.5" aria-hidden />
                Commit
              </button>
            </div>
          </div>
          {groups.staged.length === 0 && !amend && (
            <p className="text-caption text-fg-muted">Stage files to commit them.</p>
          )}
        </section>
      </div>

      <DiffPane
        projectId={projectId}
        repoPath={repoPath}
        selection={selected}
        placeholder="Select a file to see its diff."
      />
    </div>
  );
}

interface RowAction {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  danger?: boolean;
}

function FileList({
  title,
  list,
  files,
  selected,
  onOpen,
  busy,
  rowActions,
  headerAction,
  headerMenu,
  empty,
  tone,
}: {
  title: string;
  list: "staged" | "unstaged" | "conflicts";
  files: GitFileChange[];
  selected: string | null;
  onOpen: (f: GitFileChange) => void;
  busy: boolean;
  rowActions: (f: GitFileChange) => RowAction[];
  headerAction?: { label: string; onClick: () => void };
  headerMenu?: MenuItem[];
  empty?: string;
  tone?: "danger";
}) {
  return (
    <section className={card} aria-label={title}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <h3 className={`text-body font-semibold ${tone === "danger" ? "text-danger" : "text-fg"}`}>
          {title} <span className="font-normal text-fg-muted">{files.length}</span>
        </h3>
        <div className="flex items-center gap-1">
          {headerAction && (
            <button
              type="button"
              disabled={busy}
              onClick={headerAction.onClick}
              className="hit-target rounded-md px-2 text-caption text-accent hover:bg-line disabled:opacity-50"
            >
              {headerAction.label}
            </button>
          )}
          {headerMenu && (
            <Menu
              label={`More ${title.toLowerCase()} actions`}
                    trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />}
              items={headerMenu.map((m) => ({ ...m, disabled: m.disabled || busy }))}
            />
          )}
        </div>
      </div>
      {files.length === 0 ? (
        <p className="px-3 py-2 text-caption text-fg-muted">{empty}</p>
      ) : (
        <ul className="max-h-80 overflow-y-auto py-1">
          {files.map((f) => {
            const st = fileStatus(f, list);
            const slash = f.path.lastIndexOf("/");
            const name = f.path.slice(slash + 1);
            const dir = slash >= 0 ? f.path.slice(0, slash) : "";
            const isSel = selected === f.path;
            return (
              <li key={`${list}:${f.path}`} className={`group flex items-center gap-1 pr-1 ${isSel ? "bg-accent/10" : "hover:bg-line/50"}`}>
                <button
                  type="button"
                  onClick={() => onOpen(f)}
                  aria-current={isSel || undefined}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
                  title={f.orig_path ? `${f.orig_path} → ${f.path}` : f.path}
                >
                  <span className={`w-4 shrink-0 text-center font-mono text-caption font-semibold ${letterTone(st.letter, list)}`} aria-label={st.label}>
                    {st.letter}
                  </span>
                  <span className="min-w-0 truncate text-caption">
                    <span className="text-fg">{name}</span>
                    {dir && <span className="ml-1.5 text-fg-muted">{dir}</span>}
                  </span>
                </button>
                <div className="flex shrink-0 items-center opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
                  {rowActions(f).map((a) => (
                    <IconButton key={a.label} label={a.label} tone={a.danger ? "danger" : "default"} disabled={busy} onClick={a.onClick}>
                      {a.icon}
                    </IconButton>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function letterTone(letter: string, list: string): string {
  if (list === "conflicts") return "text-danger";
  if (letter === "A" || letter === "U") return "text-success";
  if (letter === "D") return "text-danger";
  return "text-warning";
}

// ---------- Diff ----------

const LINE_CLS: Record<DiffLineKind, string> = {
  add: "bg-success/10 text-success",
  del: "bg-danger/10 text-danger",
  hunk: "bg-accent/10 text-accent",
  meta: "text-fg-muted",
  context: "text-fg",
};

function DiffPane({
  projectId,
  repoPath,
  selection,
  placeholder,
}: {
  projectId: string;
  repoPath: string;
  selection: Selection;
  placeholder: string;
}) {
  const q = useQuery({
    queryKey: ["git-diff", projectId, repoPath, selection],
    queryFn: () =>
      api.gitDiff(projectId, {
        repo_path: repoPath,
        ...(selection?.kind === "commit" ? { commit: selection.sha } : selection?.kind === "file" ? { path: selection.path, staged: selection.staged } : {}),
      }),
    enabled: !!selection,
  });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On phones the diff sits under the list: bring it into view when a file is picked.
    if (selection && window.matchMedia("(max-width: 1023px)").matches) ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [selection]);

  const title = selection?.kind === "file" ? selection.path : selection?.kind === "commit" ? selection.sha.slice(0, 10) : null;
  return (
    <section ref={ref} className={`${card} flex min-h-64 min-w-0 flex-col lg:sticky lg:top-0 lg:max-h-[calc(100vh-12rem)]`} aria-label="Diff">
      {title && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
          <span className="min-w-0 truncate font-mono text-caption text-fg">{title}</span>
          {selection?.kind === "file" && (
            <span className="shrink-0 rounded bg-line px-1.5 text-caption text-fg-muted">{selection.staged ? "staged" : "working tree"}</span>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {!selection ? (
          <EmptyState title={placeholder} />
        ) : q.isLoading ? (
          <div className="p-3">
            <ListSkeleton rows={8} />
          </div>
        ) : q.isError ? (
          <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        ) : !q.data?.diff.trim() ? (
          <EmptyState title="No textual diff" body="The file is binary, or its only change is its mode." />
        ) : (
          <pre className="min-w-max py-1 font-mono text-caption leading-5">
            {q.data.diff.split("\n").map((line, i) => (
              <div key={i} className={`px-3 ${LINE_CLS[diffLineKind(line)]}`}>
                {line || " "}
              </div>
            ))}
            {q.data.truncated && <div className="px-3 py-1 text-warning">… diff truncated</div>}
          </pre>
        )}
      </div>
    </section>
  );
}

// ---------- Branches ----------

function BranchesView({ ov, busy, dirty, run, ask }: { ov: GitOverview; busy: boolean; dirty: number; run: Run; ask: Ask }) {
  const [kind, setKind] = useState<"local" | "remote">("local");
  const [query, setQuery] = useState("");
  const [newFrom, setNewFrom] = useState<string | null>(null);
  const list = useMemo(() => filterBranches(ov.branches, kind, query), [ov.branches, kind, query]);
  const tidy = useMemo(() => cleanupCandidates(ov), [ov]);
  const current = ov.branch ?? `HEAD (${ov.head})`;
  const confirm = useConfirm();

  const switchTo = (b: GitBranchInfo) => {
    const local = localNameOf(b);
    const exists = ov.branches.some((x) => !x.is_remote && x.name === local);
    void ask(
      {
        title: `Switch to ${local}`,
        body: (
          <>
            {b.is_remote && !exists ? `Creates a local ${local} tracking ${b.name} and switches to it.` : `Runs git switch ${local}.`}
            {dirty > 0 && ` Your ${dirty} uncommitted change${dirty === 1 ? "" : "s"} come along; git stops if one would be overwritten — stash first in that case.`}
          </>
        ),
        confirmLabel: "Switch",
      },
      { op: "checkout", branch: b.name },
      `Switch to ${local}`,
    );
  };

  const merge = (b: GitBranchInfo, mode: string) =>
    void ask(
      {
        title: `Merge ${b.name} into ${current}`,
        body:
          mode === "squash"
            ? `Squashes ${b.name}'s changes into your working tree as staged changes; you commit them yourself.`
            : mode === "no-ff"
              ? `Runs git merge --no-ff ${b.name}: always records a merge commit. On a conflict the panel shows the files to resolve.`
              : `Runs git merge ${b.name}. On a conflict the panel shows the files to resolve.`,
        confirmLabel: "Merge",
      },
      { op: "merge", branch: b.name, mode },
      `Merge ${b.name}`,
    );

  const rebaseOnto = (b: GitBranchInfo) =>
    void ask(
      {
        title: `Rebase ${current} onto ${b.name}`,
        body: `Replays ${current}'s commits on top of ${b.name}. This rewrites ${current}'s history; a branch already pushed then needs a force push.`,
        confirmLabel: "Rebase",
        danger: true,
      },
      { op: "rebase", branch: b.name },
      `Rebase onto ${b.name}`,
    );

  const del = (b: GitBranchInfo) => {
    if (b.is_remote) {
      void ask(
        {
          title: `Delete ${b.name} on the remote`,
          body: `Runs git push ${b.name.replace("/", " --delete ")}. Everyone loses this branch on the remote.`,
          confirmLabel: "Delete remote branch",
          danger: true,
        },
        { op: "delete_remote_branch", branch: b.name },
        `Delete ${b.name}`,
      );
      return;
    }
    void ask(
      {
        title: `Delete ${b.name}`,
        body: b.merged
          ? `${b.name} is merged into ${current}; nothing is lost.`
          : `${b.name} is not merged into ${current}: its unmerged commits are lost (git branch -D).`,
        confirmLabel: "Delete branch",
        danger: !b.merged,
      },
      { op: "delete_branch", branch: b.name, force: !b.merged },
      `Delete ${b.name}`,
    );
  };

  const tidyAll = async () => {
    const ok = await confirm({
      title: `Delete ${tidy.length} stale branch${tidy.length === 1 ? "" : "es"}`,
      body: "Deletes local branches already merged into the current branch, or whose remote branch is gone. Remote branches stay.",
      details: tidy.map((b) => ({ label: b.name, value: b.merged ? "merged" : "remote gone" })),
      confirmLabel: "Delete",
      danger: tidy.some((b) => !b.merged),
    });
    if (!ok) return;
    for (const b of tidy) {
      const res = await run({ op: "delete_branch", branch: b.name, force: !b.merged }, `Delete ${b.name}`);
      if (!res?.ok) break;
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label="Branch kind"
          value={kind}
          onChange={(v) => setKind(v as "local" | "remote")}
          options={[
            { value: "local", label: `Local ${ov.branches.filter((b) => !b.is_remote).length}` },
            { value: "remote", label: `Remote ${ov.branches.filter((b) => b.is_remote).length}` },
          ]}
        />
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter branches"
            aria-label="Filter branches"
            className={`${inputCls} pl-8`}
          />
        </div>
        {tidy.length > 0 && kind === "local" && (
          <button type="button" className={btn} disabled={busy} onClick={() => void tidyAll()} title="Delete merged branches and branches whose remote is gone">
            <Trash2 className="h-3.5 w-3.5 text-warning" aria-hidden />
            Clean up {tidy.length}
          </button>
        )}
        <button type="button" className={primaryBtn} disabled={busy} onClick={() => setNewFrom(ov.branch ?? "HEAD")}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          New branch
        </button>
      </div>

      <section className={card} aria-label={`${kind} branches`}>
        {list.length === 0 ? (
          query ? <NoResults query={query} onClear={() => setQuery("")} /> : <EmptyState title={`No ${kind} branches`} body={kind === "remote" ? "Fetch to load remote branches." : undefined} />
        ) : (
          <ul className="divide-y divide-line">
            {list.map((b) => (
              <BranchRow
                key={b.name}
                b={b}
                current={current}
                busy={busy}
                onSwitch={() => switchTo(b)}
                menu={[
                  { label: `Merge into ${current}`, onSelect: () => merge(b, "ff"), disabled: b.is_current || !ov.branch },
                  { label: `Merge into ${current} (no fast-forward)`, onSelect: () => merge(b, "no-ff"), disabled: b.is_current || !ov.branch },
                  { label: `Squash into ${current}`, onSelect: () => merge(b, "squash"), disabled: b.is_current || !ov.branch },
                  { label: `Rebase ${current} onto this`, onSelect: () => rebaseOnto(b), disabled: b.is_current || !ov.branch },
                  { label: "New branch from here", onSelect: () => setNewFrom(b.name) },
                  { label: b.is_remote ? "Delete on remote" : "Delete branch", onSelect: () => del(b), danger: true, disabled: b.is_current || !!b.worktree_path },
                ].map((m) => ({ ...m, disabled: m.disabled || busy }))}
              />
            ))}
          </ul>
        )}
      </section>

      <NewBranchDialog
        from={newFrom}
        branches={ov.branches}
        onClose={() => setNewFrom(null)}
        onCreate={async (name, from, checkout) => {
          const res = await run({ op: "create_branch", branch: name, from, checkout }, `Create ${name}`);
          if (res?.ok) setNewFrom(null);
        }}
      />
    </div>
  );
}

function BranchRow({
  b,
  current,
  busy,
  onSwitch,
  menu,
}: {
  b: GitBranchInfo;
  current: string;
  busy: boolean;
  onSwitch: () => void;
  menu: MenuItem[];
}) {
  return (
    <li className={`flex items-center gap-3 px-3 py-2 ${b.is_current ? "bg-accent/5" : ""}`}>
      <GitBranch className={`h-4 w-4 shrink-0 ${b.is_current ? "text-accent" : "text-fg-muted"}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-mono text-caption font-semibold text-fg">{b.name}</span>
          {b.is_current && <Chip tone="accent">current</Chip>}
          {b.upstream && (b.ahead > 0 || b.behind > 0) && <Chip tone={b.behind ? "warning" : "accent"}>{trackingText(b.ahead, b.behind, b.upstream)}</Chip>}
          {!b.is_remote && !b.upstream && <Chip>local only</Chip>}
          {b.gone && <Chip tone="warning">remote gone</Chip>}
          {b.merged && !b.is_current && <Chip tone="success">merged into {current}</Chip>}
          {b.worktree_path && <Chip>in worktree</Chip>}
        </div>
        <p className="mt-0.5 truncate text-caption text-fg-muted" title={`${b.sha} · ${b.author}${b.worktree_path ? ` · ${b.worktree_path}` : ""}`}>
          <span className="font-mono">{b.sha}</span> {b.subject} · {b.author} · <Time value={b.date} />
        </p>
      </div>
      {!b.is_current && (
        <button
          type="button"
          className={btn}
          disabled={busy || !!b.worktree_path}
          title={b.worktree_path ? `Checked out in ${b.worktree_path}` : undefined}
          onClick={onSwitch}
        >
          Switch
        </button>
      )}
      <Menu
        label={`Actions for ${b.name}`}
        trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />}
        items={menu}
      />
    </li>
  );
}

function Chip({ children, tone }: { children: ReactNode; tone?: "accent" | "warning" | "success" }) {
  const cls =
    tone === "accent"
      ? "bg-accent/15 text-accent"
      : tone === "warning"
        ? "bg-warning/15 text-warning"
        : tone === "success"
          ? "bg-success/15 text-success"
          : "bg-line text-fg-muted";
  return <span className={`rounded px-1.5 text-caption ${cls}`}>{children}</span>;
}

function NewBranchDialog({
  from,
  branches,
  onClose,
  onCreate,
}: {
  from: string | null;
  branches: GitBranchInfo[];
  onClose: () => void;
  onCreate: (name: string, from: string, checkout: boolean) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [base, setBase] = useState("");
  const [checkout, setCheckout] = useState(true);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (from !== null) {
      setName("");
      setBase(from);
      setCheckout(true);
    }
  }, [from]);
  const invalid = /\s|\.\.|^-|[~^:?*[\\]|\/$|\.lock$/.test(name);
  const submit = async () => {
    if (!name.trim() || invalid) return;
    setSaving(true);
    try {
      await onCreate(name.trim(), base, checkout);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={from !== null}
      onClose={onClose}
      label="New branch"
      initialFocusRef={nameRef}
      footer={
        <>
          <button type="button" onClick={onClose} className="control rounded-lg px-3 text-caption text-fg hover:bg-line">
            Cancel
          </button>
          <button type="button" className={primaryBtn} disabled={!name.trim() || invalid || saving} onClick={() => void submit()}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            Create branch
          </button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name" required error={name && invalid ? "Branch names can't contain spaces, '..', or ~ ^ : ? * [ \\" : null}>
          <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="feat/my-change" className={`${inputCls} font-mono`} />
        </Field>
        <Field label="Start from">
          <Select value={base} onChange={(e) => setBase(e.target.value)} aria-label="Start from">
            {[base, ...branches.map((b) => b.name).filter((n) => n !== base)].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <label className="inline-flex items-center gap-1.5 text-caption text-fg">
          <input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} className="accent-accent" />
          Switch to it
        </label>
      </form>
    </Dialog>
  );
}

// ---------- Stashes ----------

function StashesView({ ov, busy, dirty, run, ask }: { ov: GitOverview; busy: boolean; dirty: number; run: Run; ask: Ask }) {
  const [message, setMessage] = useState("");
  return (
    <div className="space-y-3">
      <form
        className={`${card} flex flex-wrap items-center gap-2 p-3`}
        onSubmit={async (e) => {
          e.preventDefault();
          const res = await run({ op: "stash", message, include_untracked: true }, "Stash");
          if (res?.ok) setMessage("");
        }}
      >
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={dirty ? "Stash message (optional)" : "No changes to stash"}
          aria-label="Stash message"
          disabled={!dirty}
          className={`${inputCls} min-w-48 flex-1`}
        />
        <button type="submit" className={primaryBtn} disabled={busy || !dirty}>
          <Archive className="h-3.5 w-3.5" aria-hidden />
          Stash {dirty > 0 ? `${dirty} file${dirty === 1 ? "" : "s"}` : "changes"}
        </button>
      </form>
      <section className={card} aria-label="Stashes">
        {ov.stashes.length === 0 ? (
          <EmptyState title="No stashes" body="Stash your changes to park them, switch branches, and bring them back later." />
        ) : (
          <ul className="divide-y divide-line">
            {ov.stashes.map((s) => (
              <li key={s.name} className="flex items-center gap-3 px-3 py-2">
                <Archive className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-caption text-fg">{s.message}</p>
                  <p className="text-caption text-fg-muted">
                    <span className="font-mono">{s.name}</span> · <Time value={s.date} />
                  </p>
                </div>
                <button type="button" className={btn} disabled={busy} onClick={() => void run({ op: "stash_pop", index: s.index }, "Pop stash")}>
                  Pop
                </button>
                <Menu
                  label={`Actions for ${s.name}`}
                            trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />}
                  items={[
                    { label: "Apply (keep stash)", onSelect: () => void run({ op: "stash_apply", index: s.index }, "Apply stash"), disabled: busy },
                    {
                      label: "Drop",
                      danger: true,
                      disabled: busy,
                      onSelect: () =>
                        void ask(
                          { title: `Drop ${s.name}`, body: `Deletes the stash “${s.message}”. This can't be undone.`, confirmLabel: "Drop", danger: true },
                          { op: "stash_drop", index: s.index },
                          "Drop stash",
                        ),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------- History ----------

function HistoryView({
  ov,
  selection,
  onSelect,
  projectId,
  repoPath,
}: {
  ov: GitOverview;
  selection: Selection;
  onSelect: (s: Selection) => void;
  projectId: string;
  repoPath: string;
}) {
  const sel = selection?.kind === "commit" ? selection : null;
  if (ov.commits.length === 0) {
    return (
      <div className={card}>
        <EmptyState title="No commits yet" />
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,440px)_1fr]">
      <section className={card} aria-label="Recent commits">
        <ul className="max-h-[calc(100vh-14rem)] divide-y divide-line overflow-y-auto">
          {ov.commits.map((c) => {
            const active = sel?.sha === c.sha;
            return (
              <li key={c.sha}>
                <button
                  type="button"
                  onClick={() => onSelect({ kind: "commit", sha: c.sha })}
                  aria-current={active || undefined}
                  className={`w-full px-3 py-2 text-left ${active ? "bg-accent/10" : "hover:bg-line/50"}`}
                >
                  <p className="truncate text-caption text-fg">{c.subject}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-caption text-fg-muted">
                    <span className="font-mono">{c.short}</span>
                    <span>{c.author}</span>
                    <Time value={c.date} />
                    {c.refs &&
                      c.refs
                        .split(", ")
                        .filter((r) => r && !r.endsWith("/HEAD"))
                        .map((r) => (
                          <Chip key={r} tone={r.startsWith("HEAD") ? "accent" : r.startsWith("tag:") ? "success" : undefined}>
                            {r.replace("HEAD -> ", "")}
                          </Chip>
                        ))}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <DiffPane projectId={projectId} repoPath={repoPath} selection={sel} placeholder="Select a commit to see what it changed." />
    </div>
  );
}

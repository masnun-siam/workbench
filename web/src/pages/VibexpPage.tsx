// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  Brain,
  FileText,
  Link2,
  MessageSquareText,
  RefreshCw,
  Rss,
  Search,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { Engine, PermissionMode, ProjectRecord, VibexpKind } from "../types";
import { MarkdownContent } from "../components/MarkdownContent";
import { Dialog } from "../components/ui/Dialog";
import { useListNav } from "../lib/shortcuts/useListNav";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { ProjectLabel, ProjectScopeToggle } from "../components/ui/ProjectScope";
import { Tabs } from "../components/ui/Tabs";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useConfirm } from "../lib/confirm";
import { formatTime } from "../lib/format";
import { previewText } from "./vibexpPreview";

interface VibexpPageProps {
  projects: ProjectRecord[];
  onSelectProjectId: (id: string) => void;
  selectedProjectId: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  isActive?: boolean;
  onLaunchRun: (params: {
    project_id?: string | null;
    skill_id?: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title: string;
  }) => Promise<void>;
}

type Item = Record<string, unknown>;

const KINDS: { key: VibexpKind; label: string; icon: typeof Brain; hint: string }[] = [
  { key: "memory", label: "Memories", icon: Brain, hint: "Short team facts: conventions, gotchas, decisions" },
  { key: "artifact", label: "Artifacts", icon: FileText, hint: "Runbooks, reports, design docs, digests" },
  { key: "blueprint", label: "Blueprints", icon: BookOpen, hint: "Imported AI config (CLAUDE.md, AGENTS.md) and rules" },
  { key: "prompt", label: "Prompts", icon: MessageSquareText, hint: "Reusable team prompts" },
  { key: "feed", label: "Feed", icon: Rss, hint: "Status posts and work threads" },
];

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

function itemKey(kind: VibexpKind, it: Item): string {
  return kind === "memory" || kind === "feed" ? str(it.id) : str(it.slug) || str(it.id);
}

function itemTitle(it: Item): string {
  return str(it.title) || str(it.name) || str(it.slug) || str(it.id);
}

function itemBody(it: Item): string {
  return str(it.text) || str(it.content) || str(it.body) || str(it.excerpt) || str(it.description);
}

const btn = "control inline-flex items-center justify-center gap-1 rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line disabled:opacity-50";
const btnPrimary = "control inline-flex items-center justify-center gap-1 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50";
const badge = "rounded border border-line bg-raised px-1.5 py-0.5 text-caption text-fg-muted";

function Detail({ kind, id, team, project, onClose }: { kind: VibexpKind; id: string; team: string; project: string | null; onClose: () => void }) {
  const isFeed = kind === "feed";
  const q = useQuery({
    queryKey: ["vibexp-get", kind, id, team, project],
    queryFn: () =>
      isFeed ? api.vibexpFeedItems(id, team).then((l) => ({ items: l.items }) as Item) : api.vibexpGet(kind, id, team, project),
  });
  const data = q.data as Item | undefined;
  const body = data && ((data.memory ?? data.artifact ?? data.blueprint ?? data.prompt ?? data.data ?? data) as Item);
  const relations = (body?.relations ?? data?.relations) as Item[] | undefined;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1 self-center">
          <div className="text-caption capitalize text-fg-muted">{kind}</div>
          <h2 className="truncate text-body font-semibold text-fg">{body ? itemTitle(body) : id}</h2>
        </div>
        <IconButton label="Close" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden />
        </IconButton>
      </div>
      <div className="min-w-0 flex-1 space-y-3 overflow-y-auto break-words p-4">
        {q.isLoading && <div className="text-caption text-fg-muted">Loading…</div>}
        {q.isError && <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />}
        {isFeed && data && (
          <div className="space-y-2">
            {((data.items as Item[]) ?? []).map((it, i) => (
              <div key={i} className="rounded-lg border border-line bg-surface p-2.5">
                <div className="flex justify-between gap-2 text-caption text-fg-muted">
                  <span className="font-semibold text-fg">{itemTitle(it)}</span>
                  <span>{formatTime(str(it.created_at))}</span>
                </div>
                <div className="mt-1 text-caption">
                  <MarkdownContent content={itemBody(it)} compact />
                </div>
              </div>
            ))}
            {((data.items as Item[]) ?? []).length === 0 && <div className="text-caption text-fg-muted">No items.</div>}
          </div>
        )}
        {!isFeed && body && (
          <>
            <div className="flex flex-wrap gap-1.5 font-mono text-caption text-fg-muted">
              {str(body.status) && <span className={badge}>{str(body.status)}</span>}
              {Array.isArray(body.labels) &&
                (body.labels as string[]).map((l) => (
                  <span key={l} className={badge}>
                    {l}
                  </span>
                ))}
              {str(body.updated_at) && <span>updated {formatTime(str(body.updated_at))}</span>}
            </div>
            <div className="text-caption">
              <MarkdownContent content={itemBody(body)} />
            </div>
            {relations && relations.length > 0 && (
              <div>
                <div className="mb-1 flex items-center gap-1 text-caption font-semibold text-fg-muted">
                  <Link2 className="h-3 w-3" aria-hidden /> Relations
                </div>
                <div className="space-y-0.5 font-mono text-caption text-fg-muted">
                  {relations.map((r, i) => (
                    <div key={i}>
                      {str(r.relation_type ?? r.type)} → {str(r.to_type)} {str(r.to_title ?? r.to_id)}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function VibexpPage({ projects, selectedProjectId, defaultEngine, defaultPermissionMode, isActive = true }: VibexpPageProps) {
  // Follows the global project; the Workbench project is changed from the shell, not here.
  const wbProjectId = selectedProjectId;
  const [team, setTeam] = useState<string>("");
  const [vxProject, setVxProject] = useState<string>("");
  const [kind, setKind] = useState<VibexpKind>("memory");
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [open, setOpen] = useState<{ kind: VibexpKind; id: string } | null>(null);
  const [launchErr, setLaunchErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [dupeOpen, setDupeOpen] = useState(false);
  const [dupeText, setDupeText] = useState("");
  const [dupeBusy, setDupeBusy] = useState(false);
  const [dupeErr, setDupeErr] = useState("");
  const [dupes, setDupes] = useState<{ candidates: Item[]; jev: boolean } | null>(null);
  const confirm = useConfirm();
  const agentLaunch = useAgentLaunch();
  const queryClient = useQueryClient();
  const searchRef = useRef<HTMLInputElement>(null);

  const status = useQuery({ queryKey: ["vibexp-status"], queryFn: api.getVibexpStatus });
  const teams = useQuery({ queryKey: ["vibexp-teams"], queryFn: api.vibexpTeams, enabled: status.data?.authenticated === true });
  const vxProjects = useQuery({
    queryKey: ["vibexp-projects", team],
    queryFn: () => api.vibexpProjects(team),
    enabled: Boolean(team),
  });
  const scope = useQuery({
    queryKey: ["vibexp-scope", wbProjectId],
    queryFn: () => api.vibexpScope(wbProjectId),
    enabled: Boolean(wbProjectId) && status.data?.authenticated === true,
  });

  // Team defaults: the scope of the Workbench project, else the first team.
  useEffect(() => {
    if (scope.data?.team_id) {
      setTeam(scope.data.team_id);
      setVxProject(scope.data.project_id || "");
    } else if (!team && teams.data?.items?.length) {
      setTeam(str(teams.data.items[0].id));
    }
  }, [scope.data, teams.data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setPage(1), [kind, team, vxProject]);

  const list = useQuery({
    queryKey: ["vibexp-list", kind, team, vxProject, page],
    queryFn: () => api.vibexpList(kind, team, kind === "feed" ? null : vxProject || null, page),
    enabled: Boolean(team) && !activeQuery,
  });
  const search = useQuery({
    queryKey: ["vibexp-search", team, vxProject, activeQuery],
    queryFn: () => api.vibexpSearch(team, activeQuery, vxProject || null),
    enabled: Boolean(team) && Boolean(activeQuery),
  });

  const wbProject = projects.find((p) => p.id === wbProjectId);
  const teamName = str((teams.data?.items ?? []).find((t) => str(t.id) === team)?.name);
  const vxProjectName = str((vxProjects.data?.items ?? []).find((p) => str(p.id) === vxProject)?.name);
  const createVxProject = async () => {
    if (!wbProjectId || !team) return;
    setCreating(true);
    setLaunchErr("");
    try {
      await api.vibexpCreateProject(wbProjectId, team);
      await Promise.all([scope.refetch(), vxProjects.refetch()]);
    } catch (e) {
      setLaunchErr(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const runTitle = (skill: string) => `/${skill}${wbProject ? ` · ${wbProject.name}` : ""}`;
  const startRun = async (skill: string, override?: { engine: string; model?: string }) => {
    const run = await api.createRun({
      project_id: wbProjectId || null,
      skill_id: skill,
      prompt: "",
      engine: override ? override.engine : defaultEngine,
      ...(override?.model ? { model: override.model } : {}),
      permission_mode: defaultPermissionMode,
      title: runTitle(skill),
    });
    queryClient.invalidateQueries({ queryKey: ["runs"] });
    return run;
  };
  const target = `${teamName || "the team"}${vxProjectName ? ` / ${vxProjectName}` : ""}`;
  // Wrap and Consolidate write to the team's knowledge base: always confirmed, in every mode.
  const writeLaunch = async (skill: "vibexp:wrap" | "vibexp:consolidate") => {
    setLaunchErr("");
    const wrap = skill === "vibexp:wrap";
    await confirm({
      title: `Run /${skill}${wbProject ? ` for ${wbProject.name}` : ""}`,
      target,
      body: wrap
        ? `Writes this session's learnings, guidelines and reports to VibeXP in ${target}.`
        : `Rewrites and archives existing memories and artifacts in VibeXP for ${target}.`,
      confirmLabel: wrap ? "Run wrap" : "Run Consolidate",
      focusCancel: true,
      onConfirm: () => startRun(skill),
    });
  };
  const readLaunch = async (skill: "vibexp:prime" | "vibexp:onboard") => {
    setLaunchErr("");
    await agentLaunch({
      title: runTitle(skill),
      mode: defaultPermissionMode,
      skillOrPrompt: `/${skill}`,
      repo: wbProject?.name,
      engine: defaultEngine,
      start: (override) => startRun(skill, override),
    });
  };

  const checkDupes = async () => {
    if (!team || !dupeText.trim()) return;
    setDupeBusy(true);
    setDupeErr("");
    setDupes(null);
    try {
      setDupes(await api.vibexpDupeCheck({ team, project: vxProject || null, text: dupeText.trim() }));
    } catch (e) {
      setDupeErr(e instanceof Error ? e.message : "Duplicate check failed");
    } finally {
      setDupeBusy(false);
    }
  };

  const notMapped = scope.data && !scope.data.team_id;
  const rows: Item[] = activeQuery ? (search.data?.items ?? []) : (list.data?.items ?? []);
  const navRows = useMemo(
    () =>
      rows.map((it, i) => {
        const k = activeQuery ? ((str(it.type) || "memory") as VibexpKind) : kind;
        const id = activeQuery ? (k === "memory" ? str(it.id) : str(it.slug) || str(it.id)) : itemKey(kind, it);
        return { navId: `${id}-${i}`, k, id };
      }),
    [rows, activeQuery, kind],
  );
  const { rowProps } = useListNav({
    listKey: "vibexp",
    items: navRows,
    getId: (r) => r.navId,
    enabled: isActive,
    onOpen: (navId) => {
      const r = navRows.find((x) => x.navId === navId);
      if (r && team) setOpen({ kind: r.k, id: r.id });
    },
    searchRef,
  });
  const loading = activeQuery ? search.isLoading : list.isLoading;
  const err = (activeQuery ? search.error : list.error) as Error | null;
  const refetchList = () => (activeQuery ? search.refetch() : list.refetch());
  const kindLabel = KINDS.find((k) => k.key === kind)?.label ?? "";
  const clearSearch = () => {
    setActiveQuery("");
    setQuery("");
  };

  const helper = "text-caption text-fg-muted";
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="max-h-[60dvh] shrink-0 space-y-3 overflow-y-auto border-b border-line px-3 py-3 sm:px-6 md:pb-4 md:pt-6 lg:max-h-none">
        <PageHeader
          title="VibeXP"
          subtitle="The team's knowledge base. Prime before a task, wrap after it."
          actions={
            status.data?.authenticated ? (
              <span className="rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-caption text-success">
                {status.data.name || status.data.email}
              </span>
            ) : (
              <span className="rounded-full border border-danger/30 bg-danger/10 px-2 py-0.5 text-caption text-danger">
                {status.isLoading ? "checking…" : "Not signed in: run /vibexp:install"}
              </span>
            )
          }
        />
        <h2 className="visually-hidden">Scope and actions</h2>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <div className="text-caption font-medium text-fg">Workbench project</div>
            <div className="hit-target flex items-center">
              <ProjectLabel />
            </div>
          </div>
          <Field label="Team" className="min-w-0 basis-[calc(50%-0.375rem)] grow sm:basis-auto sm:grow-0">
            <Select
              value={team}
              onChange={(e) => {
                setTeam(e.target.value);
                setVxProject("");
              }}
              className="min-w-0 rounded-lg border border-line bg-raised px-2 text-caption text-fg sm:max-w-full"
            >
              {(teams.data?.items ?? []).map((t) => (
                <option key={str(t.id)} value={str(t.id)}>
                  {str(t.name)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="VibeXP project" className="min-w-0 basis-[calc(50%-0.375rem)] grow sm:basis-auto sm:grow-0">
            <Select
              value={vxProject}
              onChange={(e) => setVxProject(e.target.value)}
              className="min-w-0 rounded-lg border border-line bg-raised px-2 text-caption text-fg sm:max-w-full"
            >
              <option value="">All projects</option>
              {(vxProjects.data?.items ?? []).map((p) => (
                <option key={str(p.id)} value={str(p.id)}>
                  {str(p.name)}
                </option>
              ))}
            </Select>
          </Field>
          <IconButton
            label="Re-match the project by its git remote"
            className="border border-line bg-raised"
            onClick={() => wbProjectId && api.vibexpScope(wbProjectId, true).then(() => scope.refetch())}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          </IconButton>
          {kind === "feed" ? (
            <p className={helper}>Team feed — all projects in {teamName || "the team"}</p>
          ) : (
            <ProjectScopeToggle
              value={vxProject ? "project" : "all"}
              onChange={(v) => setVxProject(v === "project" ? scope.data?.project_id || "" : "")}
            />
          )}
        </div>

        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="flex max-w-[16rem] flex-col gap-1">
            <button type="button" onClick={() => readLaunch("vibexp:prime")} className={btnPrimary}>
              <Wand2 className="h-3.5 w-3.5" aria-hidden /> Prime
            </button>
            <span className={helper}>Loads the team's knowledge for a task in this project.</span>
          </div>
          <div className="flex max-w-[16rem] flex-col gap-1">
            <button type="button" onClick={() => writeLaunch("vibexp:wrap")} className={btn}>
              Wrap
            </button>
            <span className={helper}>Writes the session's learnings back to VibeXP.</span>
          </div>
          <div className="flex max-w-[16rem] flex-col gap-1">
            <button type="button" onClick={() => writeLaunch("vibexp:consolidate")} className={btn}>
              Consolidate
            </button>
            <span className={helper}>Merges duplicates and archives stale entries.</span>
          </div>
          <div className="hit-target flex items-center">
            <PermissionModeChip mode={defaultPermissionMode} />
          </div>
        </div>

        {notMapped && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden />
            {scope.data?.reason === "no-github-repo"
              ? "This project has no GitHub remote, so it can't be matched to a VibeXP project."
              : `No VibeXP project has git_url ${scope.data?.github_repo}. Showing the team.`}
            {scope.data?.reason === "no-match" && (
              <>
                <button
                  type="button"
                  disabled={creating || !team || !wbProjectId}
                  onClick={createVxProject}
                  className="control rounded border border-warning/40 bg-warning/20 px-2 font-semibold text-fg hover:bg-warning/30 disabled:opacity-50"
                  title="Create a VibeXP project in the selected team with this repo as its git_url"
                >
                  {creating ? "Creating…" : `Create VibeXP project in ${teamName || "team"}`}
                </button>
                <button type="button" onClick={() => readLaunch("vibexp:onboard")} className="control rounded border border-warning/40 px-2 hover:bg-warning/20">
                  Run /vibexp:onboard
                </button>
              </>
            )}
          </div>
        )}
        {launchErr && <div className="text-caption text-danger">{launchErr}</div>}

        <div>
          <button type="button" aria-expanded={dupeOpen} onClick={() => setDupeOpen((v) => !v)} className={btn}>
            {dupeOpen ? "Hide duplicate check" : "Check for duplicates"}
          </button>
          {dupeOpen && (
            <div className="mt-2 space-y-2 rounded-lg border border-line bg-raised p-3">
              <VoiceTextarea
                rows={3}
                aria-label="Text to check for duplicates"
                value={dupeText}
                onValueChange={setDupeText}
                placeholder="Paste a fact, rule or decision to see whether the knowledge base already covers it…"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-caption text-fg placeholder-fg-muted outline-none focus:border-accent"
              />
              <button type="button" disabled={dupeBusy || !team || !dupeText.trim()} onClick={checkDupes} className={btnPrimary}>
                {dupeBusy ? "Checking…" : "Check"}
              </button>
              {dupeErr && <div className="text-caption text-danger">{dupeErr}</div>}
              {dupes && dupes.candidates.length === 0 && <div className="text-caption text-fg-muted">No similar entries found.</div>}
              {dupes && !dupes.jev && dupes.candidates.length > 0 && (
                <div className="text-caption text-fg-muted">jev unavailable: showing search matches without scores.</div>
              )}
              {dupes?.candidates.map((c, i) => {
                const k = (str(c.type) || "memory") as VibexpKind;
                const id = k === "memory" ? str(c.id) : str(c.slug) || str(c.id);
                const p = typeof c.p === "number" ? c.p : null;
                return (
                  <button
                    key={`${id}-${i}`}
                    type="button"
                    onClick={() => setOpen({ kind: k, id })}
                    className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-line bg-surface p-2 text-left hover:bg-raised"
                  >
                    <span
                      title={p == null ? "unscored" : `jev ${p.toFixed(2)}`}
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-caption ${
                        p != null && p >= 0.75 ? "bg-warning/20 text-warning" : "bg-line text-fg-muted"
                      }`}
                    >
                      {p == null ? "–" : `${Math.round(p * 100)}%`}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-caption font-semibold text-fg">{itemTitle(c)}</span>
                      <span className="line-clamp-2 text-caption text-fg-muted">{previewText(itemBody(c), itemTitle(c)).slice(0, 200)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 max-w-full">
            <Tabs
              label="Knowledge kind"
              className="max-md:[&>[role=tablist]]:flex-wrap"
              value={kind}
              onChange={(id) => {
                setKind(id as VibexpKind);
                clearSearch();
              }}
              tabs={KINDS.map(({ key, label, icon: Icon, hint }) => ({
                id: key,
                label: (
                  <span className="inline-flex items-center gap-1" title={hint}>
                    <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
                  </span>
                ),
              }))}
            />
          </div>
          <div className="hidden flex-1 sm:block" />
          <div className="control flex w-full items-center gap-1 rounded-lg border border-line bg-raised px-2 sm:w-auto">
            <Search className="h-3.5 w-3.5 text-fg-muted" aria-hidden />
            <input
              ref={searchRef}
              value={query}
              aria-label="Semantic search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setActiveQuery(query.trim())}
              placeholder="Semantic search…"
              className="min-w-0 flex-1 bg-transparent text-caption text-fg outline-none placeholder:text-fg-muted sm:w-56 sm:flex-none"
            />
            {activeQuery && (
              <IconButton
                label="Clear search"
                onClick={() => {
                  clearSearch();
                  searchRef.current?.focus();
                }}
              >
                <X className="h-3 w-3" aria-hidden />
              </IconButton>
            )}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 md:p-6">
        {!team && <div className="text-caption text-fg-muted">Pick a team.</div>}
        {loading && <div className="text-caption text-fg-muted">Loading…</div>}
        {err && <ErrorState message={err.message} onRetry={() => refetchList()} />}
        <h2 className="visually-hidden">{activeQuery ? `Search results for ${activeQuery}` : kindLabel}</h2>
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {rows.map((it, i) => {
            const k = activeQuery ? ((str(it.type) || "memory") as VibexpKind) : kind;
            const id = activeQuery ? (k === "memory" ? str(it.id) : str(it.slug) || str(it.id)) : itemKey(kind, it);
            const title = itemTitle(it);
            const preview = previewText(itemBody(it), title).slice(0, 300);
            return (
              <button
                key={`${id}-${i}`}
                {...rowProps(`${id}-${i}`)}
                type="button"
                aria-label={`${k}: ${title}`}
                onClick={() => setOpen({ kind: k, id })}
                className="min-w-0 rounded-lg border border-line bg-raised p-3 text-left hover:bg-line"
              >
                <div className="flex items-center gap-2">
                  {activeQuery && <span className={`${badge} font-mono`}>{k}</span>}
                  <span className="min-w-0 flex-1 truncate text-caption font-semibold text-fg">{title}</span>
                  {typeof it.score === "number" && <span className="font-mono text-caption text-fg-muted">{(it.score as number).toFixed(2)}</span>}
                </div>
                {preview && <div className="mt-1 line-clamp-3 text-caption text-fg-muted">{preview}</div>}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-fg-muted">
                  {str(it.project_name) && <span>{str(it.project_name)}</span>}
                  {str(it.status) && <span className={badge}>{str(it.status)}</span>}
                  {str(it.updated_at) && <span>{formatTime(str(it.updated_at))}</span>}
                </div>
              </button>
            );
          })}
        </div>
        {!loading && team && rows.length === 0 && !err &&
          (activeQuery ? (
            <NoResults query={activeQuery} onClear={clearSearch} />
          ) : kind === "artifact" ? (
            <EmptyState
              title="No artifacts here yet"
              body="Artifacts are runbooks, reports and design docs. /vibexp:wrap publishes them at the end of a session."
              action={
                <button type="button" onClick={() => writeLaunch("vibexp:wrap")} className={btn}>
                  Run wrap
                </button>
              }
            />
          ) : (
            <EmptyState title={`No ${kindLabel.toLowerCase()} here yet`} />
          ))}
        {!activeQuery && list.data && list.data.total_pages > 1 && (
          <div className="mt-4 flex items-center gap-2 text-caption text-fg-muted">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className={btn}>
              Prev
            </button>
            <span>
              Page {page} / {list.data.total_pages}
            </span>
            <button type="button" disabled={page >= list.data.total_pages} onClick={() => setPage((p) => p + 1)} className={btn}>
              Next
            </button>
          </div>
        )}
      </div>

      <Dialog
        open={Boolean(open && team)}
        onClose={() => setOpen(null)}
        label={open ? `${open.kind} details` : "Details"}
        hideHeader
        variant="drawer"
        viewKey={`${kind}|${team}|${vxProject}`}
      >
        {open && team && (
          <Detail key={`${open.kind}-${open.id}`} kind={open.kind} id={open.id} team={team} project={vxProject || null} onClose={() => setOpen(null)} />
        )}
      </Dialog>
    </div>
  );
}

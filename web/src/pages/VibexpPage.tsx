import { useEffect, useState } from "react";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useFollow } from "../lib/useFollow";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  Brain,
  ChevronLeft,
  FileText,
  Link2,
  MessageSquareText,
  RefreshCw,
  Rss,
  Search,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { Engine, PermissionMode, ProjectRecord, VibexpKind } from "../types";
import SearchableSelect from "../components/SearchableSelect";
import { MarkdownContent } from "../components/MarkdownContent";

interface VibexpPageProps {
  projects: ProjectRecord[];
  onSelectProjectId: (id: string) => void;
  selectedProjectId: string;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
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
      <div className="flex items-start justify-between gap-2 border-b border-zinc-800 px-3 py-2 sm:px-4 sm:py-3">
        <button onClick={onClose} className="-ml-1 inline-flex min-h-10 shrink-0 items-center gap-1 rounded px-2 text-xs text-zinc-300 hover:bg-zinc-800 lg:hidden">
          <ChevronLeft className="h-4 w-4" /> Back
        </button>
        <div className="min-w-0 flex-1 self-center">
          <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">{kind}</div>
          <div className="truncate text-sm font-semibold text-zinc-100">{body ? itemTitle(body) : id}</div>
        </div>
        <button onClick={onClose} className="hidden rounded p-1 text-zinc-400 hover:bg-zinc-800 lg:block" aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-w-0 flex-1 space-y-3 overflow-y-auto break-words p-3 sm:p-4">
        {q.isLoading && <div className="text-xs text-zinc-500">Loading…</div>}
        {q.isError && <div className="text-xs text-rose-400">{(q.error as Error).message}</div>}
        {isFeed && data && (
          <div className="space-y-2">
            {((data.items as Item[]) ?? []).map((it, i) => (
              <div key={i} className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                <div className="flex justify-between gap-2 text-[11px] text-zinc-500">
                  <span className="font-semibold text-zinc-200">{itemTitle(it)}</span>
                  <span>{str(it.created_at).slice(0, 16).replace("T", " ")}</span>
                </div>
                <div className="mt-1 text-xs">
                  <MarkdownContent content={itemBody(it)} compact />
                </div>
              </div>
            ))}
            {((data.items as Item[]) ?? []).length === 0 && <div className="text-xs text-zinc-500">No items.</div>}
          </div>
        )}
        {!isFeed && body && (
          <>
            <div className="flex flex-wrap gap-1.5 font-mono text-[10px] text-zinc-500">
              {str(body.status) && <span className="rounded bg-zinc-800 px-1.5 py-0.5">{str(body.status)}</span>}
              {Array.isArray(body.labels) &&
                (body.labels as string[]).map((l) => (
                  <span key={l} className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">
                    {l}
                  </span>
                ))}
              {str(body.updated_at) && <span>updated {str(body.updated_at).slice(0, 10)}</span>}
            </div>
            <div className="text-xs">
              <MarkdownContent content={itemBody(body)} />
            </div>
            {relations && relations.length > 0 && (
              <div>
                <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  <Link2 className="h-3 w-3" /> Relations
                </div>
                <div className="space-y-0.5 font-mono text-[11px] text-zinc-400">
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

export function VibexpPage({ projects, selectedProjectId, onSelectProjectId, defaultEngine, defaultPermissionMode, onLaunchRun }: VibexpPageProps) {
  // Follows the global project; "No project (team-wide)" is a local-only override.
  const [wbProjectId, setWbProjectId] = useFollow(selectedProjectId);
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
  const launch = async (skill: "vibexp:prime" | "vibexp:wrap" | "vibexp:onboard" | "vibexp:consolidate") => {
    setLaunchErr("");
    try {
      await onLaunchRun({
        project_id: wbProjectId || null,
        skill_id: skill,
        prompt: "",
        engine: defaultEngine,
        permission_mode: defaultPermissionMode,
        title: `/${skill}${wbProject ? ` · ${wbProject.name}` : ""}`,
      });
    } catch (e) {
      setLaunchErr(e instanceof Error ? e.message : "Failed to launch");
    }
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
  const loading = activeQuery ? search.isLoading : list.isLoading;
  const err = (activeQuery ? search.error : list.error) as Error | null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className={`${open ? "hidden lg:block" : ""} shrink-0 space-y-3 overflow-y-auto border-b border-zinc-800 px-3 py-3 sm:px-6 max-h-[60dvh] lg:max-h-none`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold text-zinc-100">
              <Sparkles className="h-4 w-4 text-indigo-400" /> VibeXP
            </h1>
            <p className="text-xs text-zinc-400">
              The team's knowledge base. Prime before a task, wrap after it.
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px]">
            {status.data?.authenticated ? (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                {status.data.name || status.data.email}
              </span>
            ) : (
              <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-rose-300">
                {status.isLoading ? "checking…" : "Not signed in: run /vibexp:install"}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            value={wbProjectId}
            onChange={(v) => {
              setWbProjectId(v);
              if (v) onSelectProjectId(v);
            }}
            size="sm"
            className="w-full sm:w-52"
            searchPlaceholder="Workbench project…"
            options={[{ value: "", label: "No project (team-wide)" }, ...projects.map((p) => ({ value: p.id, label: p.name, hint: p.github_repo || p.path }))]}
          />
          <Select
            value={team}
            onChange={(e) => {
              setTeam(e.target.value);
              setVxProject("");
            }}
            className="min-h-10 min-w-0 basis-[calc(50%-0.25rem)] grow rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 sm:basis-auto sm:grow-0 sm:max-w-full md:min-h-0"
          >
            {(teams.data?.items ?? []).map((t) => (
              <option key={str(t.id)} value={str(t.id)}>
                {str(t.name)}
              </option>
            ))}
          </Select>
          <Select
            value={vxProject}
            onChange={(e) => setVxProject(e.target.value)}
            className="min-h-10 min-w-0 basis-[calc(50%-0.25rem)] grow rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 sm:basis-auto sm:grow-0 sm:max-w-full md:min-h-0"
          >
            <option value="">All projects</option>
            {(vxProjects.data?.items ?? []).map((p) => (
              <option key={str(p.id)} value={str(p.id)}>
                {str(p.name)}
              </option>
            ))}
          </Select>
          <button
            onClick={() => wbProjectId && api.vibexpScope(wbProjectId, true).then(() => scope.refetch())}
            className="rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-zinc-400 md:p-1.5 hover:text-zinc-200"
            title="Re-match the project by its git remote"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <div className="hidden flex-1 sm:block" />
          <button
            onClick={() => launch("vibexp:prime")}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 min-h-10 px-3 py-1.5 text-xs md:min-h-0 md:px-2.5 font-semibold text-white hover:bg-indigo-500"
            title="Load the team's knowledge for a task in this project"
          >
            <Wand2 className="h-3.5 w-3.5" /> Prime
          </button>
          <button
            onClick={() => launch("vibexp:wrap")}
            className="rounded-lg border border-zinc-700 bg-zinc-800 min-h-10 px-3 py-1.5 text-xs md:min-h-0 md:px-2.5 text-zinc-200 hover:bg-zinc-700"
            title="Write the session's learnings back"
          >
            Wrap
          </button>
          <button
            onClick={() => launch("vibexp:consolidate")}
            className="rounded-lg border border-zinc-700 bg-zinc-800 min-h-10 px-3 py-1.5 text-xs md:min-h-0 md:px-2.5 text-zinc-400 hover:bg-zinc-700"
          >
            Consolidate
          </button>
        </div>

        {notMapped && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <AlertCircle className="h-3.5 w-3.5" />
            {scope.data?.reason === "no-github-repo"
              ? "This project has no GitHub remote, so it can't be matched to a VibeXP project."
              : `No VibeXP project has git_url ${scope.data?.github_repo}. Showing the team.`}
            {scope.data?.reason === "no-match" && (
              <>
                <button
                  disabled={creating || !team || !wbProjectId}
                  onClick={createVxProject}
                  className="rounded border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 font-semibold hover:bg-amber-500/30 disabled:opacity-50"
                  title="Create a VibeXP project in the selected team with this repo as its git_url"
                >
                  {creating ? "Creating…" : `Create VibeXP project in ${teamName || "team"}`}
                </button>
                <button onClick={() => launch("vibexp:onboard")} className="rounded border border-amber-500/40 px-2 py-0.5 hover:bg-amber-500/20">
                  Run /vibexp:onboard
                </button>
              </>
            )}
          </div>
        )}
        {launchErr && <div className="text-xs text-rose-400">{launchErr}</div>}

        <div>
          <button onClick={() => setDupeOpen((v) => !v)} className="text-[11px] text-zinc-400 hover:text-zinc-200">
            {dupeOpen ? "Hide duplicate check" : "Check for duplicates"}
          </button>
          {dupeOpen && (
            <div className="mt-2 space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
              <VoiceTextarea
                rows={3}
                value={dupeText}
                onValueChange={setDupeText}
                placeholder="Paste a fact, rule or decision to see whether the knowledge base already covers it…"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
              />
              <button
                disabled={dupeBusy || !team || !dupeText.trim()}
                onClick={checkDupes}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {dupeBusy ? "Checking…" : "Check"}
              </button>
              {dupeErr && <div className="text-xs text-rose-400">{dupeErr}</div>}
              {dupes && dupes.candidates.length === 0 && <div className="text-xs text-zinc-500">No similar entries found.</div>}
              {dupes && !dupes.jev && dupes.candidates.length > 0 && (
                <div className="text-[11px] text-zinc-500">jev unavailable: showing search matches without scores.</div>
              )}
              {dupes?.candidates.map((c, i) => {
                const k = (str(c.type) || "memory") as VibexpKind;
                const id = k === "memory" ? str(c.id) : str(c.slug) || str(c.id);
                const p = typeof c.p === "number" ? c.p : null;
                return (
                  <button
                    key={`${id}-${i}`}
                    onClick={() => setOpen({ kind: k, id })}
                    className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2 text-left hover:bg-zinc-900"
                  >
                    <span
                      title={p == null ? "unscored" : `jev ${p.toFixed(2)}`}
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        p != null && p >= 0.75 ? "bg-amber-500/20 text-amber-300" : "bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {p == null ? "–" : `${Math.round(p * 100)}%`}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-zinc-100">{itemTitle(c)}</span>
                      <span className="line-clamp-2 text-[11px] text-zinc-400">{itemBody(c).slice(0, 200)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="-mx-3 flex max-w-[100vw] gap-1 overflow-x-auto px-3 scrollbar-none sm:mx-0 sm:max-w-none sm:flex-wrap sm:overflow-visible sm:px-0">
            {KINDS.map(({ key, label, icon: Icon, hint }) => (
              <button
                key={key}
                title={hint}
                onClick={() => {
                  setKind(key);
                  setActiveQuery("");
                  setQuery("");
                }}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-3 py-1 text-xs md:min-h-0 md:px-2.5 ${
                  kind === key && !activeQuery ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
          </div>
          <div className="hidden flex-1 sm:block" />
          <div className="flex w-full items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 sm:w-auto">
            <Search className="h-3.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setActiveQuery(query.trim())}
              placeholder="Semantic search…"
              className="min-w-0 flex-1 bg-transparent py-2.5 text-xs sm:w-56 sm:flex-none md:py-1.5 text-zinc-100 outline-none"
            />
            {activeQuery && (
              <button
                className="p-2 md:p-0"
                aria-label="Clear search"
                onClick={() => {
                  setActiveQuery("");
                  setQuery("");
                }}
              >
                <X className="h-3 w-3 text-zinc-500" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className={`${open ? "hidden lg:block" : ""} min-w-0 flex-1 overflow-y-auto p-3 sm:p-4 md:p-6`}>
          {!team && <div className="text-xs text-zinc-500">Pick a team.</div>}
          {loading && <div className="text-xs text-zinc-500">Loading…</div>}
          {err && <div className="text-xs text-rose-400">{err.message}</div>}
          <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            {rows.map((it, i) => {
              const k = activeQuery ? ((str(it.type) || "memory") as VibexpKind) : kind;
              const id = activeQuery ? (k === "memory" ? str(it.id) : str(it.slug) || str(it.id)) : itemKey(kind, it);
              return (
                <button
                  key={`${id}-${i}`}
                  onClick={() => setOpen({ kind: k, id })}
                  className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-left hover:bg-zinc-900"
                >
                  <div className="flex items-center gap-2">
                    {activeQuery && <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">{k}</span>}
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-zinc-100">{itemTitle(it)}</span>
                    {typeof it.score === "number" && <span className="font-mono text-[10px] text-zinc-500">{(it.score as number).toFixed(2)}</span>}
                  </div>
                  <div className="mt-1 line-clamp-3 text-[11px] text-zinc-400">{itemBody(it).slice(0, 300)}</div>
                  <div className="mt-1 flex flex-wrap gap-x-2 font-mono text-[10px] text-zinc-600">
                    {str(it.project_name) && <span>{str(it.project_name)}</span>}
                    {str(it.status) && <span>{str(it.status)}</span>}
                    {str(it.updated_at) && <span>{str(it.updated_at).slice(0, 10)}</span>}
                  </div>
                </button>
              );
            })}
          </div>
          {!loading && team && rows.length === 0 && !err && (
            <div className="text-xs text-zinc-500">
              {activeQuery ? "No matches." : `No ${KINDS.find((k) => k.key === kind)?.label.toLowerCase()} here yet.`}
            </div>
          )}
          {!activeQuery && list.data && list.data.total_pages > 1 && (
            <div className="mt-4 flex items-center gap-2 text-xs text-zinc-400">
              <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="min-h-10 rounded border border-zinc-800 px-3 py-1 disabled:opacity-40 md:min-h-0 md:px-2">
                Prev
              </button>
              <span>
                Page {page} / {list.data.total_pages}
              </span>
              <button
                disabled={page >= list.data.total_pages}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-10 rounded border border-zinc-800 px-3 py-1 disabled:opacity-40 md:min-h-0 md:px-2"
              >
                Next
              </button>
            </div>
          )}
        </div>
        {open && team && (
          <div className="w-full min-w-0 lg:w-[32rem] shrink-0 border-l border-zinc-800 bg-zinc-950/60">
            <Detail key={`${open.kind}-${open.id}`} kind={open.kind} id={open.id} team={team} project={vxProject || null} onClose={() => setOpen(null)} />
          </div>
        )}
      </div>
    </div>
  );
}

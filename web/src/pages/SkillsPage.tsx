import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, BookOpen, ChevronLeft, Play, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { api } from "../api";
import { MarkdownContent } from "../components/MarkdownContent";
import type { SkillSuggestion, SkillSummary } from "../types";

interface SkillsPageProps {
  skills: SkillSummary[];
  onRefreshSkills: () => Promise<void>;
  onSelectToRun: (skill: SkillSummary) => void;
}

export function SkillsPage({
  skills,
  onRefreshSkills,
  onSelectToRun,
}: SkillsPageProps) {
  const [query, setQuery] = useState("");
  const [nsFilter, setNsFilter] = useState("all");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const [goal, setGoal] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<SkillSuggestion[] | null>(null);
  const [inspectSkillId, setInspectSkillId] = useState<string | null>(null);

  const {
    data: inspectedSkill,
    isLoading: inspectLoading,
    isError: inspectIsError,
    error: inspectError,
  } = useQuery({
    queryKey: ["skill-detail", inspectSkillId],
    queryFn: () => api.getSkill(inspectSkillId!),
    enabled: Boolean(inspectSkillId),
  });

  useEffect(() => {
    if (!inspectSkillId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInspectSkillId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspectSkillId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (nsFilter !== "all" && s.namespace !== nsFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [skills, query, nsFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, SkillSummary[]>();
    for (const s of filtered) {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const handleSuggest = async () => {
    const text = goal.trim();
    if (!text) return;
    setSuggesting(true);
    try {
      const r = await api.suggestSkills(text);
      setSuggestions(r.suggestions);
    } catch {
      setSuggestions([]);
    } finally {
      setSuggesting(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshError("");
    try {
      await onRefreshSkills();
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : "Failed to refresh skills");
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex h-full overflow-hidden">
      <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-zinc-100">
              Live Skills Catalog ({skills.length})
            </h1>
            <p className="text-xs text-zinc-400">
              Auto-discovered from your installed <code className="text-zinc-300">blubird</code>,{" "}
              <code className="text-zinc-300">workflow</code>, and{" "}
              <code className="text-zinc-300">vibexp</code> plugins.
            </p>
          </div>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 md:min-h-0 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh from Disk
          </button>
        </div>

        {refreshError && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{refreshError}</span>
          </div>
        )}

        <div className="space-y-2">
          <div className="relative max-w-xl">
            <Sparkles className="absolute left-3 top-3 h-3.5 w-3.5 text-indigo-400 md:top-2.5" />
            <input
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                setSuggestions(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleSuggest()}
              placeholder="What do you want to do? e.g. review a teammate's PR"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-9 pr-3 py-2.5 text-xs md:py-2 text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>
          {suggesting && <div className="text-[11px] text-zinc-500">Finding skills…</div>}
          {suggestions && suggestions.length === 0 && !suggesting && (
            <div className="text-[11px] text-zinc-500">No clear match.</div>
          )}
          {suggestions && suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((sg) => {
                const sk = skills.find((x) => x.id === sg.id);
                return (
                  <button
                    key={sg.id}
                    disabled={!sk}
                    onClick={() => sk && onSelectToRun(sk)}
                    title={`jev ${sg.p.toFixed(2)}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 font-mono text-[11px] text-indigo-200 hover:bg-indigo-500/20"
                  >
                    {sg.command}
                    <span className="text-[10px] text-indigo-300/70">{Math.round(sg.p * 100)}%</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1 basis-full sm:basis-auto sm:max-w-md">
            <Search className="absolute left-3 top-3 h-3.5 md:top-2.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills by name, command, or description..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-9 pr-3 py-2.5 text-xs md:py-2 text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1 text-xs">
            {["all", "blubird", "workflow", "vibexp"].map((ns) => (
              <button
                key={ns}
                onClick={() => setNsFilter(ns)}
                className={`min-h-9 rounded-md px-3 py-1 capitalize md:min-h-0 md:px-2.5 ${
                  nsFilter === ns
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {ns}
              </button>
            ))}
          </div>
        </div>

        {grouped.map(([category, items]) => (
          <div key={category} className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              {category} ({items.length})
            </h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {items.map((skill) => (
                <div
                  key={skill.id}
                  className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs font-semibold text-indigo-300">
                        {skill.command}
                      </span>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        {skill.namespace}
                      </span>
                    </div>
                    <p className="mt-2 line-clamp-3 text-xs text-zinc-400">
                      {skill.description || "No description provided."}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-zinc-800/70">
                    <button
                      onClick={() => setInspectSkillId(skill.id)}
                      className="inline-flex min-h-10 items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200 md:min-h-0"
                    >
                      <BookOpen className="h-3.5 w-3.5" /> Docs
                    </button>
                    <button
                      onClick={() => onSelectToRun(skill)}
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-indigo-600/90 px-3 py-1.5 md:min-h-0 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      <Play className="h-3 w-3" /> Run / Pin
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Skill Markdown Preview Drawer (overlay sheet on < md, side drawer on md+) */}
      {inspectSkillId && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/60 md:hidden"
            onClick={() => setInspectSkillId(null)}
          />
          <aside className="fixed inset-0 z-50 flex w-full flex-col overflow-hidden pt-safe pb-safe border-l border-zinc-800 bg-zinc-950 md:static md:inset-auto md:z-auto md:pt-0 md:pb-0 md:w-[460px] md:max-w-none md:shrink-0">
            <div className="sticky top-0 z-10 flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 p-3 sm:p-4 md:p-5">
              <button
                onClick={() => setInspectSkillId(null)}
                className="-ml-1 inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-zinc-300 hover:bg-zinc-800 md:hidden"
              >
                <ChevronLeft className="h-4 w-4" /> Back
              </button>
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-sm font-semibold text-indigo-300">
                  {inspectedSkill?.command || inspectSkillId}
                </div>
                <div
                  className="mt-0.5 truncate font-mono text-[10px] text-zinc-500"
                  title={inspectedSkill?.source_path}
                >
                  {inspectedSkill?.source_path}
                </div>
              </div>
              <button
                onClick={() => setInspectSkillId(null)}
                className="shrink-0 rounded-lg p-2.5 text-zinc-400 md:p-1.5 hover:bg-zinc-800 hover:text-zinc-200"
                aria-label="Close docs"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              {inspectLoading ? (
                <div className="text-xs text-zinc-500">Loading skill docs...</div>
              ) : inspectIsError ? (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {inspectError instanceof Error
                    ? inspectError.message
                    : "Failed to load skill documentation"}
                </div>
              ) : (
                <MarkdownContent
                  content={inspectedSkill?.body || "No documentation content."}
                  compact
                />
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}

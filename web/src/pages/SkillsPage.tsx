// @ui-tokens
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Copy, Play, RefreshCw } from "lucide-react";
import { api } from "../api";
import { BlubirdPluginUpdate } from "../components/BlubirdPluginUpdate";
import { MarkdownContent } from "../components/MarkdownContent";
import Select from "../components/Select";
import { Dialog } from "../components/ui/Dialog";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Tooltip } from "../components/ui/Tooltip";
import { cleanSkillDoc } from "../lib/skillDoc";
import { useMediaQuery } from "../lib/useMediaQuery";
import { useToast } from "../lib/toast";
import { useListNav } from "../lib/shortcuts/useListNav";
import type { SkillSuggestion, SkillSummary } from "../types";

interface SkillsPageProps {
  skills: SkillSummary[];
  onRefreshSkills: () => Promise<void>;
  onSelectToRun: (skill: SkillSummary) => void;
  isActive?: boolean;
}

const NAMESPACES = [
  { value: "all", label: "All" },
  { value: "blubird", label: "Blubird" },
  { value: "workflow", label: "Workflow" },
  { value: "vibexp", label: "VibeXP" },
  { value: "claude", label: "Claude commands" },
];

const NAMESPACE_LABEL: Record<string, string> = {
  blubird: "Blubird",
  workflow: "Workflow",
  vibexp: "VibeXP",
  claude: "Claude command",
};

const inputCls =
  "control w-full rounded-lg border border-line bg-surface px-3 text-body text-fg placeholder:text-fg-muted focus:border-accent";

export function SkillsPage({ skills, onRefreshSkills, onSelectToRun, isActive = true }: SkillsPageProps) {
  const toast = useToast();
  const compactHeader = useMediaQuery("(max-width: 1023px)");
  const [query, setQuery] = useState("");
  const [nsFilter, setNsFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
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

  // Fixed plugins first, then any other namespace present (enabled Claude plugins' commands).
  const namespaceOptions = useMemo(() => {
    const known = new Set(NAMESPACES.map((n) => n.value));
    const extra = Array.from(new Set(skills.map((s) => s.namespace)))
      .filter((ns) => !known.has(ns))
      .sort((a, b) => a.localeCompare(b))
      .map((ns) => ({ value: ns, label: ns }));
    return [...NAMESPACES, ...extra];
  }, [skills]);

  const categories = useMemo(
    () => Array.from(new Set(skills.map((s) => s.category))).sort((a, b) => a.localeCompare(b)),
    [skills],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (nsFilter !== "all" && s.namespace !== nsFilter) return false;
      if (categoryFilter !== "all" && s.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [skills, query, nsFilter, categoryFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, SkillSummary[]>();
    for (const s of filtered) {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const searchRef = useRef<HTMLInputElement>(null);
  const navItems = useMemo(() => grouped.flatMap(([, items]) => items), [grouped]);
  const { rowProps } = useListNav({
    listKey: "skills",
    items: navItems,
    getId: (s) => s.id,
    enabled: isActive && !inspectSkillId,
    // Same as the Run… button: opens the run modal, never launches directly.
    onOpen: (id) => {
      const sk = navItems.find((s) => s.id === id);
      if (sk) onSelectToRun(sk);
    },
    searchRef,
  });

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

  const clearFilters = () => {
    setQuery("");
    setNsFilter("all");
    setCategoryFilter("all");
  };

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      toast.info("Path copied");
    } catch {
      toast.error("Could not copy the path");
    }
  };

  const filtering = filtered.length !== skills.length;
  const title = filtering ? `Skills (${filtered.length} of ${skills.length})` : `Skills (${skills.length})`;

  const refreshIcon = <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden />;

  return (
    <div className="h-full min-w-0 space-y-6 overflow-y-auto p-4 sm:p-6">
      <PageHeader
        title={title}
        subtitle={
          <span className="flex items-center justify-between gap-2">
            <span>
              Auto-discovered from your installed <code className="text-fg">blubird</code>,{" "}
              <code className="text-fg">workflow</code> and <code className="text-fg">vibexp</code> plugins.
            </span>
            {compactHeader && (
              <IconButton label="Refresh" onClick={handleRefresh} disabled={refreshing}>
                {refreshIcon}
              </IconButton>
            )}
          </span>
        }
        actions={
          compactHeader ? undefined : (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="control inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-body font-medium text-fg hover:bg-line disabled:opacity-50"
            >
              {refreshIcon}
              Refresh
            </button>
          )
        }
      />

      <BlubirdPluginUpdate />

      {refreshError && <ErrorState message={refreshError} onRetry={handleRefresh} />}

      <div className="max-w-xl space-y-2">
        <Field label="Suggest a skill" help="Suggestions only; nothing runs until you pick one">
          <div className="flex gap-2">
            <input
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                setSuggestions(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleSuggest()}
              placeholder="e.g. review a PR"
              className={inputCls}
            />
            <button
              type="button"
              onClick={handleSuggest}
              disabled={suggesting || !goal.trim()}
              className="control shrink-0 rounded-lg border border-line bg-raised px-3 text-body font-medium text-fg hover:bg-line disabled:opacity-50"
            >
              Suggest
            </button>
          </div>
        </Field>
        {suggesting && <div className="text-caption text-fg-muted">Finding skills…</div>}
        {suggestions && suggestions.length === 0 && !suggesting && (
          <div className="text-caption text-fg-muted">No clear match.</div>
        )}
        {suggestions && suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((sg) => {
              const sk = skills.find((x) => x.id === sg.id);
              return (
                <button
                  key={sg.id}
                  type="button"
                  disabled={!sk}
                  onClick={() => sk && onSelectToRun(sk)}
                  title={`jev ${sg.p.toFixed(2)}`}
                  className="hit-target inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 font-mono text-caption text-accent hover:bg-accent/20"
                >
                  {sg.command}
                  <span className="text-caption text-fg-muted">{Math.round(sg.p * 100)}%</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Search skills" className="min-w-0 flex-1 basis-full sm:max-w-md sm:basis-auto">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name, command or description"
            className={inputCls}
          />
        </Field>
        <SegmentedControl
          label="Plugin"
          options={namespaceOptions}
          value={nsFilter}
          onChange={setNsFilter}
          className="max-w-full flex-wrap"
        />
        <Field label="Category" className="min-w-40">
          <Select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
          >
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {skills.length === 0 ? (
        <EmptyState
          title="No skills found"
          body="Skills are discovered from your installed plugins."
          action={
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="control inline-flex items-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line disabled:opacity-50"
            >
              Refresh
            </button>
          }
        />
      ) : filtered.length === 0 ? (
        <NoResults query={query.trim() || "these filters"} onClear={clearFilters} />
      ) : (
        grouped.map(([category, items]) => (
          <div key={category} className="space-y-3">
            <h2 className="text-body font-semibold text-fg">
              {category} ({items.length})
            </h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {items.map((skill) => (
                <div
                  key={skill.id}
                  {...rowProps(skill.id)}
                  className="flex min-w-0 flex-col justify-between rounded-xl border border-line bg-raised p-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words font-mono text-caption font-semibold text-accent">
                        {skill.command}
                      </span>
                      <span className="shrink-0 rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted">
                        {NAMESPACE_LABEL[skill.namespace] ?? skill.namespace}
                      </span>
                    </div>
                    <Tooltip content={skill.description || "No description provided."}>
                      <p className="mt-2 line-clamp-3 text-caption text-fg-muted">
                        {skill.description || "No description provided."}
                      </p>
                    </Tooltip>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                    <button
                      type="button"
                      onClick={() => setInspectSkillId(skill.id)}
                      aria-label={`Docs for ${skill.command}`}
                      className="control inline-flex items-center gap-1 rounded-md px-1 text-caption text-fg hover:bg-line"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden /> Docs
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectToRun(skill)}
                      aria-label={`Run ${skill.command}`}
                      className="control inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90"
                    >
                      <Play className="h-3 w-3" aria-hidden /> Run…
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      <Dialog
        open={Boolean(inspectSkillId)}
        onClose={() => setInspectSkillId(null)}
        label={inspectedSkill?.command || inspectSkillId || "Skill docs"}
        variant="drawer"
      >
        <div className="space-y-3 p-4">
          {inspectedSkill?.source_path && (
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1 break-all font-mono text-caption text-fg-muted">
                {inspectedSkill.source_path}
              </span>
              <IconButton label="Copy path" onClick={() => copyPath(inspectedSkill.source_path)}>
                <Copy className="h-4 w-4" aria-hidden />
              </IconButton>
            </div>
          )}
          {inspectLoading ? (
            <div className="text-caption text-fg-muted">Loading skill docs…</div>
          ) : inspectIsError ? (
            <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-caption text-danger">
              {inspectError instanceof Error ? inspectError.message : "Failed to load skill documentation"}
            </div>
          ) : (
            <MarkdownContent
              content={cleanSkillDoc(inspectedSkill?.body || "No documentation content.")}
              compact
            />
          )}
        </div>
      </Dialog>
    </div>
  );
}

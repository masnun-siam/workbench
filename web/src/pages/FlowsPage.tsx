import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ChevronLeft,
  Circle,
  FolderGit2,
  GitBranch,
  Hand,
  Info,
  Keyboard,
  List,
  Play,
  RefreshCw,
  Route,
} from "lucide-react";
import { api } from "../api";
import type { Engine, FlowContext, GitHubIssue, PermissionMode, ProjectRecord, SkillSummary } from "../types";
import { FLOWS, INPUTS, PLAYBOOK_VERSION, fillArgs, placeholders, type Flow, type FlowStep } from "../flows";
import SearchableSelect, { type SearchableOption } from "../components/SearchableSelect";
import { VoiceTextarea } from "../components/DictationControls";

interface FlowsPageProps {
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); local selectors write back to it. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  skills: SkillSummary[];
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onLaunchRun: (params: {
    project_id?: string | null;
    repo_path?: string;
    skill_id?: string;
    prompt: string;
    engine: Engine;
    permission_mode: PermissionMode;
    title?: string;
    issue_number?: number;
    github_repo?: string;
  }) => Promise<void>;
}

/** Where a step can run: a registered project, or a mapped path Workbench has not registered. */
interface Target {
  key: string;
  label: string;
  project_id?: string;
  repo_path?: string;
  github_repo?: string | null;
  /** Mapped in .blubird/repos.json but not cloned at that path. */
  missing?: boolean;
}

const WHERE_LABEL: Record<string, string> = {
  docs: "docs repo",
  code: "code repo",
  "each-code": "each code repo",
  "each-dev": "each developer, each repo",
  anywhere: "",
  human: "human",
};

const norm = (p?: string | null) => (p || "").replace(/\/+$/, "");
const boardStatus = (i: GitHubIssue) => i.projectItems?.find((p) => p.status?.name)?.status?.name || "";
const labelsOf = (i: GitHubIssue) => i.labels.map((l) => l.name || "");
const STATUS_RANK: Record<string, number> = { Ready: 0, "In progress": 1, Backlog: 2, "In review": 3 };

function flowInputs(flow: Flow): string[] {
  const out: string[] = [];
  const walk = (steps: FlowStep[]) =>
    steps.forEach((s) => {
      placeholders(s.args).forEach((p) => !out.includes(p.name) && out.push(p.name));
      s.choices?.forEach((c) => walk(c.steps));
    });
  walk(flow.steps);
  return out;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || "") as T;
  } catch {
    return fallback;
  }
}
function saveJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

/** A select over known items, with a switch to type a value by hand (another repo's number, a branch). */
function PickField({
  value,
  options,
  placeholder,
  loading,
  onChange,
}: {
  value: string;
  options: SearchableOption[];
  placeholder: string;
  loading?: boolean;
  onChange: (v: string) => void;
}) {
  const known = options.some((o) => o.value === value);
  const [manual, setManual] = useState(false);
  const typing = manual || (!loading && options.length === 0) || (Boolean(value) && !known);
  return (
    <div className="flex items-center gap-1">
      {typing ? (
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-xs text-zinc-100 outline-none focus:border-indigo-500 md:py-1"
        />
      ) : (
        <SearchableSelect
          value={value}
          onChange={onChange}
          size="sm"
          className="w-full"
          placeholder={loading ? "Loading…" : placeholder}
          options={options}
        />
      )}
      {options.length > 0 && (
        <button
          type="button"
          onClick={() => {
            if (typing) onChange("");
            setManual(!typing);
          }}
          className="shrink-0 rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          title={typing ? "Pick from the list" : "Type it instead"}
        >
          {typing ? <List className="h-3.5 w-3.5" /> : <Keyboard className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  );
}

export function FlowsPage({ projects, selectedProjectId, onSelectProjectId, skills, defaultEngine, defaultPermissionMode, onLaunchRun }: FlowsPageProps) {
  const [flowId, setFlowId] = useState(() => loadJson<string>("wb.flow.current", FLOWS[2].id));
  const [mobileView, setMobileView] = useState<"list" | "detail">("list");
  const [choice, setChoice] = useState<Record<string, number>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [codeSel, setCodeSel] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [launching, setLaunching] = useState<string | null>(null);

  const flow = FLOWS.find((f) => f.id === flowId) ?? FLOWS[2];
  const inputs = flowInputs(flow);
  const needs = (k: string) => inputs.includes(k);

  // ── Product: the Documentation Repo, or a single repo (then it is its own docs repo, a monorepo) ──
  const docsProjects = projects.filter((p) => p.kind === "product_docs");
  const productOf = (p?: ProjectRecord): string => {
    if (!p) return "";
    if (p.kind === "product_docs") return p.id;
    if (p.parent_product_id) return p.parent_product_id;
    const slug = p.github_repo?.toLowerCase();
    const owner = slug ? docsProjects.find((d) => (d.repos_json || "").toLowerCase().includes(`"${slug}"`)) : undefined;
    return owner?.id ?? p.id;
  };
  const productId = productOf(projects.find((p) => p.id === selectedProjectId)) || docsProjects[0]?.id || "";
  const product = projects.find((p) => p.id === productId) ?? null;

  const ctxQ = useQuery({
    queryKey: ["flow-context", productId],
    queryFn: () => api.projectFlowContext(productId),
    enabled: Boolean(productId),
  });
  const ctx: FlowContext | undefined = ctxQ.data;
  const wantIssues = needs("epic") || needs("issue");
  const epicsQ = useQuery({
    queryKey: ["flow-epics", productId],
    queryFn: () => api.projectIssues(productId, { label: "epic" }),
    enabled: Boolean(productId) && wantIssues,
    staleTime: 60_000,
  });
  const issuesQ = useQuery({
    queryKey: ["flow-issues", productId],
    queryFn: () => api.projectIssues(productId),
    enabled: Boolean(productId) && needs("issue"),
    staleTime: 60_000,
  });
  const prsQ = useQuery({
    queryKey: ["flow-prs", productId],
    queryFn: () => api.projectPrs(productId),
    enabled: Boolean(productId) && needs("pr"),
    staleTime: 60_000,
  });
  const meta = useQuery({ queryKey: ["skills-meta"], queryFn: api.skillsMeta });
  const skillIds = useMemo(() => new Set(skills.map((s) => s.id)), [skills]);

  // ── Targets: the docs repo and the code repos from .blubird/repos.json ──
  const docsTarget: Target | null = product ? { key: product.id, label: product.name, project_id: product.id, github_repo: product.github_repo } : null;
  const monorepo = ctx ? ctx.monorepo : true;
  const codeTargets: Target[] = useMemo(() => {
    if (!product) return [];
    if (!ctx || ctx.monorepo) return docsTarget ? [docsTarget] : [];
    return ctx.map
      .filter((e) => norm(e.abs_path) !== norm(product.path))
      .map((e) => {
        const proj =
          projects.find((p) => norm(p.path) === norm(e.abs_path)) ??
          (e.repo ? projects.find((p) => p.github_repo?.toLowerCase() === e.repo!.toLowerCase() && p.kind === "repo") : undefined);
        if (proj) return { key: proj.id, label: e.name, project_id: proj.id, github_repo: e.repo ?? proj.github_repo };
        return { key: e.abs_path, label: e.name, repo_path: e.exists ? e.abs_path : undefined, github_repo: e.repo, missing: !e.exists };
      });
  }, [ctx, product, projects]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedCode =
    codeTargets.find((t) => t.key === codeSel) ??
    codeTargets.find((t) => t.project_id === selectedProjectId) ??
    codeTargets.find((t) => !t.missing) ??
    null;

  // ── Inputs: remembered per product, with defaults from the PRDs, epics and board ──
  const valuesKey = `wb.flowvals.${productId || "none"}`;
  useEffect(() => setValues(loadJson(valuesKey, {})), [valuesKey]);
  const setValue = (k: string, v: string) =>
    setValues((prev) => {
      const next = { ...prev, [k]: v };
      // A new PRD picks its own epic.
      if (k === "prd") delete next.epic;
      saveJson(valuesKey, next);
      return next;
    });

  const prds = ctx?.prds ?? [];
  const epics = (epicsQ.data ?? []).filter((i) => i.state.toLowerCase() === "open");
  const defaultPrd = (prds.find((p) => p.status === "Approved") ?? prds[0])?.path ?? "";
  const prdPath = values.prd || defaultPrd;
  const prd = prds.find((p) => p.path === prdPath);
  const prdEpic = prd?.slug ? epics.find((e) => labelsOf(e).includes(`prd-${prd.slug}`)) : undefined;
  const epicNum = values.epic || (prdEpic ?? epics[0])?.number?.toString() || "";
  const epic = epics.find((e) => String(e.number) === epicNum.replace(/^#/, ""));
  const epicPrdLabel = epic ? labelsOf(epic).find((l) => l.startsWith("prd-")) : undefined;

  const eff: Record<string, string> = { ...values, prd: prdPath, epic: epicNum };

  const issueOptions: SearchableOption[] = useMemo(() => {
    const list = (issuesQ.data ?? [])
      .filter((i) => i.state.toLowerCase() === "open" && !labelsOf(i).includes("epic"))
      .sort((a, b) => {
        const inEpic = (i: GitHubIssue) => (epicPrdLabel && labelsOf(i).includes(epicPrdLabel) ? 0 : 1);
        const rank = (i: GitHubIssue) => STATUS_RANK[boardStatus(i)] ?? 4;
        return inEpic(a) - inEpic(b) || rank(a) - rank(b);
      });
    const opts = list.map((i) => ({
      value: String(i.number),
      label: `#${i.number} ${i.title}`,
      hint: [boardStatus(i), monorepo ? "" : i.github_repo.split("/")[1], labelsOf(i).includes("refined") ? "refined" : ""].filter(Boolean).join(" · "),
    }));
    return epic ? [{ value: String(epic.number), label: `Next Ready issue of epic #${epic.number}`, hint: epic.title }, ...opts] : opts;
  }, [issuesQ.data, epic, epicPrdLabel, monorepo]);

  const issueRepo = (n: string) => (issuesQ.data ?? []).concat(epicsQ.data ?? []).find((i) => String(i.number) === n.replace(/^#/, ""))?.github_repo;
  const prRepo = (n: string) => (prsQ.data ?? []).find((p) => String(p.number) === n.replace(/^#/, ""))?.github_repo;

  // ── Progress, per flow and product ──
  const doneKey = `wb.flow.${flowId}.${productId || "none"}`;
  useEffect(() => setDone(loadJson(doneKey, {})), [doneKey]);
  const toggleDone = (key: string) => {
    const next = { ...done, [key]: !done[key] };
    setDone(next);
    saveJson(doneKey, next);
  };
  const nextStepKey = flow.steps.map((s, i) => `${i}:${s.id}`).find((k) => !done[k]);

  const pickFlow = (id: string) => {
    setFlowId(id);
    saveJson("wb.flow.current", id);
    setMobileView("detail");
    setMsg(null);
  };

  const targetsFor = (step: FlowStep): Target[] => {
    if (step.where === "docs" || step.where === "anywhere") return docsTarget ? [docsTarget] : [];
    if (step.where === "each-code" || step.where === "each-dev") return codeTargets;
    // One code repo: the repo of the chosen issue or PR, else the one picked above.
    const names = placeholders(step.args).map((p) => p.name);
    const repo = names.includes("issue") ? issueRepo(eff.issue || "") : names.includes("pr") ? prRepo(eff.pr || "") : undefined;
    const byRepo = repo ? codeTargets.find((t) => t.github_repo?.toLowerCase() === repo.toLowerCase()) : undefined;
    const t = byRepo ?? selectedCode;
    return t ? [t] : [];
  };

  const launch = async (step: FlowStep, target: Target, key: string) => {
    if (!step.skill) return;
    setMsg(null);
    setLaunching(key);
    try {
      const args = fillArgs(step.args, eff);
      const issueNo = placeholders(step.args).some((p) => p.name === "issue") ? Number(eff.issue?.replace(/^#/, "")) : NaN;
      const short = args.split("\n")[0].slice(0, 70);
      await onLaunchRun({
        project_id: target.project_id ?? null,
        repo_path: target.project_id ? undefined : target.repo_path,
        skill_id: step.skill,
        prompt: args,
        engine: defaultEngine,
        permission_mode: defaultPermissionMode,
        title: `Flow ${flow.number} · /${step.skill} ${short}${args.length > short.length ? "…" : ""} · ${target.label}`,
        ...(Number.isFinite(issueNo) && target.github_repo ? { issue_number: issueNo, github_repo: target.github_repo } : {}),
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to launch" });
    } finally {
      setLaunching(null);
    }
  };

  const renderInput = (name: string, optional: boolean) => {
    const spec = INPUTS[name] ?? { label: name, kind: "line" as const, hint: name };
    const value = eff[name] ?? "";
    const label = (
      <span className="flex items-center gap-1.5">
        {spec.label}
        {optional && <span className="text-zinc-600">optional</span>}
      </span>
    );
    let field: React.ReactNode;
    switch (spec.kind) {
      case "text":
        field = (
          <div className="space-y-1">
            <VoiceTextarea
              value={value}
              onValueChange={(next) => setValue(name, next)}
              placeholder={spec.hint}
              rows={Math.min(10, Math.max(3, value.split("\n").length + 1))}
              className="w-full resize-y rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs leading-relaxed text-zinc-100 outline-none focus:border-indigo-500"
            />
            {value && (
              <div className="flex justify-end">
                <button onClick={() => setValue(name, "")} className="text-[10px] text-zinc-500 hover:text-zinc-300">
                  clear
                </button>
              </div>
            )}
          </div>
        );
        break;
      case "prd":
        field = (
          <PickField
            value={value}
            loading={ctxQ.isLoading}
            onChange={(v) => setValue("prd", v)}
            placeholder={spec.hint}
            options={prds.map((p) => ({
              value: p.path,
              label: p.title ? `${p.title}` : p.path,
              hint: [p.status, p.path].filter(Boolean).join(" · "),
            }))}
          />
        );
        break;
      case "epic":
        field = (
          <PickField
            value={value}
            loading={epicsQ.isLoading}
            onChange={(v) => setValue("epic", v)}
            placeholder={epicsQ.isError ? "epic number (GitHub unavailable)" : spec.hint}
            options={epics.map((e) => ({ value: String(e.number), label: `#${e.number} ${e.title.replace(/^Epic:\s*/i, "")}`, hint: boardStatus(e) }))}
          />
        );
        break;
      case "issue":
        field = (
          <PickField
            value={value}
            loading={issuesQ.isLoading}
            onChange={(v) => setValue("issue", v)}
            placeholder={issuesQ.isError ? "issue number (GitHub unavailable)" : "Pick an issue…"}
            options={issueOptions}
          />
        );
        break;
      case "pr":
        field = (
          <PickField
            value={value}
            loading={prsQ.isLoading}
            onChange={(v) => setValue("pr", v)}
            placeholder={prsQ.isError ? spec.hint : "Pick a pull request…"}
            options={(prsQ.data ?? []).map((p) => ({
              value: String(p.number),
              label: `#${p.number} ${p.title}`,
              hint: [p.isDraft ? "draft" : "", p.reviewDecision?.toLowerCase().replace(/_/g, " "), p.headRefName].filter(Boolean).join(" · "),
            }))}
          />
        );
        break;
      case "module":
        field = (
          <PickField
            value={value}
            onChange={(v) => setValue("module", v)}
            placeholder={spec.hint}
            options={[{ value: "", label: "All modules" }, ...(ctx?.modules ?? []).map((m) => ({ value: m, label: m }))]}
          />
        );
        break;
      case "repos":
        field = (
          <div className="flex flex-wrap gap-1">
            {(ctx?.map ?? []).map((e) => {
              const on = value.split(/\s+/).includes(e.name);
              return (
                <button
                  key={e.name}
                  onClick={() => {
                    const set = new Set(value.split(/\s+/).filter(Boolean));
                    on ? set.delete(e.name) : set.add(e.name);
                    setValue("repos", [...set].join(" "));
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] ${on ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200" : "border-zinc-700 text-zinc-400"}`}
                >
                  {e.name}
                </button>
              );
            })}
            <span className="self-center text-[10px] text-zinc-500">{value ? "" : "none picked = all repos"}</span>
          </div>
        );
        break;
      default:
        field = (
          <input
            value={value}
            onChange={(e) => setValue(name, e.target.value)}
            placeholder={spec.hint}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 text-xs text-zinc-100 outline-none focus:border-indigo-500 md:py-1"
          />
        );
    }
    return (
      <label key={name} className="block space-y-1 text-[11px] text-zinc-400">
        {label}
        {field}
      </label>
    );
  };

  const renderStep = (step: FlowStep, idx: string, depth = 0): React.ReactNode => {
    const key = `${idx}:${step.id}`;
    const missingSkill = step.skill && !skillIds.has(step.skill);
    const ph = placeholders(step.args);
    const missingInputs = ph.filter((p) => !p.optional && !eff[p.name]?.trim()).map((p) => INPUTS[p.name]?.label ?? p.name);
    const targets = step.skill ? targetsFor(step) : [];
    const isDone = Boolean(done[key]);
    const isNext = !depth && key === nextStepKey;
    const args = fillArgs(step.args, eff);
    const prdWarn =
      ph.some((p) => p.name === "prd") && step.skill === "blubird:create-tasks" && prd && prd.status && prd.status !== "Approved"
        ? `This PRD is ${prd.status}. Approve and merge its PR (H1) before breaking it into issues.`
        : "";

    return (
      <div key={key} className={`relative ${depth ? "" : "pl-7"}`}>
        {!depth && (
          <button onClick={() => toggleDone(key)} className="absolute -left-1 top-1.5 p-1 md:left-0 md:top-2.5 md:p-0" title={isDone ? "Mark not done" : "Mark done"}>
            {isDone ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <Circle className={`h-4 w-4 ${isNext ? "text-indigo-400" : "text-zinc-600"}`} />}
          </button>
        )}
        <div
          className={`rounded-xl border p-3 space-y-2.5 ${
            step.gate ? "border-amber-500/30 bg-amber-500/5" : isNext ? "border-indigo-500/40 bg-zinc-900/70" : "border-zinc-800 bg-zinc-900/50"
          } ${isDone ? "opacity-60" : ""}`}
        >
          <div className="flex flex-wrap items-start gap-2">
            {step.gate ? <Hand className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" /> : null}
            <div className="min-w-0 flex-1">
              <div className="text-sm text-zinc-100">
                {step.title}
                {isNext && <span className="ml-2 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">next</span>}
              </div>
              <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-[10px] text-zinc-500">
                {step.skill && <span className={missingSkill ? "text-rose-400" : "text-indigo-300"}>/{step.skill}</span>}
                {WHERE_LABEL[step.where] && <span>· {monorepo && step.where !== "human" && step.where !== "anywhere" ? "this repo" : WHERE_LABEL[step.where]}</span>}
                {step.gate && <span className="text-amber-300">· human gate {step.gate}</span>}
                {missingSkill && <span className="text-rose-400">· skill not installed</span>}
              </div>
            </div>
          </div>
          {step.note && (
            <div className="flex items-start gap-1.5 text-[11px] text-zinc-400">
              <Info className="mt-0.5 h-3 w-3 shrink-0" /> {step.note}
            </div>
          )}
          {ph.length > 0 && <div className="grid gap-2">{ph.map((p) => renderInput(p.name, p.optional))}</div>}
          {prdWarn && (
            <div className="flex items-start gap-1.5 text-[11px] text-amber-300">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {prdWarn}
            </div>
          )}
          {step.skill && (
            <>
              {args && !missingInputs.length && (
                <div className="max-h-16 overflow-hidden whitespace-pre-wrap break-words rounded-md bg-zinc-950/70 px-2 py-1 font-mono text-[10px] text-zinc-400">
                  /{step.skill} {args}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {targets.length === 0 && <span className="text-[11px] text-amber-300">Pick a product above.</span>}
                {targets.map((t) => {
                  const disabled = Boolean(missingSkill) || launching !== null || missingInputs.length > 0 || t.missing;
                  return (
                    <button
                      key={t.key}
                      disabled={disabled}
                      onClick={() => launch(step, t, `${key}:${t.key}`)}
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 md:min-h-0 md:px-2.5"
                      title={t.missing ? "Not cloned at its mapped path" : missingInputs.length ? `Fill in: ${missingInputs.join(", ")}` : `Run in ${t.label}`}
                    >
                      <Play className="h-3 w-3" />
                      {targets.length > 1 || step.where !== "docs" ? `Run in ${t.label}` : "Run"}
                      {t.missing && " (not cloned)"}
                    </button>
                  );
                })}
                {missingInputs.length > 0 && <span className="text-[10px] text-amber-300">needs: {missingInputs.join(", ")}</span>}
              </div>
            </>
          )}
          {step.choices && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1">
                {step.choices.map((c, ci) => (
                  <button
                    key={c.label}
                    onClick={() => setChoice((s) => ({ ...s, [key]: ci }))}
                    className={`inline-flex min-h-10 items-center gap-1 rounded-lg border px-3 py-1 text-xs md:min-h-0 md:px-2.5 ${
                      (choice[key] ?? 0) === ci
                        ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                        : "border-zinc-700 bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <GitBranch className="h-3 w-3" /> {c.label}
                  </button>
                ))}
              </div>
              <div className="space-y-2 border-l border-zinc-800 pl-3">
                {step.choices[choice[key] ?? 0].steps.map((s, si) => renderStep(s, `${key}.${choice[key] ?? 0}.${si}`, depth + 1))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const installed = meta.data?.blubird_version;
  const productOptions: SearchableOption[] = [
    ...docsProjects.map((p) => ({ value: p.id, label: p.name, hint: "product · " + (p.github_repo || p.path) })),
    ...projects
      .filter((p) => p.kind === "repo" && productOf(p) === p.id)
      .map((p) => ({ value: p.id, label: p.name, hint: "repo, no map · " + (p.github_repo || p.path) })),
  ];
  const multiCode = !monorepo && codeTargets.length > 1;

  return (
    <div className="flex h-full flex-col md:flex-row overflow-hidden">
      <div className={`${mobileView === "list" ? "block" : "hidden"} md:block w-full md:w-64 flex-1 md:flex-none shrink-0 overflow-y-auto md:border-r border-zinc-800 bg-zinc-950/40 p-2 space-y-1`}>
        <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <Route className="h-3.5 w-3.5" /> Playbook flows
        </div>
        {FLOWS.map((f) => (
          <button
            key={f.id}
            onClick={() => pickFlow(f.id)}
            className={`min-h-11 w-full rounded-lg px-2.5 py-1.5 text-left text-sm md:min-h-0 md:text-xs ${
              f.id === flowId ? "bg-indigo-500/15 text-indigo-200" : "text-zinc-300 hover:bg-zinc-900"
            }`}
          >
            <span className="mr-1.5 font-mono text-zinc-500">{f.number}</span>
            {f.title}
          </button>
        ))}
      </div>

      <div className={`${mobileView === "detail" ? "block" : "hidden"} md:block flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 md:p-6 space-y-4`}>
        <button
          onClick={() => setMobileView("list")}
          className="-ml-1 inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs text-zinc-300 hover:bg-zinc-900 md:hidden"
        >
          <ChevronLeft className="h-4 w-4" /> Back
        </button>
        <div>
          <h1 className="text-base font-semibold text-zinc-100">
            Flow {flow.number}: {flow.title}
          </h1>
          <p className="text-xs text-zinc-400">{flow.when}</p>
          {installed && installed !== PLAYBOOK_VERSION && (
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" />
              These flows follow PLAYBOOK {PLAYBOOK_VERSION}; blubird {installed} is installed. Check {meta.data?.playbook_path || "PLAYBOOK.md"} for changes.
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-[11px] text-zinc-400">
              <span>Product</span>
              <SearchableSelect
                value={productId}
                onChange={(v) => v && onSelectProjectId(v)}
                size="sm"
                className="w-full"
                placeholder="Pick a product…"
                options={productOptions}
              />
            </label>
            {multiCode && (
              <label className="space-y-1 text-[11px] text-zinc-400">
                <span>Code repo (when no issue or PR picks it)</span>
                <SearchableSelect
                  value={selectedCode?.key || ""}
                  onChange={setCodeSel}
                  size="sm"
                  className="w-full"
                  options={codeTargets.map((t) => ({ value: t.key, label: t.label, hint: t.missing ? "not cloned" : t.github_repo || "" }))}
                />
              </label>
            )}
          </div>
          {product && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
              {monorepo ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-0.5">
                  <Boxes className="h-3 w-3" /> Monorepo: every step runs in {product.name}
                  {ctx && !ctx.map.length && " (no .blubird/repos.json yet; the first skill offers to write it)"}
                </span>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-0.5">
                    <FolderGit2 className="h-3 w-3" /> docs: {product.name}
                  </span>
                  {codeTargets.map((t) => (
                    <span key={t.key} className={`rounded-md px-2 py-0.5 ${t.missing ? "bg-rose-500/10 text-rose-300" : "bg-zinc-800"}`} title={t.missing ? "Clone it at its mapped path" : t.github_repo || ""}>
                      {t.label}
                      {t.missing && " · not cloned"}
                    </span>
                  ))}
                </>
              )}
              <button
                onClick={() => {
                  ctxQ.refetch();
                  if (wantIssues) epicsQ.refetch();
                  if (needs("issue")) issuesQ.refetch();
                  if (needs("pr")) prsQ.refetch();
                }}
                className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                title="Reload PRDs, epics, issues and PRs"
              >
                <RefreshCw className={`h-3 w-3 ${ctxQ.isFetching || epicsQ.isFetching || issuesQ.isFetching || prsQ.isFetching ? "animate-spin" : ""}`} /> refresh
              </button>
            </div>
          )}
          {(epicsQ.isError || issuesQ.isError || prsQ.isError) && (
            <div className="text-[11px] text-amber-300">GitHub lists unavailable (gh login?): type numbers by hand.</div>
          )}
        </div>

        {msg && <div className={`text-xs ${msg.ok ? "text-emerald-300" : "text-rose-400"}`}>{msg.text}</div>}

        <div className="space-y-2.5">{flow.steps.map((s, i) => renderStep(s, String(i)))}</div>

        <p className="text-[11px] text-zinc-500">
          Inputs are remembered per product and shared across steps: the PRD picks its epic, an issue or PR picks its repo. Agents never merge; a human
          does. Board: Backlog → Ready → In progress → In review → Done.
        </p>
      </div>
    </div>
  );
}

// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Boxes,
  ChevronDown,
  ChevronRight,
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
import { FLOWS, GATE_HELP, INPUTS, PLAYBOOK_VERSION, fillArgs, placeholders, type Flow, type FlowStep } from "../flows";
import { BlubirdPluginUpdate } from "../components/BlubirdPluginUpdate";
import SearchableSelect, { type SearchableOption } from "../components/SearchableSelect";
import { VoiceTextarea } from "../components/DictationControls";
import { AppLink } from "../components/ui/AppLink";
import { DetailNotFound, ListDetail } from "../components/ui/ListDetail";
import { IconButton } from "../components/ui/IconButton";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { ProjectLabel } from "../components/ui/ProjectScope";
import { Tooltip } from "../components/ui/Tooltip";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useMediaQuery } from "../lib/useMediaQuery";
import { closeView, useUrlParam } from "../lib/urlState";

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

/** What each repo-scope label means, for its tooltip. */
const WHERE_HELP: Record<string, string> = {
  docs: "Runs in the product's Documentation Repo.",
  code: "Runs in one code repo: the one of the chosen issue or PR, else the one picked above.",
  "each-code": "Runs once per code repo listed in .blubird/repos.json.",
  "each-dev": "Every developer runs it on their own machine, in each repo.",
  human: "A person does this; nothing is launched.",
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
  invalid,
}: {
  value: string;
  options: SearchableOption[];
  placeholder: string;
  loading?: boolean;
  onChange: (v: string) => void;
  invalid?: boolean;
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
          aria-invalid={invalid || undefined}
          className={`control w-full rounded-lg border bg-surface px-2 text-caption text-fg outline-none focus:border-accent ${invalid ? "border-danger" : "border-line"}`}
        />
      ) : (
        <SearchableSelect
          value={value}
          onChange={onChange}
          size="sm"
          className={`w-full ${invalid ? "rounded-lg ring-1 ring-danger" : ""}`}
          placeholder={loading ? "Loading…" : placeholder}
          options={options}
        />
      )}
      {options.length > 0 && (
        <IconButton
          label={typing ? "Pick from the list" : "Type it instead"}
          onClick={() => {
            if (typing) onChange("");
            setManual(!typing);
          }}
        >
          {typing ? <List className="h-3.5 w-3.5" aria-hidden /> : <Keyboard className="h-3.5 w-3.5" aria-hidden />}
        </IconButton>
      )}
    </div>
  );
}

export function FlowsPage({ projects, selectedProjectId, skills, defaultEngine, defaultPermissionMode }: FlowsPageProps) {
  // The URL is the selection: `flow=<number>`. A bare URL at 1024px+ picks the last used flow.
  const [flowParam, setFlowParam] = useUrlParam("flow");
  const wide = useMediaQuery("(min-width: 1024px)");
  const found = FLOWS.find((f) => String(f.number) === flowParam);
  const notFound = Boolean(flowParam) && !found;
  const flow = found ?? FLOWS[2];
  const flowId = flow.id;
  useEffect(() => {
    if (flowParam || !wide) return;
    const last = FLOWS.find((f) => f.id === loadJson<string>("wb.flow.current", FLOWS[2].id)) ?? FLOWS[2];
    setFlowParam(String(last.number), { push: false });
  }, [flowParam, wide, setFlowParam]);
  useEffect(() => {
    if (found) saveJson("wb.flow.current", found.id);
  }, [found]);

  const [choice, setChoice] = useState<Record<string, number>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [codeSel, setCodeSel] = useState("");
  const [launching, setLaunching] = useState<string | null>(null);
  /** Step keys where the user pressed Run with a required input still empty. */
  const [tried, setTried] = useState<Record<string, boolean>>({});
  const launchAgent = useAgentLaunch();
  const qc = useQueryClient();

  const inputs = found ? flowInputs(found) : [];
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
  /** Values the page filled in itself (defaultPrd, the PRD's epic, the first epic). */
  const autoPicked = (name: string) => (name === "prd" ? !values.prd && Boolean(prdPath) : name === "epic" ? !values.epic && Boolean(epicNum) : false);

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
    setLaunching(key);
    try {
      const args = fillArgs(step.args, eff);
      const issueNo = placeholders(step.args).some((p) => p.name === "issue") ? Number(eff.issue?.replace(/^#/, "")) : NaN;
      const short = args.split("\n")[0].slice(0, 70);
      const title = `Flow ${flow.number} · /${step.skill} ${short}${args.length > short.length ? "…" : ""} · ${target.label}`;
      const skill = step.skill;
      // Errors surface in the hook's toast (or the confirm dialog) with Retry.
      await launchAgent({
        title,
        skillOrPrompt: `/${skill}`,
        args,
        repo: target.label,
        engine: defaultEngine,
        mode: defaultPermissionMode,
        start: async (override) => {
          const run = await api.createRun({
            project_id: target.project_id ?? null,
            repo_path: target.project_id ? undefined : target.repo_path,
            skill_id: skill,
            prompt: args,
            engine: override ? override.engine : defaultEngine,
            ...(override?.model ? { model: override.model } : {}),
            permission_mode: defaultPermissionMode,
            title,
            ...(Number.isFinite(issueNo) && target.github_repo ? { issue_number: issueNo, github_repo: target.github_repo } : {}),
          });
          await qc.invalidateQueries({ queryKey: ["runs"] });
          return run;
        },
      });
    } finally {
      setLaunching(null);
    }
  };

  const renderInput = (name: string, optional: boolean, invalid: boolean) => {
    const spec = INPUTS[name] ?? { label: name, kind: "line" as const, hint: name };
    const value = eff[name] ?? "";
    const label = (
      <span className="flex items-center gap-1.5">
        {spec.label}
        {optional && <span className="text-fg-muted">optional</span>}
        {autoPicked(name) && <span className="rounded bg-raised px-1.5 py-0.5 text-fg-muted">auto-picked</span>}
        {invalid && <span className="text-danger">{spec.label} is required</span>}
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
              aria-invalid={invalid || undefined}
              className={`w-full resize-y rounded-lg border bg-surface px-2.5 py-2 text-caption leading-relaxed text-fg outline-none focus:border-accent ${invalid ? "border-danger" : "border-line"}`}
            />
            {value && (
              <div className="flex justify-end">
                <button type="button" onClick={() => setValue(name, "")} className="text-caption text-fg-muted hover:text-fg">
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
            invalid={invalid}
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
            invalid={invalid}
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
            invalid={invalid}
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
            invalid={invalid}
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
            invalid={invalid}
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
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    const set = new Set(value.split(/\s+/).filter(Boolean));
                    on ? set.delete(e.name) : set.add(e.name);
                    setValue("repos", [...set].join(" "));
                  }}
                  className={`control rounded-md border px-2 text-caption ${on ? "border-accent/50 bg-accent/15 text-accent" : "border-line text-fg-muted"}`}
                >
                  {e.name}
                </button>
              );
            })}
            <span className="self-center text-caption text-fg-muted">{value ? "" : "none picked = all repos"}</span>
          </div>
        );
        break;
      default:
        field = (
          <input
            value={value}
            onChange={(e) => setValue(name, e.target.value)}
            placeholder={spec.hint}
            aria-invalid={invalid || undefined}
            className={`control w-full rounded-lg border bg-surface px-2 text-caption text-fg outline-none focus:border-accent ${invalid ? "border-danger" : "border-line"}`}
          />
        );
    }
    return (
      <label key={name} className="block space-y-1 text-caption text-fg-muted">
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

    const Title = depth ? "h3" : "h2";
    return (
      <div key={key} className="relative">
        <div
          className={`rounded-xl border p-3 space-y-2.5 ${
            step.gate ? "border-warning/30 bg-warning/5" : isNext ? "border-accent/40 bg-raised" : "border-line bg-raised"
          } ${isDone ? "opacity-60" : ""}`}
        >
          <div className="flex flex-wrap items-start gap-2">
            {!depth && (
              <label className="hit-target -m-1 inline-flex cursor-pointer items-center justify-center">
                <input
                  type="checkbox"
                  checked={isDone}
                  onChange={() => toggleDone(key)}
                  aria-label={`Mark done: ${step.title}`}
                  className="h-4 w-4 cursor-pointer accent-accent"
                />
              </label>
            )}
            {step.gate ? <Hand className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden /> : null}
            <div className="min-w-0 flex-1">
              <Title className="text-body font-normal text-fg">
                {step.title}
                {isNext && <span className="ml-2 rounded bg-accent/20 px-1.5 py-0.5 text-caption text-fg">next</span>}
              </Title>
              <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-caption text-fg-muted">
                {step.skill && <span className={missingSkill ? "text-danger" : "text-accent"}>/{step.skill}</span>}
                {WHERE_LABEL[step.where] && (
                  <Tooltip content={WHERE_HELP[step.where] ?? WHERE_LABEL[step.where]}>
                    <span tabIndex={0}>· {monorepo && step.where !== "human" && step.where !== "anywhere" ? "this repo" : WHERE_LABEL[step.where]}</span>
                  </Tooltip>
                )}
                {step.gate && (
                  <Tooltip content={GATE_HELP[step.gate] ?? step.gate}>
                    <span tabIndex={0} className="text-warning">
                      · human gate {step.gate}
                    </span>
                  </Tooltip>
                )}
                {missingSkill && <span className="text-danger">· skill not installed</span>}
              </div>
            </div>
          </div>
          {step.note && (
            <div className="flex items-start gap-1.5 text-caption text-fg-muted">
              <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> {step.note}
            </div>
          )}
          {ph.length > 0 && <div className="grid gap-2">{ph.map((p) => renderInput(p.name, p.optional, Boolean(tried[key]) && !p.optional && !eff[p.name]?.trim()))}</div>}
          {prdWarn && (
            <div className="flex items-start gap-1.5 text-caption text-warning">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> {prdWarn}
            </div>
          )}
          {step.skill && (
            <>
              {args && !missingInputs.length && (
                <div className="max-h-16 overflow-hidden whitespace-pre-wrap break-words rounded-md bg-surface px-2 py-1 font-mono text-caption text-fg-muted">
                  /{step.skill} {args}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {targets.length === 0 && <span className="text-caption text-warning">Pick a product above.</span>}
                {targets.map((t) => {
                  const disabled = Boolean(missingSkill) || launching !== null || t.missing;
                  return (
                    <span key={t.key} className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => (missingInputs.length ? setTried((s) => ({ ...s, [key]: true })) : launch(step, t, `${key}:${t.key}`))}
                        className="control inline-flex items-center gap-1 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-40"
                        title={t.missing ? "Not cloned at its mapped path" : missingInputs.length ? `Fill in: ${missingInputs.join(", ")}` : `Run in ${t.label}`}
                      >
                        <Play className="h-3 w-3" aria-hidden />
                        {targets.length > 1 || step.where !== "docs" ? `Run in ${t.label}` : "Run"}
                        {t.missing && " (not cloned)"}
                      </button>
                      <PermissionModeChip mode={defaultPermissionMode} />
                    </span>
                  );
                })}
                {missingInputs.length > 0 && <span className={`text-caption ${tried[key] ? "text-danger" : "text-warning"}`}>needs: {missingInputs.join(", ")}</span>}
              </div>
            </>
          )}
          {step.choices && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1">
                {step.choices.map((c, ci) => (
                  <button
                    key={c.label}
                    type="button"
                    aria-pressed={(choice[key] ?? 0) === ci}
                    onClick={() => setChoice((s) => ({ ...s, [key]: ci }))}
                    className={`control inline-flex items-center gap-1 rounded-lg border px-3 text-caption ${
                      (choice[key] ?? 0) === ci
                        ? "border-accent/50 bg-accent/15 text-accent"
                        : "border-line bg-raised text-fg-muted hover:text-fg"
                    }`}
                  >
                    <GitBranch className="h-3 w-3" aria-hidden /> {c.label}
                  </button>
                ))}
              </div>
              <div className="space-y-2 border-l border-line pl-3">
                {step.choices[choice[key] ?? 0].steps.map((s, si) => renderStep(s, `${key}.${choice[key] ?? 0}.${si}`, depth + 1))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const installed = meta.data?.blubird_version;
  const multiCode = !monorepo && codeTargets.length > 1;
  const [glossaryOpen, setGlossaryOpen] = useState(false);

  const list = (
    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
      {!flowParam && <PageHeader title="Flows" hideTitle />}
      <div className="flex items-center gap-1.5 px-2 py-1 text-caption font-semibold text-fg-muted">
        <Route className="h-3.5 w-3.5" aria-hidden /> Playbook flows
      </div>
      {FLOWS.map((f) => (
        <AppLink
          key={f.id}
          tab="flows"
          params={{ flow: String(f.number) }}
          aria-current={found?.id === f.id ? "page" : undefined}
          className={`hit-target flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-body ${
            found?.id === f.id ? "bg-accent/15 text-accent" : "text-fg hover:bg-line"
          }`}
        >
          <span className="mr-2 inline-block w-5 text-right tabular-nums text-fg-muted">{f.number}</span>
          {f.title}
        </AppLink>
      ))}
    </div>
  );

  const detail = notFound ? (
    <>
      <PageHeader title="Flows" hideTitle />
      <DetailNotFound what="Flow" id={flowParam ?? ""} onBack={() => closeView("flow")} />
    </>
  ) : !found ? null : (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4 lg:p-6">
      <div>
        <PageHeader title={`Flow ${flow.number}: ${flow.title}`} subtitle={flow.when} />
        <div className="mt-2">
          <button
            type="button"
            aria-expanded={glossaryOpen}
            onClick={() => setGlossaryOpen((v) => !v)}
            className="hit-target inline-flex items-center gap-1 rounded-md px-1 text-caption text-accent hover:underline"
          >
            {glossaryOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
            What do the gates mean?
          </button>
          {glossaryOpen && (
            <dl className="mt-1 space-y-1 rounded-lg border border-line bg-raised p-3 text-caption text-fg-muted">
              {Object.entries(GATE_HELP).map(([gate, help]) => (
                <div key={gate} className="flex flex-wrap gap-x-2">
                  <dt className="font-mono text-warning">{gate}</dt>
                  <dd className="min-w-0 flex-1">{help}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        {installed && installed !== PLAYBOOK_VERSION && (
          <div className="mt-2 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-1.5 text-caption text-warning">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            These flows follow PLAYBOOK {PLAYBOOK_VERSION}; blubird {installed} is installed. Check {meta.data?.playbook_path || "PLAYBOOK.md"} for changes.
          </div>
        )}
        <BlubirdPluginUpdate onlyOutdated className="mt-2" />
      </div>

      <div className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1 text-caption text-fg-muted">
            <ProjectLabel />
            <div>Product: {product?.name ?? "none"}</div>
          </div>
          {multiCode && (
            <label className="space-y-1 text-caption text-fg-muted">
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
          <div className="flex flex-wrap items-center gap-1.5 text-caption text-fg-muted">
            {monorepo ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-raised px-2 py-0.5">
                <Boxes className="h-3 w-3" aria-hidden /> Monorepo: every step runs in {product.name}
                {ctx && !ctx.map.length && " (no .blubird/repos.json yet; the first skill offers to write it)"}
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1 rounded-md bg-raised px-2 py-0.5">
                  <FolderGit2 className="h-3 w-3" aria-hidden /> docs: {product.name}
                </span>
                {codeTargets.map((t) => (
                  <span key={t.key} className={`rounded-md px-2 py-0.5 ${t.missing ? "bg-danger/10 text-danger" : "bg-raised"}`} title={t.missing ? "Clone it at its mapped path" : t.github_repo || ""}>
                    {t.label}
                    {t.missing && " · not cloned"}
                  </span>
                ))}
              </>
            )}
            <IconButton
              label="Reload PRDs, epics, issues and PRs"
              className="ml-auto"
              onClick={() => {
                ctxQ.refetch();
                if (wantIssues) epicsQ.refetch();
                if (needs("issue")) issuesQ.refetch();
                if (needs("pr")) prsQ.refetch();
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${ctxQ.isFetching || epicsQ.isFetching || issuesQ.isFetching || prsQ.isFetching ? "animate-spin" : ""}`} aria-hidden />
            </IconButton>
          </div>
        )}
        {(epicsQ.isError || issuesQ.isError || prsQ.isError) && (
          <div className="text-caption text-warning">GitHub lists unavailable (gh login?): type numbers by hand.</div>
        )}
      </div>

      <div className="space-y-2.5">{flow.steps.map((s, i) => renderStep(s, String(i)))}</div>

      <p className="text-caption text-fg-muted">
        Inputs are remembered per product and shared across steps: the PRD picks its epic, an issue or PR picks its repo. Agents never merge; a human
        does. Board: Backlog → Ready → In progress → In review → Done.
      </p>
    </div>
  );

  return (
    <ListDetail
      list={list}
      detail={detail}
      hasSelection={Boolean(flowParam)}
      onBack={() => closeView("flow")}
      listLabel="flows"
      collapsible={{ key: "flows" }}
      listWidth={256}
    />
  );
}

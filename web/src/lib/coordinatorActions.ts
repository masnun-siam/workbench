import type {
  AgentInfo,
  CoordinatorIssue,
  CoordinatorIssueAction,
  CoordinatorRunConfig,
  CoordinatorSettingsPatch,
} from "../types";

/** Sent for a role that follows the coordinator's agent. */
export const SAME_AGENT = "same";

/** Only Claude accounts run the coordinator, pr-grind and refine sessions. */
export const isClaudeAgent = (id: string) => id === "claude" || id.startsWith("claude:");

/** The agents a role can pick. `engines`: what the installed skill can run implement sessions with. */
export function roleAgents(agents: AgentInfo[], engines: string[], role: "parent" | "implement" | "grind" | "refine"): AgentInfo[] {
  return agents.filter((a) => engines.includes(a.id) && (role === "implement" || isClaudeAgent(a.id)));
}

export const ISSUE_ACTION_LABELS: Record<CoordinatorIssueAction, string> = {
  relaunch: "Relaunch",
  leave: "Leave it",
  "grind-relaunch": "Grind again",
  "refine-relaunch": "Refine again",
  "merge-anyway": "Merge anyway",
  "merge-retry": "Retry merge",
  "merge-gate": "Change gate",
  "merge-leave": "Merge by hand",
};

/** The owner decisions coordinator.sh accepts for an issue in its current state. */
export function issueActions(i: CoordinatorIssue): CoordinatorIssueAction[] {
  if (i.status === "stopped_hold") return ["relaunch", "leave"];
  if (i.status === "stopped") return ["relaunch"];
  if (i.status === "grind_hold") return i.pr ? ["grind-relaunch", "merge-anyway", "leave"] : ["leave"];
  const prOpen = !!i.pr && !i.pr_info?.merged && i.pr_info?.state !== "CLOSED";
  if (!prOpen || !["waiting", "waiting_nowindow", "merge_pending"].includes(i.status ?? "")) return [];
  const out: CoordinatorIssueAction[] = [];
  if (i.merge_failed) out.push("merge-retry");
  // A failed grind the owner left has no pane: it can be driven again.
  if (i.grind_left && i.status === "waiting_nowindow") out.push("grind-relaunch");
  out.push("merge-gate");
  if (!i.merge_anyway) out.push("merge-anyway");
  if (!i.no_automerge) out.push("merge-leave");
  return out;
}

/** How an issue is shown and named to the daemon: a product run needs the repo name too. */
export const issueLabel = (i: { tag?: string; number: string }) => `${i.tag ?? ""}#${i.number}`;
export const issueRef = (i: { tag?: string; number: string }) => (i.tag ? issueLabel(i) : i.number);

/** Most parallel sessions the daemon accepts. */
export const MAX_SESSIONS = 20;
export const validSessions = (n: number, min: number) => Number.isInteger(n) && n >= min && n <= MAX_SESSIONS;

/** The settings form's values, as the selects hold them. */
export interface RunSettingsForm {
  max: number;
  grind: string;
  auto_merge: string;
  push_queue: string;
  refine: boolean;
  destination: string;
  note: string;
  parent_engine: string;
  implement_engine: string;
  engine_model: string;
  grind_engine: string;
  refine_engine: string;
}

export function settingsForm(config: CoordinatorRunConfig, max: number | null | undefined): RunSettingsForm {
  const own = (role: string, agent: string | null | undefined) =>
    config.own_engines?.includes(role) && agent ? agent : SAME_AGENT;
  return {
    max: max ?? 3,
    grind: config.grind ? config.grind_mode || "simple" : "off",
    auto_merge: config.auto_merge ? config.merge_gate || "both" : "off",
    push_queue: config.push_queue ? (config.round_robin ? "rr" : "on") : "off",
    refine: !!config.refine,
    destination: config.destination ?? "",
    note: config.note ?? "",
    parent_engine: config.parent_engine || "claude",
    implement_engine: own("implement", config.implement_engine),
    engine_model: config.implement_model ?? "",
    grind_engine: own("grind", config.grind_engine),
    refine_engine: own("refine", config.refine_engine),
  };
}

/** Only what changed; null when nothing did. A model travels with its agent, which the skill sets together. */
export function settingsPatch(before: RunSettingsForm, after: RunSettingsForm): CoordinatorSettingsPatch | null {
  const patch: Record<string, unknown> = {};
  for (const k of Object.keys(after) as (keyof RunSettingsForm)[]) {
    if (k === "engine_model" || k === "implement_engine") continue;
    if (after[k] !== before[k]) patch[k] = after[k];
  }
  const model = after.engine_model.trim();
  if (after.implement_engine !== before.implement_engine || model !== before.engine_model) {
    // Following the coordinator means its default model: naming a model needs a named agent.
    const agent = after.implement_engine === SAME_AGENT && model ? after.parent_engine : after.implement_engine;
    patch.implement_engine = agent;
    if (agent !== SAME_AGENT) patch.engine_model = model;
  }
  return Object.keys(patch).length ? (patch as CoordinatorSettingsPatch) : null;
}

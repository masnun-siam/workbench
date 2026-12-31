import { describe, expect, it } from "vitest";
import type { AgentInfo, CoordinatorIssue, CoordinatorRunConfig } from "../types";
import { issueActions, roleAgents, SAME_AGENT, settingsForm, settingsPatch } from "./coordinatorActions";

const issue = (p: Partial<CoordinatorIssue>) => ({ number: "1", tag: "", merge_anyway: false, no_automerge: false, ...p }) as CoordinatorIssue;
const agent = (id: string) => ({ id, label: id }) as AgentInfo;

describe("issueActions", () => {
  it("offers only what the skill accepts in each state", () => {
    expect(issueActions(issue({ status: "running", pr: 4 }))).toEqual([]);
    expect(issueActions(issue({ status: "stopped_hold" }))).toEqual(["relaunch", "leave"]);
    expect(issueActions(issue({ status: "grind_hold", pr: 4 }))).toEqual(["grind-relaunch", "merge-anyway", "leave"]);
    expect(issueActions(issue({ status: "waiting", pr: 4 }))).toEqual(["merge-gate", "merge-anyway", "merge-leave"]);
    expect(issueActions(issue({ status: "waiting", pr: 4, merge_failed: "abc" }))[0]).toBe("merge-retry");
    expect(issueActions(issue({ status: "waiting_nowindow", pr: 4, grind_left: 1, no_automerge: true }))).toEqual([
      "grind-relaunch",
      "merge-gate",
      "merge-anyway",
    ]);
    expect(issueActions(issue({ status: "waiting", pr: 4, pr_info: { merged: true } }))).toEqual([]);
  });
});

describe("roleAgents", () => {
  it("keeps qwen to implement and hides agents the skill cannot run", () => {
    const agents = ["claude", "agy", "qwen", "claude:box"].map(agent);
    const engines = ["claude", "qwen", "claude:box"];
    expect(roleAgents(agents, engines, "implement").map((a) => a.id)).toEqual(["claude", "qwen", "claude:box"]);
    expect(roleAgents(agents, engines, "grind").map((a) => a.id)).toEqual(["claude", "claude:box"]);
  });
});

describe("settingsPatch", () => {
  const config = {
    auto_merge: false,
    grind: true,
    grind_mode: "full",
    push_queue: false,
    round_robin: false,
    parent_engine: "claude:box",
    implement_engine: "claude:box",
    grind_engine: "claude",
    refine_engine: "claude:box",
    own_engines: ["grind"],
  } as CoordinatorRunConfig;
  const before = settingsForm(config, 3);

  it("shows inherited roles as following the coordinator", () => {
    expect([before.implement_engine, before.grind_engine, before.refine_engine]).toEqual([SAME_AGENT, "claude", SAME_AGENT]);
  });
  it("sends only changes", () => {
    expect(settingsPatch(before, { ...before })).toBeNull();
    expect(settingsPatch(before, { ...before, max: 0, note: "no Docker" })).toEqual({ max: 0, note: "no Docker" });
  });
  it("sends the model with its agent", () => {
    expect(settingsPatch(before, { ...before, engine_model: "opus" })).toEqual({ implement_engine: "claude:box", engine_model: "opus" });
    expect(settingsPatch(before, { ...before, implement_engine: "qwen" })).toEqual({ implement_engine: "qwen", engine_model: "" });
    const own = { ...before, implement_engine: "qwen", engine_model: "m" };
    expect(settingsPatch(own, { ...own, implement_engine: SAME_AGENT, engine_model: "" })).toEqual({ implement_engine: SAME_AGENT });
  });
});

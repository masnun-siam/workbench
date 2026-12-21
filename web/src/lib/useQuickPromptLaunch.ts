import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { loadEngine, loadModel } from "../components/FrontdoorModel";
import { composeSkillPrompt } from "../components/SkillPromptInput";
import type { Engine, PermissionMode, PinnedAction, ProjectRecord, SkillSummary } from "../types";
import { choiceFields } from "./agents";
import { useAgentLaunch } from "./agentLaunch";
import { mentionedFiles, mentionsFrontdoor, openFrontdoorChat } from "./mentions";
import {
  buildPromptBodyWithContext,
  saveRecentPrompt,
  type PagePromptContext,
} from "./quickPromptDraft";

export interface QuickPromptLaunchInput {
  prompt: string;
  skill: SkillSummary | null;
  projectId: string | null;
  homeDir: boolean;
  /** Machine id; omitted = the project default. */
  host?: string;
  engine: Engine;
  model?: string;
  effort?: string;
  permissionMode: PermissionMode;
  context?: PagePromptContext | null;
  attachContext?: boolean;
}

export interface QuickPromptLaunchResult {
  ok: boolean;
  target: "frontdoor" | "agent" | "cancelled";
}

/**
 * Shared launch flow for the Home prompt box and the global Spotlight quick-prompt popup.
 * Routes `@frontdoor` mentions to Frontdoor chat; everything else goes through `useAgentLaunch`
 * and `api.createRun`.
 */
export function useQuickPromptLaunch(projects: ProjectRecord[]) {
  const qc = useQueryClient();
  const launch = useAgentLaunch();
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState("");

  const launchPrompt = useCallback(
    async (input: QuickPromptLaunchInput): Promise<QuickPromptLaunchResult> => {
      const body = buildPromptBodyWithContext(
        input.prompt,
        input.context ?? null,
        Boolean(input.attachContext),
      );
      const composedPrompt = composeSkillPrompt(input.skill, body);
      if (!composedPrompt || launching) {
        return { ok: false, target: "cancelled" };
      }

      setLaunching(true);
      setLaunchError("");

      const effectiveProjectId = input.homeDir ? null : input.projectId || null;
      const toFrontdoor = mentionsFrontdoor(composedPrompt);

      if (toFrontdoor) {
        try {
          const { chat } = await api.frontdoorMention({
            message: composedPrompt,
            project_id: effectiveProjectId,
            files: mentionedFiles(composedPrompt),
            engine: loadEngine(),
            model: loadModel(),
          });
          openFrontdoorChat(chat.id);
          saveRecentPrompt({
            prompt: input.prompt.trim(),
            skill: input.skill,
            label:
              input.skill?.command ??
              (input.prompt.trim().length > 56
                ? `${input.prompt.trim().slice(0, 56)}…`
                : input.prompt.trim()),
            projectId: effectiveProjectId,
            homeDir: input.homeDir,
          });
          return { ok: true, target: "frontdoor" };
        } catch (e) {
          setLaunchError(e instanceof Error ? e.message : "Failed to reach frontdoor");
          return { ok: false, target: "frontdoor" };
        } finally {
          setLaunching(false);
        }
      }

      try {
        const repoName = input.homeDir
          ? "Home directory"
          : projects.find((p) => p.id === effectiveProjectId)?.name;
        const baseLabel = input.prompt.trim() || composedPrompt;
        const title =
          input.skill?.command ??
          (baseLabel.length > 48 ? `${baseLabel.slice(0, 48)}…` : baseLabel);

        const run = await launch({
          title,
          mode: input.permissionMode,
          skillOrPrompt: composedPrompt,
          repo: repoName,
          engine: input.engine,
          start: async (override) => {
            try {
              const created = await api.createRun({
                project_id: effectiveProjectId,
                prompt: composedPrompt,
                engine: override ? override.engine : input.engine,
                ...(override
                  ? override.model
                    ? { model: override.model }
                    : {}
                  : { ...(input.model ? { model: input.model } : {}), ...(input.effort ? { effort: input.effort } : {}) }),
                permission_mode: input.permissionMode,
                ...(input.host && !input.homeDir ? { host: input.host } : {}),
              });
              await qc.invalidateQueries({ queryKey: ["runs"] });
              return created;
            } catch (e) {
              setLaunchError(e instanceof Error ? e.message : "Failed to launch run");
              throw e;
            }
          },
        });

        if (run) {
          setLaunchError("");
          saveRecentPrompt({
            prompt: input.prompt.trim(),
            skill: input.skill,
            label:
              input.skill?.command
                ? input.prompt.trim()
                  ? `${input.skill.command} ${input.prompt.trim()}`
                  : input.skill.command
                : baseLabel.length > 56
                  ? `${baseLabel.slice(0, 56)}…`
                  : baseLabel,
            projectId: effectiveProjectId,
            homeDir: input.homeDir,
          });
          return { ok: true, target: "agent" };
        }
        return { ok: false, target: "cancelled" };
      } finally {
        setLaunching(false);
      }
    },
    [launch, launching, projects, qc],
  );

  return {
    launching,
    launchError,
    setLaunchError,
    launchPrompt,
  };
}

/** Starts a pinned action (skill + defaults) the same way from the composer and the palette. */
export function useLaunchPinnedAction(projects: ProjectRecord[]) {
  const qc = useQueryClient();
  const launch = useAgentLaunch();
  return useCallback(
    async (act: PinnedAction) => {
      const repoName = projects.find((p) => p.id === act.project_id)?.name;
      return launch({
        title: act.title,
        mode: act.permission_mode,
        skillOrPrompt: act.skill_id,
        args: act.default_args || undefined,
        repo: repoName,
        engine: act.engine,
        start: async (override) => {
          const created = await api.createRun({
            project_id: act.project_id,
            skill_id: act.skill_id,
            prompt: act.default_args || "",
            engine: override ? override.engine : act.engine,
            ...(override ? { model: override.model } : choiceFields(act)),
            permission_mode: act.permission_mode,
            title: act.title,
          });
          await qc.invalidateQueries({ queryKey: ["runs"] });
          return created;
        },
      });
    },
    [launch, projects, qc],
  );
}

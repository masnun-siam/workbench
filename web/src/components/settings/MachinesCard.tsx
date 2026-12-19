// @ui-tokens
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, RefreshCw, Search, Server, XCircle } from "lucide-react";
import { api } from "../../api";
import { useHosts } from "../../lib/hosts";
import { useToast } from "../../lib/toast";
import type { HostRecord } from "../../types";
import { EngineSelect } from "../AgentSelect";
import { Field } from "../ui/Field";
import { EmptyState, ErrorState } from "../ui/ListState";
import { ListSkeleton } from "../ui/Skeleton";
import { NumberInput } from "../ui/NumberInput";
import { Switch } from "../ui/Switch";
import { TagInput } from "../ui/TagInput";
import { Time } from "../ui/Time";
import { inputCls, SaveHint, secondaryBtn, SettingsCard } from "./SettingsParts";

const TOOLS = ["claude", "gh", "git", "opencode", "agy", "qwen", "hc"] as const;

function Mark({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 text-caption ${ok ? "text-success" : "text-fg-muted"}`}>
      {ok ? (
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <XCircle className="h-3.5 w-3.5" aria-hidden />
      )}
      <span className="font-mono">{label}</span>
      <span className="visually-hidden">{ok ? "installed" : "missing"}</span>
    </span>
  );
}

function stateTone(h: HostRecord): string {
  if (h.state === "connected") return "text-success";
  if (h.state === "removed") return "text-fg-muted";
  return "text-warning";
}

function HostRow({ host }: { host: HostRecord }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<"health" | "scan" | null>(null);
  const [error, setError] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["hosts"] });
  const health = host.health;

  const patch = async (body: Parameters<typeof api.updateHost>[1]) => {
    setError("");
    try {
      await api.updateHost(host.id, body);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
      await refresh();
    }
  };

  const checkNow = async () => {
    setBusy("health");
    setError("");
    try {
      await api.checkHostHealth(host.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Health check failed");
    } finally {
      setBusy(null);
    }
  };

  const scan = async () => {
    setBusy("scan");
    setError("");
    try {
      const r = await api.scanHost(host.id);
      toast.info(
        `${host.name}: ${r.found} found, ${r.matched} matched, ${r.created} new, ${r.removed} removed`,
      );
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["projects"] })]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Scan failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="space-y-3 rounded-lg border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h4 className="flex items-center gap-1.5 text-body font-semibold text-fg">
            <Server className="h-4 w-4 text-accent" aria-hidden /> {host.name}
          </h4>
          <span className={`text-caption font-medium ${stateTone(host)}`}>{host.state}</span>
          {host.os && <span className="text-caption text-fg-muted">{host.os}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={checkNow} disabled={busy !== null} className={secondaryBtn}>
            {busy === "health" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Check now
          </button>
          <button
            type="button"
            onClick={scan}
            disabled={busy !== null || host.state !== "connected"}
            title={host.state !== "connected" ? `${host.name} is not connected` : undefined}
            className={secondaryBtn}
          >
            {busy === "scan" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Search className="h-3.5 w-3.5" aria-hidden />
            )}
            Scan projects
          </button>
        </div>
      </div>

      {health ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {TOOLS.map((t) => (
              <Mark key={t} ok={health.tools[t] === true} label={t} />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Mark ok={health.claude_logged_in} label="claude login" />
            <Mark ok={health.skills_dir} label="skills dir" />
            <span className="text-caption text-fg-muted">
              checked <Time value={health.checked_at} />
            </span>
          </div>
        </div>
      ) : (
        <p className="text-caption text-fg-muted">Not health-checked yet. Use Check now.</p>
      )}

      <Switch
        label="Enabled"
        description="Disabled machines cannot start runs."
        checked={host.enabled}
        onChange={(v) => void patch({ enabled: v })}
      />

      <Field label="Workspace roots" help="Absolute paths on the machine, scanned for projects. Empty scans its home folder.">
        <TagInput
          mono
          value={host.workspace_roots}
          onChange={(next) => void patch({ workspace_roots: next })}
          placeholder="/home/me/code"
        />
      </Field>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberInput
          label="Parallel runs"
          min={1}
          max={32}
          value={host.max_parallel}
          onChange={(n) => {
            if (n !== null && n !== host.max_parallel) void patch({ max_parallel: n });
          }}
        />
        <Field label="Default engine">
          <EngineSelect
            value={host.default_engine ?? ""}
            onChange={(v) => void patch({ default_engine: v })}
            extra={[{ value: "", label: "Not set" }]}
            className={inputCls}
          />
        </Field>
      </div>

      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
    </li>
  );
}

/** Settings → Machines: hc machines Workbench can run agents on. Every change saves immediately. */
export function MachinesCard() {
  const { data: hosts, isLoading, error, refetch } = useHosts();
  const machines = (hosts ?? []).filter((h) => h.id !== "local");
  return (
    <SettingsCard
      title="Machines"
      description="Other computers Workbench can run agents on, added with hc."
    >
      {isLoading ? (
        <ListSkeleton rows={2} />
      ) : error ? (
        <ErrorState message="Could not load machines" onRetry={() => void refetch()} />
      ) : machines.length === 0 ? (
        <EmptyState
          title="No machines yet"
          body={
            <>
              Add one in a terminal with <code className="font-mono text-fg">hc machine add &lt;ssh-target&gt;</code>,
              then it shows up here.
            </>
          }
        />
      ) : (
        <>
          <ul className="space-y-3">
            {machines.map((h) => (
              <HostRow key={h.id} host={h} />
            ))}
          </ul>
          <SaveHint mode="immediate" />
        </>
      )}
    </SettingsCard>
  );
}

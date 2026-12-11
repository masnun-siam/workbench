import { Bot, ExternalLink } from "lucide-react";
import type { RunRecord } from "../../types";
import { EngineBadge, StatusBadge } from "../StatusBadge";
import { timeAgo } from "./prUtils";

interface Props {
  runs: RunRecord[];
  loading: boolean;
  onOpenRun: (id: string) => void;
}

export function PrAgents({ runs, loading, onOpenRun }: Props) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-2 p-3 sm:p-5">
        {loading ? (
          <p className="text-xs text-zinc-500">Loading runs…</p>
        ) : runs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
            <Bot className="mx-auto mb-2 h-5 w-5" />
            No agent runs for this PR yet. Use <span className="text-zinc-300">Run agent</span> in the header.
            <div className="mt-1 text-[11px] text-zinc-600">Only runs launched from this page after this update are linked to a PR.</div>
          </div>
        ) : (
          runs.map((r) => (
            <button
              key={r.id}
              onClick={() => onOpenRun(r.id)}
              className="flex w-full items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-left hover:border-zinc-700 hover:bg-zinc-900"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-zinc-100">{r.title}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-zinc-500">
                  <span className="font-mono">{r.skill_id}</span>
                  <EngineBadge engine={r.engine} />
                  <span>{r.permission_mode}</span>
                  <span>{timeAgo(r.created_at)}</span>
                </div>
              </div>
              <StatusBadge status={r.status} activity={r.activity} hasPendingQuestion={Boolean(r.pending_question_json)} />
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            </button>
          ))
        )}
      </div>
    </div>
  );
}

// @ui-tokens
import { Bot, ExternalLink } from "lucide-react";
import type { RunRecord } from "../../types";
import { EngineBadge, StatusBadge } from "../StatusBadge";
import { formatFullTime, formatTime } from "../../lib/format";
import { ListSkeleton } from "../ui/Skeleton";
import { Tooltip } from "../ui/Tooltip";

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
          <ListSkeleton rows={3} label="Loading runs…" />
        ) : runs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line p-6 text-center text-caption text-fg-muted">
            <Bot className="mx-auto mb-2 h-5 w-5" />
            No agent runs for this PR yet. Choose <span className="text-fg">Run agent</span> in the header to start one.
            <div className="mt-1 text-caption text-fg-muted">Runs started from this page show up here.</div>
          </div>
        ) : (
          runs.map((r) => (
            <button
              key={r.id}
              onClick={() => onOpenRun(r.id)}
              className="flex w-full items-center gap-3 rounded-xl border border-line bg-raised/40 p-3 text-left hover:border-line hover:bg-raised"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-caption font-medium text-fg">{r.title}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-fg-muted">
                  <span className="font-mono">{r.skill_id}</span>
                  <EngineBadge engine={r.engine} />
                  <span>{r.permission_mode}</span>
                  <Tooltip content={formatFullTime(r.created_at)}>
                    <span>{formatTime(r.created_at)}</span>
                  </Tooltip>
                </div>
              </div>
              <StatusBadge status={r.status} activity={r.activity} hasPendingQuestion={Boolean(r.pending_question_json)} />
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
            </button>
          ))
        )}
      </div>
    </div>
  );
}

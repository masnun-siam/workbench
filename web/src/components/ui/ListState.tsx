// @ui-tokens
import type { ReactNode } from "react";
import { AlertTriangle, SearchX } from "lucide-react";

export function EmptyState({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <p className="text-body font-medium text-fg">{title}</p>
      {body && <div className="max-w-sm text-caption text-fg-muted">{body}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

const button =
  "hit-target inline-flex items-center justify-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line";

export function NoResults({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <SearchX className="h-5 w-5 text-fg-muted" aria-hidden />
      <p className="text-body text-fg">No results for “{query}”</p>
      <button type="button" onClick={onClear} className={button}>
        Clear
      </button>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <AlertTriangle className="h-5 w-5 text-danger" aria-hidden />
      <p className="max-w-sm whitespace-pre-wrap break-words text-body text-fg">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className={button}>
          Retry
        </button>
      )}
    </div>
  );
}

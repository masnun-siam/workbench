// @ui-tokens
import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

export const inputCls =
  "hit-target w-full rounded-lg border border-line bg-surface px-3 text-body text-fg placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50";
export const monoInputCls = `${inputCls} font-mono`;
export const secondaryBtn =
  "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-caption font-medium text-fg hover:bg-line disabled:cursor-not-allowed disabled:opacity-50";
export const primaryBtn =
  "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50";
export const dangerBtn =
  "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg border border-danger/40 px-3 text-caption font-medium text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-50";

/** An inline notice: warning (amber) or danger. */
export function Callout({ tone = "warning", children }: { tone?: "warning" | "danger"; children: ReactNode }) {
  const cls =
    tone === "danger" ? "border-danger/30 bg-danger/10 text-danger" : "border-warning/30 bg-warning/10 text-warning";
  return (
    <div role="note" className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-caption ${cls}`}>
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Says how a control is persisted (FR-15). */
export function SaveHint({ mode, saved }: { mode: "bar" | "immediate"; saved?: boolean }) {
  return (
    <p className="flex items-center gap-1.5 text-caption text-fg-muted">
      {mode === "bar" ? "Saves with the save bar" : "Saves immediately"}
      {saved && (
        <span className="inline-flex items-center gap-1 text-success" role="status">
          <CheckCircle2 className="h-3 w-3" aria-hidden /> Saved
        </span>
      )}
    </p>
  );
}

export function SettingsCard({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border border-line bg-raised p-3 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-body font-semibold text-fg">{title}</h3>
          {description && <p className="mt-0.5 text-caption text-fg-muted">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

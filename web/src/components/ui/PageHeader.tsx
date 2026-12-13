// @ui-tokens
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useTabScope, type TabId } from "../../lib/urlState";

/* A page's own title, per tab; the shell composes document.title from it (FR-6). */
const titles = new Map<TabId | "global", string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Sets the page's title (the shell adds project, waiting count and "Workbench"). */
export function usePageTitle(title: string) {
  const scope = useTabScope() ?? "global";
  useEffect(() => {
    titles.set(scope, title);
    emit();
    return () => {
      if (titles.get(scope) === title) titles.delete(scope);
      emit();
    };
  }, [scope, title]);
}

/** The title a page set for `tab`, if any. */
export function usePageTitleFor(tab: TabId): string | undefined {
  return useSyncExternalStore(subscribe, () => titles.get(tab) ?? titles.get("global"), () => undefined);
}

/** `document.title`: "(N) ‹Page› · ‹project› — Workbench". */
export function composeDocumentTitle(page: string, project: string | null | undefined, needsYou: number): string {
  const prefix = needsYou > 0 ? `(${needsYou}) ` : "";
  return `${prefix}${page}${project ? ` · ${project}` : ""} — Workbench`;
}

export interface PageHeaderProps {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** Keep the `h1` for screen readers only. */
  hideTitle?: boolean;
}

/**
 * The page's only `h1`. Visible from 768px; below it the phone top bar already shows
 * the title, so it is screen-reader only there (and always with `hideTitle`).
 */
export function PageHeader({ title, subtitle, actions, hideTitle }: PageHeaderProps) {
  usePageTitle(title);
  const h1 = hideTitle
    ? "visually-hidden"
    : "visually-hidden md:static md:m-0 md:h-auto md:overflow-visible md:whitespace-normal md:[clip-path:none] md:pointer-events-auto md:text-title md:font-semibold md:tracking-tight md:text-fg";
  const showRow = !hideTitle || subtitle || actions;
  if (!showRow) return <h1 className="visually-hidden">{title}</h1>;
  return (
    // Phones: the subtitle wraps beside the actions instead of pushing them onto a line of their own.
    <div className="flex items-start justify-between gap-x-4 gap-y-2 md:flex-wrap">
      <div className="min-w-0 max-md:flex-1">
        <h1 className={h1}>{title}</h1>
        {subtitle && <div className="mt-0.5 text-body text-fg-muted">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

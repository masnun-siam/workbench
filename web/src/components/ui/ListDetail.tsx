// @ui-tokens
import { useState, type ReactNode } from "react";
import { ChevronLeft, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { EmptyState } from "./ListState";
import { IconButton } from "./IconButton";

/* Per-device pane state, `wb.pane.<key>`; storage blocked means expanded. */
function loadCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(`wb.pane.${key}`) === "1";
  } catch {
    return false;
  }
}

function saveCollapsed(key: string, collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(`wb.pane.${key}`, "1");
    else localStorage.removeItem(`wb.pane.${key}`);
  } catch {
    /* storage unavailable */
  }
}

function usePaneCollapsed(key: string | undefined): [boolean, (v: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => (key ? loadCollapsed(key) : false));
  const set = (v: boolean) => {
    setCollapsed(v);
    if (key) saveCollapsed(key, v);
  };
  return [key ? collapsed : false, set];
}

/** The 40px strip a collapsed pane leaves, with its "Show ‹label›" button. */
function CollapsedStrip({ label, side, onExpand }: { label: string; side: "left" | "right"; onExpand: () => void }) {
  const Icon = side === "left" ? PanelLeftOpen : PanelRightOpen;
  return (
    <div
      className={`flex w-10 shrink-0 flex-col items-center border-line py-2 ${side === "left" ? "border-r" : "border-l"}`}
    >
      <IconButton label={`Show ${label}`} onClick={onExpand}>
        <Icon className="h-4 w-4" aria-hidden />
      </IconButton>
    </div>
  );
}

export interface ListDetailProps {
  list: ReactNode;
  detail: ReactNode;
  /** Below 1024px, the detail shows instead of the list while this is true. */
  hasSelection: boolean;
  /** The Back control in the detail below 1024px; usually `closeView(key)`. */
  onBack: () => void;
  /** The list's name, e.g. "runs": used for "Show runs" and the Back control. */
  listLabel: string;
  /** Lets the list collapse to a 40px strip at every width, stored per device. */
  collapsible?: { key: string };
  /** List width from 1024px, in px. Default 320. */
  listWidth?: number;
}

/**
 * Master/detail layout (FR-2). Below 1024px one pane at a time: the list, or the
 * detail with a Back control. From 1024px both panes side by side.
 */
export function ListDetail({ list, detail, hasSelection, onBack, listLabel, collapsible, listWidth = 320 }: ListDetailProps) {
  const [collapsed, setCollapsed] = usePaneCollapsed(collapsible?.key);
  const showList = !collapsed;
  return (
    <div className="flex h-full min-h-0 w-full min-w-0" data-list-detail="">
      {collapsed && <CollapsedStrip label={listLabel} side="left" onExpand={() => setCollapsed(false)} />}
      {showList && (
        <section
          aria-label={listLabel}
          style={{ ["--list-w" as string]: `${listWidth}px` }}
          className={`min-h-0 min-w-0 flex-col border-line lg:flex lg:w-[var(--list-w)] lg:shrink-0 lg:border-r ${
            hasSelection ? "hidden" : "flex flex-1 lg:flex-none"
          }`}
        >
          {collapsible && (
            <div className="flex shrink-0 justify-end border-b border-line px-1 py-1">
              <IconButton label={`Hide ${listLabel}`} onClick={() => setCollapsed(true)}>
                <PanelLeftClose className="h-4 w-4" aria-hidden />
              </IconButton>
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col">{list}</div>
        </section>
      )}
      <section
        aria-label="Details"
        className={`min-h-0 min-w-0 flex-1 flex-col lg:flex ${hasSelection || collapsed ? "flex" : "hidden"}`}
      >
        {hasSelection && (
          <div className="flex shrink-0 items-center border-b border-line px-2 py-1 lg:hidden">
            <button
              type="button"
              onClick={onBack}
              className="hit-target inline-flex items-center gap-1 rounded-md px-2 text-body text-fg-muted hover:bg-line hover:text-fg"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
              Back
              <span className="visually-hidden"> to {listLabel}</span>
            </button>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col">{detail}</div>
      </section>
    </div>
  );
}

export interface CollapsiblePaneProps {
  /** Storage key: `wb.pane.<id>`. */
  id: string;
  label: string;
  side: "left" | "right";
  /** Expanded width in px. */
  width: number;
  children?: ReactNode;
}

/** An inner pane (PR file tree, Notes comment rail) that collapses to a 40px strip, per device. */
export function CollapsiblePane({ id, label, side, width, children }: CollapsiblePaneProps) {
  const [collapsed, setCollapsed] = usePaneCollapsed(id);
  if (collapsed) return <CollapsedStrip label={label} side={side} onExpand={() => setCollapsed(false)} />;
  const Icon = side === "left" ? PanelLeftClose : PanelRightClose;
  return (
    <section
      aria-label={label}
      style={{ width }}
      className={`flex min-h-0 shrink-0 flex-col border-line ${side === "left" ? "border-r" : "border-l"}`}
    >
      <div className={`flex shrink-0 border-b border-line px-1 py-1 ${side === "left" ? "justify-end" : "justify-start"}`}>
        <IconButton label={`Hide ${label}`} onClick={() => setCollapsed(true)}>
          <Icon className="h-4 w-4" aria-hidden />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

/** The detail pane for a URL id that no longer exists; the page decides when to show it. */
export function DetailNotFound({ what, id, onBack }: { what: string; id: string; onBack: () => void }) {
  return (
    <EmptyState
      title={`${what} not found`}
      body={
        <>
          Nothing matches <span className="font-mono">{id}</span>. It may have been deleted.
        </>
      }
      action={
        <button
          type="button"
          onClick={onBack}
          className="hit-target inline-flex items-center justify-center rounded-lg border border-line px-3 text-body text-fg hover:bg-line"
        >
          Back to list
        </button>
      }
    />
  );
}

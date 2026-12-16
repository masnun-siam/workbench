import { parseDeepLink } from "./deepLink";

/**
 * Capture-phase click handler: a plain click on a github.com PR or issue link opens it
 * in Workbench (PR review, or the issue drawer) through `open`. Modifier and middle clicks,
 * and links marked `data-external` (an explicit "Open on GitHub"), keep the browser default.
 */
export function interceptGithubLinkClick(e: MouseEvent, open: (href: string) => boolean): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const target = e.target as Element | null;
  const a = target?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || a.closest("[data-external]") || a.hasAttribute("download")) return;
  const dl = parseDeepLink(a.href);
  if (!dl?.githubRepo) return;
  if (!open(a.href)) return;
  e.preventDefault();
  // The link's own handlers (a chat answer's onLinkClick) would open it a second time.
  e.stopPropagation();
}

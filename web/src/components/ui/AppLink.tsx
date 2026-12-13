// @ui-tokens
import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { hrefFor, navigate, openHref, type TabId, type UrlParams } from "../../lib/urlState";

export interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  tab: TabId;
  params?: UrlParams;
}

/**
 * A real `<a href>` to an in-app view (FR-11). A plain click is handled in the app
 * (one pushed history entry, no reload) through the same handler as deep links;
 * middle-click, cmd/ctrl/shift/alt-click open the href as the browser would.
 */
export const AppLink = forwardRef<HTMLAnchorElement, AppLinkProps>(function AppLink(
  { tab, params, onClick, ...rest },
  ref,
) {
  const href = hrefFor(tab, params);
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (rest.target && rest.target !== "_self") return;
    e.preventDefault();
    if (!openHref(href, { push: true })) navigate(tab, params);
  };
  return <a ref={ref} href={href} onClick={handle} {...rest} />;
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { interceptGithubLinkClick } from "./githubLinkClick";

function click(html: string, init: MouseEventInit = {}, handled = true) {
  document.body.innerHTML = html;
  const open = vi.fn(() => handled);
  const listener = (e: MouseEvent) => interceptGithubLinkClick(e, open);
  window.addEventListener("click", listener, true);
  const inner = vi.fn();
  const a = document.querySelector("a")!;
  a.addEventListener("click", inner);
  const e = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  (a.firstElementChild ?? a).dispatchEvent(e);
  window.removeEventListener("click", listener, true);
  return { open, inner, prevented: e.defaultPrevented };
}

afterEach(() => (document.body.innerHTML = ""));

describe("interceptGithubLinkClick", () => {
  it("opens a PR link in-app", () => {
    const r = click('<a href="https://github.com/acme/web/pull/42" target="_blank"><span>#42</span></a>');
    expect(r.open).toHaveBeenCalledWith("https://github.com/acme/web/pull/42");
    expect(r.prevented).toBe(true);
    expect(r.inner).not.toHaveBeenCalled();
  });
  it("opens an issue link in-app", () => {
    const r = click('<a href="https://github.com/acme/web/issues/7">#7</a>');
    expect(r.open).toHaveBeenCalled();
    expect(r.prevented).toBe(true);
  });
  it("keeps the browser default for Cmd-click, data-external and other URLs", () => {
    expect(click('<a href="https://github.com/acme/web/pull/42">x</a>', { metaKey: true }).prevented).toBe(false);
    expect(click('<a data-external href="https://github.com/acme/web/pull/42">x</a>').prevented).toBe(false);
    expect(click('<a href="https://github.com/acme/web/blob/main/a.ts">x</a>').open).not.toHaveBeenCalled();
  });
  it("falls back to the browser when the app cannot open it", () => {
    expect(click('<a href="https://github.com/x/y/issues/1">x</a>', {}, false).prevented).toBe(false);
  });
});

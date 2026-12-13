import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TabScope,
  closeView,
  hrefFor,
  navigate,
  resetUrlStateForTests,
  setParams,
  forgetRemembered,
  stripParams,
  useTab,
  useUrlParam,
  type TabId,
} from "./urlState";

function go(url: string) {
  window.history.replaceState(null, "", url);
  resetUrlStateForTests();
}

const scoped = (tab: TabId) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(TabScope, { tab }, children);
  };

const query = () => Object.fromEntries(new URLSearchParams(window.location.search));

describe("urlState", () => {
  let lengthBefore = 0;
  beforeEach(() => {
    go("/?tab=home");
    lengthBefore = window.history.length;
  });
  afterEach(() => vi.restoreAllMocks());

  it("a user action pushes, an automatic selection replaces", () => {
    navigate("runs");
    const { result } = renderHook(() => useUrlParam("run"), { wrapper: scoped("runs") });
    act(() => result.current[1]("r1", { push: false }));
    expect(query()).toEqual({ tab: "runs", run: "r1" });
    expect(window.history.length).toBe(lengthBefore + 1); // only navigate pushed
    act(() => result.current[1]("r2"));
    expect(result.current[0]).toBe("r2");
    expect(window.history.length).toBe(lengthBefore + 2);
  });

  it("popstate restores tab and keys", () => {
    navigate("runs", { run: "a" });
    const tab = renderHook(() => useTab());
    const run = renderHook(() => useUrlParam("run"), { wrapper: scoped("runs") });
    act(() => {
      window.history.replaceState(null, "", "/?tab=quick-notes&note=n1");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(tab.result.current).toBe("quick-notes");
    act(() => {
      window.history.replaceState(null, "", "/?tab=runs&run=b");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(tab.result.current).toBe("runs");
    expect(run.result.current[0]).toBe("b");
  });

  it("a hidden page reads and writes its own copy and never touches history", () => {
    navigate("runs", { run: "r1" });
    navigate("home");
    const length = window.history.length;
    const { result } = renderHook(() => useUrlParam("run"), { wrapper: scoped("runs") });
    expect(result.current[0]).toBe("r1"); // remembered when Runs was left
    act(() => result.current[1]("r9"));
    expect(result.current[0]).toBe("r9");
    expect(query()).toEqual({ tab: "home" });
    expect(window.history.length).toBe(length);
    // Coming back through a bare section link restores the last selection (D41).
    act(() => navigate("runs"));
    expect(query()).toEqual({ tab: "runs", run: "r9" });
  });

  it("a tab change drops the old tab's keys and keeps unknown params", () => {
    go("/?tab=pr-review&project=p1&pr=7&view=files&utm=x");
    navigate("runs");
    expect(query()).toEqual({ tab: "runs", project: "p1", utm: "x" });
  });

  it("a deep link sets exactly its keys", () => {
    navigate("runs", { run: "old" });
    navigate("home");
    navigate("runs", { run: "new", project: "p2" });
    expect(query()).toEqual({ tab: "runs", project: "p2", run: "new" });
  });

  it("closeView steps back when the layer pushed the entry, else removes with replace", () => {
    navigate("runs");
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    setParams({ run: "r1" }); // user opened it: pushed
    closeView("run");
    expect(back).toHaveBeenCalledTimes(1);

    go("/?tab=runs&run=r2"); // opened by a link: no marker
    const length = window.history.length;
    closeView("run");
    expect(back).toHaveBeenCalledTimes(1);
    expect(query()).toEqual({ tab: "runs" });
    expect(window.history.length).toBe(length);
  });

  it("forgetRemembered clears a key from hidden tabs' copies", () => {
    navigate("runs", { run: "r1" });
    navigate("home");
    forgetRemembered(["run"]);
    navigate("runs");
    expect(query()).toEqual({ tab: "runs" });
  });

  it("useUrlParam accepts the tab key", () => {
    const { result } = renderHook(() => useUrlParam("tab"));
    expect(result.current[0]).toBe("home");
    act(() => result.current[1]("make"));
    expect(result.current[0]).toBe("make");
    expect(query().tab).toBe("make");
  });

  it("an unknown or missing tab reads as Home", () => {
    go("/?tab=zzz");
    expect(renderHook(() => useTab()).result.current).toBe("home");
    go("/");
    expect(renderHook(() => useTab()).result.current).toBe("home");
  });

  it("stripParams removes only those keys, with replace", () => {
    go("/?tab=quick-notes&capture=1&x=2");
    const length = window.history.length;
    stripParams(["capture"]);
    expect(query()).toEqual({ tab: "quick-notes", x: "2" });
    expect(window.history.length).toBe(length);
  });

  it("hrefFor builds a bare href", () => {
    expect(hrefFor("runs")).toBe("/?tab=runs");
    expect(hrefFor("pr-review", { pr: "7", project: "p" })).toBe("/?tab=pr-review&pr=7&project=p");
  });

  it("writing the same value adds no entry", () => {
    navigate("runs", { run: "r1" });
    const length = window.history.length;
    setParams({ run: "r1" });
    navigate("runs", { run: "r1" });
    expect(window.history.length).toBe(length);
  });
});

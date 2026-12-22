import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { CHORD_TIMEOUT_MS, _resetDispatcher, runShortcut, useShortcut } from "./dispatcher";
import { eventToBinding, formatBinding, isEditableTarget, matchEvent, parseCombo } from "./keys";
import { OVERRIDES_KEY, _resetOverridesCache, findConflicts, keysFor, resetAllBindings, setBinding } from "./overrides";
import { useListNav } from "./useListNav";

const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
};

beforeEach(() => {
  _resetOverridesCache();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});
afterEach(() => {
  _resetDispatcher();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("keys", () => {
  it("parses modifiers, capitals and named keys", () => {
    expect(parseCombo("shift+mod+k")).toMatchObject({ mod: true, shift: true, key: "k" });
    expect(parseCombo("G")).toMatchObject({ shift: true, key: "g" });
    expect(parseCombo("down")).toMatchObject({ key: "arrowdown" });
  });

  it("matches mod as ⌘ or Ctrl and keeps plain keys plain", () => {
    const mk = new KeyboardEvent("keydown", { key: "k", metaKey: true });
    const ck = new KeyboardEvent("keydown", { key: "k", ctrlKey: true });
    expect(matchEvent(mk, parseCombo("mod+k"))).toBe(true);
    expect(matchEvent(ck, parseCombo("mod+k"))).toBe(true);
    expect(matchEvent(mk, parseCombo("k"))).toBe(false);
    expect(matchEvent(new KeyboardEvent("keydown", { key: "K", shiftKey: true }), parseCombo("k"))).toBe(false);
  });

  it("matches symbols by character and Alt combos by physical key", () => {
    expect(matchEvent(new KeyboardEvent("keydown", { key: "?", shiftKey: true }), parseCombo("?"))).toBe(true);
    expect(matchEvent(new KeyboardEvent("keydown", { key: "¡", code: "Digit1", altKey: true }), parseCombo("alt+1"))).toBe(true);
    expect(matchEvent(new KeyboardEvent("keydown", { key: "~", code: "Backquote", metaKey: true, shiftKey: true }), parseCombo("shift+mod+`"))).toBe(true);
  });

  it("tells ⌘/ from ⇧⌘/ when macOS reports both as '/'", () => {
    const help = new KeyboardEvent("keydown", { key: "/", code: "Slash", metaKey: true, shiftKey: true });
    expect(matchEvent(help, parseCombo("mod+/"))).toBe(false);
    expect(matchEvent(help, parseCombo("shift+mod+/"))).toBe(true);
    // "/" typed as Shift+7 on a German layout still counts.
    const german = new KeyboardEvent("keydown", { key: "/", code: "Digit7", metaKey: true, shiftKey: true });
    expect(matchEvent(german, parseCombo("mod+/"))).toBe(true);
  });

  it("formats for macOS and other platforms", () => {
    expect(formatBinding("shift+mod+k", true)).toBe("⇧⌘K");
    expect(formatBinding("shift+mod+k", false)).toBe("Ctrl+Shift+K");
    expect(formatBinding("g r", true)).toBe("g r");
    expect(formatBinding("G", true)).toBe("G");
  });

  it("records events as bindings", () => {
    expect(eventToBinding(new KeyboardEvent("keydown", { key: "k", metaKey: true, shiftKey: true }))).toBe("mod+shift+k");
    expect(eventToBinding(new KeyboardEvent("keydown", { key: "¡", code: "Digit1", altKey: true }))).toBe("alt+1");
    expect(eventToBinding(new KeyboardEvent("keydown", { key: "?", shiftKey: true }))).toBe("?");
    expect(eventToBinding(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }))).toBeNull();
  });

  it("treats text fields as editable, checkboxes not", () => {
    const text = document.createElement("input");
    const box = document.createElement("input");
    box.type = "checkbox";
    expect(isEditableTarget(text)).toBe(true);
    expect(isEditableTarget(box)).toBe(false);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
  });
});

describe("dispatcher", () => {
  it("fires a global shortcut and prevents the default", () => {
    const fn = vi.fn();
    renderHook(() => useShortcut("project.switch", fn));
    const e = key({ key: "p", metaKey: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("opens Settings with ⌘, and help with ⌘?, also while typing", () => {
    const settings = vi.fn();
    const help = vi.fn();
    renderHook(() => {
      useShortcut("nav.settings", settings);
      useShortcut("help.toggle", help);
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    key({ key: ",", code: "Comma", metaKey: true }, input);
    key({ key: "?", code: "Slash", metaKey: true, shiftKey: true }, input);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(help).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it("runs a shortcut by id, unless it is unknown or disabled", () => {
    const fn = vi.fn();
    const off = vi.fn();
    renderHook(() => {
      useShortcut("nav.runs", fn);
      useShortcut("nav.tasks", off, { enabled: false });
    });
    expect(runShortcut("nav.runs")).toBe(true);
    expect(runShortcut("nav.tasks")).toBe(false);
    expect(runShortcut("nope")).toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(off).not.toHaveBeenCalled();
  });

  it("ignores plain keys while typing, but not ⌘ combos", () => {
    const plain = vi.fn();
    const mod = vi.fn();
    renderHook(() => {
      useShortcut("help.toggle", plain);
      useShortcut("quicknote.capture", mod);
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    key({ key: "?", shiftKey: true }, input);
    key({ key: "j", metaKey: true }, input);
    expect(plain).not.toHaveBeenCalled();
    expect(mod).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it("runs chords and drops them after the timeout", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    renderHook(() => useShortcut("nav.runs", fn));
    key({ key: "g" });
    key({ key: "r" });
    expect(fn).toHaveBeenCalledTimes(1);
    key({ key: "g" });
    act(() => {
      vi.advanceTimersByTime(CHORD_TIMEOUT_MS + 1);
    });
    key({ key: "r" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("lets a more specific scope win on the same key", () => {
    const list = vi.fn();
    const page = vi.fn();
    renderHook(() => {
      useShortcut("list.next", list);
      useShortcut("pr.nextFile", page);
    });
    key({ key: "j" });
    expect(page).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
  });

  it("falls through when a handler returns false, and skips disabled ones", () => {
    const page = vi.fn(() => false as const);
    const list = vi.fn();
    const off = vi.fn();
    renderHook(() => {
      useShortcut("pr.nextFile", page);
      useShortcut("issue.next", off, { enabled: false });
      useShortcut("list.next", list);
    });
    key({ key: "j" });
    expect(off).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("uses the user's rebinding", () => {
    setBinding("project.switch", ["mod+o"]);
    const fn = vi.fn();
    renderHook(() => useShortcut("project.switch", fn));
    key({ key: "p", metaKey: true });
    key({ key: "o", metaKey: true });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("overrides", () => {
  it("persists, resets and falls back to defaults", () => {
    setBinding("project.switch", ["mod+o"]);
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY)!)).toEqual({ "project.switch": ["mod+o"] });
    _resetOverridesCache();
    expect(keysFor("project.switch")).toEqual(["mod+o"]);
    setBinding("project.switch", ["mod+p"]);
    expect(localStorage.getItem(OVERRIDES_KEY)).toBeNull();
    setBinding("project.switch", ["mod+o"]);
    resetAllBindings();
    expect(keysFor("project.switch")).toEqual(["mod+p"]);
  });

  it("ignores junk in storage", () => {
    localStorage.setItem(OVERRIDES_KEY, '{"nope":["x"],"project.switch":[1]}');
    _resetOverridesCache();
    expect(keysFor("project.switch")).toEqual(["mod+p"]);
  });

  it("finds clashes, including a key that blocks a chord", () => {
    expect(findConflicts("frontdoor.toggle", "mod+p").map((d) => d.id)).toContain("project.switch");
    expect(findConflicts("help.toggle", "g").map((d) => d.id)).toContain("nav.runs");
    // Page keys shadow list keys on purpose.
    expect(findConflicts("pr.nextFile", "j").map((d) => d.id)).not.toContain("list.next");
  });
});

describe("useListNav", () => {
  function List({ onOpen, enabled = true }: { onOpen: (id: string) => void; enabled?: boolean }) {
    const search = useRef<HTMLInputElement>(null);
    const items = ["a", "b", "c"];
    const nav = useListNav({ listKey: "t", items, getId: (x) => x, enabled, onOpen, searchRef: search });
    return (
      <div>
        <input ref={search} aria-label="search" />
        {items.map((i) => (
          <div key={i} {...nav.rowProps(i)}>
            {i}
          </div>
        ))}
      </div>
    );
  }

  it("moves, jumps, opens and searches", () => {
    const onOpen = vi.fn();
    const { container, getByLabelText } = render(<List onOpen={onOpen} />);
    const active = () => container.querySelector('[data-kbd-active="true"]')?.textContent;
    key({ key: "j" });
    expect(active()).toBe("a");
    key({ key: "j" });
    key({ key: "ArrowDown" });
    key({ key: "j" });
    expect(active()).toBe("c");
    key({ key: "k" });
    expect(active()).toBe("b");
    key({ key: "G", shiftKey: true });
    expect(active()).toBe("c");
    key({ key: "g" });
    key({ key: "g" });
    expect(active()).toBe("a");
    key({ key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("a");
    key({ key: "/" });
    expect(document.activeElement).toBe(getByLabelText("search"));
    key({ key: "j" }, getByLabelText("search"));
    expect(active()).toBe("a");
    key({ key: "Escape" }, getByLabelText("search"));
    expect(document.activeElement).not.toBe(getByLabelText("search"));
    key({ key: "Escape" });
    expect(active()).toBeUndefined();
  });

  it("does nothing while disabled", () => {
    const { container } = render(<List onOpen={vi.fn()} enabled={false} />);
    key({ key: "j" });
    expect(container.querySelector("[data-kbd-active]")).toBeNull();
  });
});

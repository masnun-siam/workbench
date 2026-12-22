/**
 * Key-combo strings: `"mod+k"`, `"shift+mod+k"`, `"alt+1"`, `"j"`, `"?"`, `"G"`,
 * and chords of up to two steps separated by a space: `"g r"`.
 * `mod` is ⌘ on macOS and Ctrl elsewhere (either is accepted, as before).
 */

export interface Combo {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Lower-case key name: a letter, digit, symbol, or a named key ("enter", "escape", "arrowdown"). */
  key: string;
}

const NAMED: Record<string, string> = {
  esc: "escape",
  return: "enter",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  space: " ",
};

export function parseCombo(step: string): Combo {
  const c: Combo = { mod: false, ctrl: false, alt: false, shift: false, key: "" };
  // "+" alone (or a trailing "++") is the plus key.
  const parts = step === "+" ? ["+"] : step.endsWith("++") ? [...step.slice(0, -2).split("+"), "+"] : step.split("+");
  for (const raw of parts) {
    const p = raw.trim();
    const l = p.toLowerCase();
    if (l === "mod" || l === "cmd" || l === "meta") c.mod = true;
    else if (l === "ctrl" || l === "control") c.ctrl = true;
    else if (l === "alt" || l === "option" || l === "opt") c.alt = true;
    else if (l === "shift") c.shift = true;
    else if (p.length === 1 && /[A-Z]/.test(p)) {
      c.key = l;
      c.shift = true;
    } else c.key = NAMED[l] ?? l;
  }
  return c;
}

/** A binding string split into its chord steps. */
export function parseBinding(binding: string): Combo[] {
  return binding.trim().split(/\s+/).filter(Boolean).map(parseCombo);
}

/** The physical key code for keys whose `e.key` changes under Alt/Shift (macOS Option+1 = "¡"). */
function codeFor(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  const map: Record<string, string> = {
    "`": "Backquote",
    "[": "BracketLeft",
    "]": "BracketRight",
    ",": "Comma",
    ".": "Period",
    "/": "Slash",
    ";": "Semicolon",
    "'": "Quote",
    "-": "Minus",
    "=": "Equal",
    "\\": "Backslash",
  };
  return map[key] ?? null;
}

export function matchEvent(e: KeyboardEvent, c: Combo): boolean {
  const meta = e.metaKey || e.ctrlKey;
  if (c.mod) {
    if (!meta) return false;
  } else if (c.ctrl) {
    if (!e.ctrlKey || e.metaKey) return false;
  } else if (meta) return false;
  if (c.alt !== e.altKey) return false;

  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  const isLetter = /^[a-z]$/.test(c.key);
  const byKey = key === c.key;
  const byCode = !byKey && codeFor(c.key) === e.code;
  if (!byKey && !byCode) return false;
  // A symbol matched by e.key ("?", "[") already includes whatever Shift it needed.
  if (c.shift) return e.shiftKey;
  // macOS reports ⇧⌘/ as "/", so on the symbol's own key Shift means another shortcut (⌘?).
  const ownKey = codeFor(c.key) === e.code;
  if (isLetter || ownKey || c.key.length > 1) return !e.shiftKey;
  return true;
}

/** True when the binding needs ⌘/Ctrl (so it fires inside text fields too). */
export function hasMod(binding: string): boolean {
  const first = parseBinding(binding)[0];
  return !!first && (first.mod || first.ctrl);
}

export function isMac(): boolean {
  if (typeof navigator === "undefined") return true;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad/i.test(p);
}

const KEY_LABEL: Record<string, string> = {
  escape: "Esc",
  enter: "Enter",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  " ": "Space",
  tab: "Tab",
  backspace: "⌫",
};

function formatStep(c: Combo, mac: boolean): string {
  const key = KEY_LABEL[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key);
  // Plain letters read better lower-case (j, k, g r); Shift+letter shows as the capital.
  const plainLetter = /^[a-z]$/.test(c.key) && !c.mod && !c.ctrl && !c.alt;
  if (plainLetter) return c.shift ? c.key.toUpperCase() : c.key;
  if (mac) {
    return `${c.ctrl ? "⌃" : ""}${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${c.mod ? "⌘" : ""}${key}`;
  }
  const mods = [c.mod || c.ctrl ? "Ctrl" : "", c.alt ? "Alt" : "", c.shift ? "Shift" : ""].filter(Boolean);
  return [...mods, key].join("+");
}

export function formatBinding(binding: string, mac = isMac()): string {
  return parseBinding(binding)
    .map((c) => formatStep(c, mac))
    .join(" ");
}

/** Turns a keydown into a binding string, for the Settings recorder. Null for a bare modifier. */
export function eventToBinding(e: KeyboardEvent): string | null {
  if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return null;
  let key = e.key.toLowerCase();
  // Prefer the physical key under Alt/Shift so Option+1 records as alt+1, not "¡".
  const code = e.code;
  if (e.altKey || (e.shiftKey && !/^[a-z]$/.test(key))) {
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
    else if (/^Digit\d$/.test(code)) key = code.slice(5);
  }
  if (key === " ") key = "space";
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  // Shift on a symbol is already in the character ("?"), except when the code fallback was used.
  if (e.shiftKey && (/^[a-z0-9]$/.test(key) || key.length > 1)) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

/** Elements where plain keys belong to the user's typing. xterm's input is a textarea, so it counts. */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
  if (t.tagName === "INPUT") {
    const type = (t as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(type);
  }
  return false;
}

/** `aria-keyshortcuts` value ("Meta+Shift+K"); chords and plain keys are left out (no ARIA form). */
export function ariaKeyshortcuts(binding: string | undefined, mac = isMac()): string | undefined {
  if (!binding) return undefined;
  const steps = parseBinding(binding);
  if (steps.length !== 1) return undefined;
  const c = steps[0];
  const parts = [c.mod ? (mac ? "Meta" : "Control") : "", c.ctrl ? "Control" : "", c.alt ? "Alt" : "", c.shift ? "Shift" : ""].filter(Boolean);
  const key = c.key.length === 1 ? c.key.toUpperCase() : c.key[0].toUpperCase() + c.key.slice(1);
  return [...parts, key].join("+");
}

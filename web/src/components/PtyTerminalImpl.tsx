import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { withAuthQuery } from "../api";
import { useResolvedTheme, type ResolvedTheme } from "../lib/theme";

const TERMINAL_FONT_FAMILY =
  '"JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const TERMINAL_FONT_SIZE = 13;

type Sender = (data: string) => void;

const KEYS: { label: string; data?: string; action?: "ctrl" | "paste" | "hide" }[] = [
  { label: "Esc", data: "\x1b" },
  { label: "Tab", data: "\t" },
  { label: "Ctrl", action: "ctrl" },
  { label: "\u2191", data: "\x1b[A" },
  { label: "\u2193", data: "\x1b[B" },
  { label: "\u2190", data: "\x1b[D" },
  { label: "\u2192", data: "\x1b[C" },
  { label: "|", data: "|" },
  { label: "~", data: "~" },
  { label: "/", data: "/" },
  { label: "-", data: "-" },
  { label: "Ctrl-C", data: "\x03" },
  { label: "Paste", action: "paste" },
  { label: "\u2328\u2193", action: "hide" },
];

/** Visible area of the page: shrinks when the on-screen keyboard opens. */
type ViewportBox = { top: number; height: number };

function readViewport(): ViewportBox {
  const vv = window.visualViewport;
  return vv ? { top: vv.offsetTop, height: vv.height } : { top: 0, height: window.innerHeight };
}

function isTouchDevice() {
  return (
    typeof window !== "undefined" &&
    (window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 767px)").matches)
  );
}

/** xterm colours per theme (FR-5); the light one lifts ANSI colours to 4.5:1 with minimumContrastRatio. */
const TERMINAL_THEMES: Record<ResolvedTheme, { theme: ITheme; minimumContrastRatio: number }> = {
  dark: {
    theme: { background: "#09090b", foreground: "#e4e4e7", cursor: "#818cf8", selectionBackground: "#3f3f46" },
    minimumContrastRatio: 1,
  },
  light: {
    theme: {
      background: "#fcfcfc",
      foreground: "#27272a",
      cursor: "#4f46e5",
      cursorAccent: "#fcfcfc",
      selectionBackground: "#c7d2fe",
    },
    minimumContrastRatio: 4.5,
  },
};

/** Loaded on first mount by ./PtyTerminal, so xterm stays out of the main chunk (G-35). */
export default function PtyTerminalImpl({ sessionId }: { sessionId: string }) {
  const resolvedTheme = useResolvedTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sendRef = useRef<Sender | null>(null);
  const termRef = useRef<Terminal | null>(null);
  // Read when the terminal is created; later switches go through the effect below.
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const t = TERMINAL_THEMES[resolvedTheme];
    term.options.theme = t.theme;
    term.options.minimumContrastRatio = t.minimumContrastRatio;
  }, [resolvedTheme]);
  const ctrlRef = useRef(false);
  const [ctrl, setCtrl] = useState(false);
  const [touch, setTouch] = useState(isTouchDevice);
  // On touch devices, while the terminal has focus it is pinned to the visible
  // viewport (above the keyboard) instead of living in the page layout.
  const [focused, setFocused] = useState(false);
  const [viewport, setViewport] = useState<ViewportBox>(readViewport);
  const pinned = touch && focused;

  useEffect(() => {
    if (!pinned) return;
    const vv = window.visualViewport;
    const update = () => {
      setViewport(readViewport());
      // iOS scrolls the page to reveal the hidden textarea; undo it so the
      // layout behind the pinned terminal does not drift.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overscrollBehavior = "none";
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.body.style.overscrollBehavior = prevOverscroll;
    };
  }, [pinned]);

  useEffect(() => {
    const mqs = [window.matchMedia("(pointer: coarse)"), window.matchMedia("(max-width: 767px)")];
    const update = () => setTouch(isTouchDevice());
    mqs.forEach((m) => m.addEventListener("change", update));
    return () => mqs.forEach((m) => m.removeEventListener("change", update));
  }, []);

  const setCtrlState = (v: boolean) => {
    ctrlRef.current = v;
    setCtrl(v);
  };

  const pressKey = async (k: (typeof KEYS)[number]) => {
    const send = sendRef.current;
    if (k.action === "ctrl") {
      setCtrlState(!ctrlRef.current);
    } else if (k.action === "hide") {
      setCtrlState(false);
      termRef.current?.blur();
      return;
    } else if (k.action === "paste") {
      try {
        const text = await navigator.clipboard?.readText();
        if (text && send) send(text);
      } catch {
        /* clipboard unavailable or denied */
      }
    } else if (k.data && send) {
      setCtrlState(false);
      send(k.data);
    }
    termRef.current?.focus();
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: window.innerWidth < 640 ? 12 : TERMINAL_FONT_SIZE,
      fontFamily: TERMINAL_FONT_FAMILY,
      ...TERMINAL_THEMES[resolvedThemeRef.current],
    });
    termRef.current = term;
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    const textarea = term.textarea;
    if (textarea) {
      // Stop mobile keyboards from capitalising, autocorrecting and predicting.
      textarea.setAttribute("autocapitalize", "off");
      textarea.setAttribute("autocorrect", "off");
      textarea.setAttribute("autocomplete", "off");
      textarea.setAttribute("spellcheck", "false");
      textarea.setAttribute("enterkeyhint", "send");
    }
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    textarea?.addEventListener("focus", onFocus);
    textarea?.addEventListener("blur", onBlur);
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      fitAddon.fit();
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = withAuthQuery(`${proto}//${window.location.host}/ws/pty/${encodeURIComponent(sessionId)}`);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        fitAddon.fit();
      }
      lastCols = term.cols;
      lastRows = term.rows;
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      if (!isTouchDevice()) term.focus();
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else if (typeof ev.data === "string") {
        term.write(ev.data);
      }
    };

    ws.onclose = () => {
      term.writeln("\r\n\x1b[90m[Terminal disconnected]\x1b[0m");
    };

    const sendInput: Sender = (data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    };
    sendRef.current = sendInput;

    const dataDisp = term.onData((data) => {
      if (ctrlRef.current && data.length === 1) {
        const c = data.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) {
          ctrlRef.current = false;
          setCtrl(false);
          sendInput(String.fromCharCode(c - 64));
          return;
        }
      }
      sendInput(data);
    });

    // The keyboard animates the viewport over ~300ms; resizing the PTY on every
    // frame makes TUIs redraw repeatedly. Fit once it settles, and only send a
    // resize when the grid actually changed.
    let lastCols = term.cols;
    let lastRows = term.rows;
    let resizeTimer: number | undefined;
    const fitNow = () => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      fitAddon.fit();
      if (term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
      term.scrollToBottom();
    };
    const handleResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(fitNow, 120);
    };

    const obs = new ResizeObserver(handleResize);
    obs.observe(el);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);

    // xterm measures glyph width once; re-measure after the Nerd Font finishes loading.
    let disposed = false;
    Promise.all([
      document.fonts.load(`${TERMINAL_FONT_SIZE}px "JetBrainsMono Nerd Font Mono"`),
      document.fonts.load(`bold ${TERMINAL_FONT_SIZE}px "JetBrainsMono Nerd Font Mono"`),
    ])
      .catch(() => undefined)
      .then(() => {
        if (disposed) return;
        // Setting an unchanged value is a no-op in xterm, so toggle to force a re-measure.
        term.options.fontFamily = "monospace";
        term.options.fontFamily = TERMINAL_FONT_FAMILY;
        fitNow();
      });

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      textarea?.removeEventListener("focus", onFocus);
      textarea?.removeEventListener("blur", onBlur);
      setFocused(false);
      obs.disconnect();
      vv?.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
      sendRef.current = null;
      termRef.current = null;
      dataDisp.dispose();
      ws.close();
      term.dispose();
    };
  }, [sessionId]);

  const pinnedStyle: CSSProperties | undefined = pinned
    ? {
        position: "fixed",
        left: 0,
        right: 0,
        top: viewport.top,
        height: viewport.height,
        zIndex: 60,
        padding: "6px max(6px, env(safe-area-inset-right)) 6px max(6px, env(safe-area-inset-left))",
      }
    : undefined;

  return (
    <div
      style={pinnedStyle}
      className={`flex h-full w-full flex-col gap-1.5 ${pinned ? "bg-zinc-950" : ""}`}
    >
      <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 p-2">
        <div ref={containerRef} className="h-full w-full" />
      </div>
      {touch && (
        <div className="flex shrink-0 gap-1.5 overflow-x-auto scrollbar-none">
          {KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              tabIndex={-1}
              onPointerDown={(e) => {
                e.preventDefault();
                void pressKey(k);
              }}
              onMouseDown={(e) => e.preventDefault()}
              className={`min-h-10 min-w-10 shrink-0 select-none rounded-lg border px-3 font-mono text-caption ${
                k.action === "ctrl" && ctrl
                  ? "border-indigo-500 bg-accent text-surface"
                  : "border-zinc-700 bg-zinc-800 text-zinc-200 active:bg-zinc-700"
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

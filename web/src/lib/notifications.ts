import type { AttentionItem } from "../types";

export interface NotificationPrefs {
  desktopEnabled: boolean;
  soundEnabled: boolean;
  onlyWhenUnfocused: boolean;
  /** In-app toast for alerts that arrive while the tab is in focus. */
  toastEnabled: boolean;
}

const PREFS_KEY = "wb.attention.prefs";

const DEFAULT_PREFS: NotificationPrefs = {
  desktopEnabled: true,
  soundEnabled: true,
  onlyWhenUnfocused: true,
  toastEnabled: true,
};

export function loadNotificationPrefs(): NotificationPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function notificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** Plays a soft two-tone chime via Web Audio API (zero external audio files). */
export function playAlertChime(severity: "urgent" | "warning" | "info" = "urgent"): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = severity === "urgent" ? [660, 880] : [523.25, 659.25];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // autoplay or audio context blocked
  }
}

/** Updates the PWA app icon badge (the shell owns document.title, FR-6). */
export function updateAppBadges(activeCount: number): void {
  if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (activeCount > 0 && nav.setAppBadge) {
      nav.setAppBadge(activeCount).catch(() => {});
    } else if (activeCount === 0 && nav.clearAppBadge) {
      nav.clearAppBadge().catch(() => {});
    }
  }
}

export function isAppFocused(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
}

/** Fires browser notification and/or sound chime for an incoming active alert. */
export function dispatchAlertNotification(
  item: AttentionItem,
  prefs: NotificationPrefs,
  onClick?: () => void
): void {
  if (prefs.onlyWhenUnfocused && isAppFocused()) {
    return;
  }
  if (prefs.soundEnabled) {
    playAlertChime(item.severity);
  }
  if (
    prefs.desktopEnabled &&
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted"
  ) {
    try {
      const n = new Notification(item.title, {
        body: item.subtitle,
        tag: item.key,
        icon: "/icons/icon-192.png",
      });
      n.onclick = () => {
        window.focus();
        onClick?.();
        n.close();
      };
    } catch {
      // ignore notification constructor errors
    }
  }
}

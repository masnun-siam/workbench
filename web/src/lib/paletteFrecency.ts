/**
 * Frecency for command-palette rows: what you pick often and recently ranks higher.
 * Kept in localStorage per browser (decision: no server sync).
 */

const KEY = "wb.palette.frecency";
const MAX_ENTRIES = 300;
const HALF_LIFE_DAYS = 7;

interface Entry {
  /** times picked */
  c: number;
  /** last pick, epoch ms */
  t: number;
}

type Store = Record<string, Entry>;

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function save(store: Store): void {
  try {
    const entries = Object.entries(store);
    if (entries.length > MAX_ENTRIES) {
      entries.sort((a, b) => b[1].t - a[1].t);
      store = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
    }
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // storage unavailable: ranking just won't learn
  }
}

export function recordPaletteUse(id: string, now = Date.now()): void {
  const store = load();
  const prev = store[id];
  store[id] = { c: (prev?.c ?? 0) + 1, t: now };
  save(store);
}

/** A snapshot reader, so one palette render reads storage once. */
export function frecencyReader(now = Date.now()): (id: string) => number {
  const store = load();
  return (id: string) => {
    const e = store[id];
    if (!e) return 0;
    const ageDays = Math.max(0, now - e.t) / 86_400_000;
    const weight = e.c * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    return Math.min(45, 15 * Math.log2(1 + weight));
  };
}

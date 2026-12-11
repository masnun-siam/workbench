import { useEffect, useState } from "react";

/**
 * Local state that follows a source value: it starts as `source` and resets to it whenever
 * `source` changes, but can be overridden locally in between. Used by sections whose selector
 * has extra local-only options ("Home directory", "Everything") on top of the global project.
 */
export function useFollow<T>(source: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(source);
  useEffect(() => {
    setValue(source);
  }, [source]);
  return [value, setValue];
}

const STORAGE_KEY = "wb.selectedProject";

export function loadStoredProjectId(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function storeProjectId(id: string) {
  try {
    if (id) localStorage.setItem(STORAGE_KEY, id);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Hands a prefilled task to the Tasks page's create form from another page (e.g. a meeting note). */
export interface TaskDraft {
  title: string;
  notes?: string;
  /** Registered project id; resolved to its path by the Tasks page. */
  projectId?: string;
}

const EVENT = "workbench:task-draft";
let pending: TaskDraft | null = null;

export function openTaskDraft(draft: TaskDraft) {
  pending = draft;
  window.dispatchEvent(new CustomEvent(EVENT));
}

/** Returns the waiting draft once. */
export function takeTaskDraft(): TaskDraft | null {
  const d = pending;
  pending = null;
  return d;
}

export function onTaskDraft(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

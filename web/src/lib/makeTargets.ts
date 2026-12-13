/** Make target rules for the Make page (FR-8, FR-18 page side). */

/** Targets that only print or follow output; every other target confirms first, in every Makefile. */
export const READ_ONLY_TARGETS: ReadonlySet<string> = new Set(["help", "status", "url", "logs"]);

export function isReadOnlyTarget(name: string): boolean {
  return READ_ONLY_TARGETS.has(name);
}

/** Workbench targets that stop, restart or replace the running daemon. */
export const SELF_TARGET_NOTES: Readonly<Record<string, string>> = {
  restart:
    "Workbench will stop and start again. This page loses its connection for a few seconds and reconnects by itself.",
  rebuild:
    "Workbench will rebuild, then stop and start on the new binary. This page loses its connection for a few seconds and reconnects by itself.",
  down: "Workbench will stop, and this UI goes offline. To start it again, run `make up` in a terminal.",
  up: "Workbench is already running, so this only prints its URLs.",
  dev: "This starts the hot-reload dev servers and keeps running until you stop it here.",
};

/** Targets that take Workbench itself offline. */
export const STOPS_WORKBENCH: ReadonlySet<string> = new Set(["down", "restart", "rebuild"]);

export function confirmBody(source: { is_workbench: boolean; dir: string }, target: string): string {
  const note = source.is_workbench ? SELF_TARGET_NOTES[target] : undefined;
  return note ?? `Runs \`make ${target}\` in ${source.dir}. It may change files or services.`;
}

/** Drops parenthesised fragments that name make variables (`($(LOG_FILE))`) and unescapes `\"` in a target's help text. */
export function cleanTargetDescription(s: string | null | undefined): string {
  if (!s) return "";
  let out = "";
  let depth = 0;
  let group = "";
  for (const ch of s) {
    if (depth === 0 && ch !== "(") {
      out += ch;
      continue;
    }
    group += ch;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth === 0) {
      // A top-level group: keep it unless it is (or holds) a `$(VAR)` reference.
      if (!group.includes("$(") || out.endsWith("$")) out += group;
      group = "";
    }
  }
  out += group;
  return out
    .replace(/\$\([^)]*\)/g, "")
    .replace(/\\"/g, '"')
    .replace(/\s{2,}/g, " ")
    .trim();
}

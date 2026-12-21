/**
 * Leading-character modes of the command palette.
 *   >  commands only        /  skills        @  projects
 *   #  PRs                  !  Slack         ?  ask an agent
 */

export type PaletteMode = "all" | "commands" | "skills" | "projects" | "prs" | "slack" | "agent";

export const PREFIXES: { char: string; mode: Exclude<PaletteMode, "all">; label: string }[] = [
  { char: ">", mode: "commands", label: "Commands" },
  { char: "/", mode: "skills", label: "Skills" },
  { char: "@", mode: "projects", label: "Projects" },
  { char: "#", mode: "prs", label: "PRs" },
  { char: "!", mode: "slack", label: "Slack" },
  { char: "?", mode: "agent", label: "Ask an agent" },
];

export function parsePaletteQuery(raw: string): { mode: PaletteMode; text: string } {
  const trimmedStart = raw.replace(/^\s+/, "");
  const hit = PREFIXES.find((p) => trimmedStart.startsWith(p.char));
  if (!hit) return { mode: "all", text: raw.trim() };
  return { mode: hit.mode, text: trimmedStart.slice(1).trim() };
}

export function prefixFor(mode: PaletteMode): string {
  return PREFIXES.find((p) => p.mode === mode)?.char ?? "";
}

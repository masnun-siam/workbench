/**
 * Makes a skill's template markdown readable in the Docs drawer (B-58): argument
 * placeholders become an "‹arguments›" marker and "! `cmd`" pre-run lines become "(runs: cmd)".
 */
export function cleanSkillDoc(md: string): string {
  return md
    .replace(/!\s*`([^`\n]+)`/g, (_m, cmd: string) => `(runs: \`${cmd.trim()}\`)`)
    .replace(/\$(?:ARGUMENTS\b|\d+\b|\{ARGUMENTS\})/g, "‹arguments›");
}

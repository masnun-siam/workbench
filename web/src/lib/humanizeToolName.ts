/** "mcp__workbench__prs_list" → "Prs list". */
export function humanizeToolName(name: string): string {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "").replace(/^mcp__/, "");
  const spaced = bare.replace(/[_-]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : name;
}

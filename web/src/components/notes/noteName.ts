/** A readable display name from a note's title or file name: "Weekly sync- EPS live" and "weekly_sync" read as words. */
export function tidyNoteName(name: string): string {
  return name
    .replace(/\.md$/i, "")
    .replace(/_+/g, " ")
    .replace(/(\S)- /g, "$1 - ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

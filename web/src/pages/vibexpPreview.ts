// @ui-tokens

/** Plain text of a markdown line: no emphasis marks, links, code ticks, heading hashes or list bullets. */
function stripLine(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*>+\s?/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A card preview: the body as plain text, without markdown and without a leading
 * line that only repeats the card's title (C-51).
 */
export function previewText(body: string, title = ""): string {
  const lines: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) continue;
    if (/^\s*(?:[-*_]\s*){3,}$/.test(raw) || /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(raw)) continue;
    const line = stripLine(raw);
    if (line) lines.push(line);
  }
  const t = stripLine(title).toLowerCase();
  if (t && lines.length > 0 && lines[0].toLowerCase() === t) lines.shift();
  return lines.join(" ");
}

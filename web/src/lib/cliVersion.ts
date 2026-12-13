// @ui-tokens
/**
 * The version number out of a CLI's `--version` output: "gh version 2.106.1 (2026-12-03)" → "2.106.1".
 * Falls back to the first line when no dotted number is present; null for an empty value.
 */
export function cliVersion(raw: string | null | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  const m = text.match(/\bv?(\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?)/);
  if (m) return m[1];
  return text.split("\n")[0].trim() || null;
}

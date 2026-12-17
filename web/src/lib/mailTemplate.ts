// @ui-tokens
import { formatLongDate } from "./format";

/** One `{{name}}` / `{{name|default}}` variable of a mail template. */
export interface TemplateVar {
  name: string;
  default?: string;
}

/** `{{ ... }}` up to the first `}}`, the same span the server's filler takes. */
const PLACEHOLDER = /\{\{([\s\S]*?)\}\}/g;

function parsePlaceholder(inner: string): { name: string; default?: string } {
  const i = inner.indexOf("|");
  return i < 0 ? { name: inner.trim() } : { name: inner.slice(0, i).trim(), default: inner.slice(i + 1) };
}

/**
 * Variables across one or more template texts (to, cc, bcc, subject, body): deduped, in order of first
 * appearance, never `date` (it fills itself). The first default found for a name wins.
 */
export function extractVars(template: string | readonly string[]): TemplateVar[] {
  const texts = typeof template === "string" ? [template] : template;
  const found: TemplateVar[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(PLACEHOLDER)) {
      const { name, default: def } = parsePlaceholder(m[1]);
      if (!name || name === "date") continue;
      const existing = found.find((v) => v.name === name);
      if (!existing) found.push(def === undefined ? { name } : { name, default: def });
      else if (existing.default === undefined && def !== undefined) existing.default = def;
    }
  }
  return found;
}

/**
 * Fills placeholders from `values`. A blank value falls back to the inline default; a variable with
 * neither stays as `{{name}}` so the caller can see it is unfilled. `{{date}}` becomes today.
 */
export function fill(template: string, values: Record<string, string>, today: Date = new Date()): string {
  return template.replace(PLACEHOLDER, (whole, inner: string) => {
    const { name, default: def } = parsePlaceholder(inner);
    const given = values[name];
    if (given !== undefined && given.trim() !== "") return given;
    if (name === "date") return formatLongDate(today);
    if (def !== undefined) return def;
    return whole;
  });
}

/** "client_name" -> "Client name". */
export function humanize(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : name;
}

/** Splits an address list typed or pasted with commas, semicolons or newlines. */
export function parseAddrs(text: string): string[] {
  return text
    .split(/[,;\n\r]+/)
    .map((a) => a.trim())
    .filter(Boolean);
}

/** The server's rule: one `@`, a dotted domain, no spaces or angle brackets. */
export function isValidEmail(addr: string): boolean {
  const s = addr.trim();
  if (!s || /[\s<>,;]/.test(s)) return false;
  const at = s.indexOf("@");
  if (at <= 0 || s.indexOf("@", at + 1) >= 0) return false;
  const domain = s.slice(at + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".") && !domain.includes("..");
}

/** True while any `{{...}}` is left in `text`. */
export function hasPlaceholder(text: string): boolean {
  return text.includes("{{");
}

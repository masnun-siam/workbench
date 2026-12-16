import type { ProjectRecord } from "../types";

/** The `owner/repo` slugs a product project's `repos_json` lists. */
export function extractProductRepoSlugs(reposJson?: string | null): string[] {
  if (!reposJson) return [];
  try {
    const parsed = JSON.parse(reposJson) as unknown;
    const out: string[] = [];
    const pushSlug = (s?: unknown) => {
      if (typeof s === "string" && s.includes("/") && !out.includes(s)) {
        out.push(s);
      }
    };
    const collectEntry = (val: unknown, keyHint?: string) => {
      if (typeof val === "string") {
        pushSlug(val);
      } else if (val && typeof val === "object") {
        const obj = val as Record<string, unknown>;
        const gh = obj.github ?? obj.repo ?? obj.github_repo;
        if (typeof gh === "string") pushSlug(gh);
        else if (keyHint) pushSlug(keyHint);
      }
    };
    if (Array.isArray(parsed)) {
      parsed.forEach((item) => collectEntry(item));
    } else if (parsed && typeof parsed === "object") {
      const map = parsed as Record<string, unknown>;
      if (Array.isArray(map.repos)) {
        map.repos.forEach((item) => collectEntry(item));
      } else {
        Object.entries(map).forEach(([k, v]) => collectEntry(v, k));
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * The project that owns GitHub repo `repo` (case-insensitive): the preferred project if it
 * owns it, else a project whose primary repo it is, else a product listing it. Null when none does.
 */
export function projectForRepo(
  projects: ProjectRecord[],
  repo: string,
  preferId?: string | null
): ProjectRecord | null {
  const want = repo.toLowerCase();
  const primary = (p: ProjectRecord) => (p.github_repo ?? "").toLowerCase() === want;
  const listed = (p: ProjectRecord) => extractProductRepoSlugs(p.repos_json).some((r) => r.toLowerCase() === want);
  const preferred = preferId ? projects.find((p) => p.id === preferId) : undefined;
  if (preferred && (primary(preferred) || listed(preferred))) return preferred;
  return projects.find(primary) ?? projects.find(listed) ?? null;
}

import { describe, expect, it } from "vitest";
import { projectForRepo } from "./projectRepos";
import type { ProjectRecord } from "../types";

const p = (id: string, extra: Partial<ProjectRecord>): ProjectRecord =>
  ({ id, name: id, path: `/${id}`, kind: "repo", discovered_auto: 0, pinned: 0, created_at: "", ...extra }) as ProjectRecord;

describe("projectForRepo", () => {
  const web = p("web", { github_repo: "acme/web" });
  const docs = p("docs", { kind: "product_docs", repos_json: JSON.stringify({ repos: [{ github: "acme/web" }, "acme/api"] }) });
  const projects = [docs, web];
  it("prefers the primary-repo project", () => expect(projectForRepo(projects, "Acme/Web")?.id).toBe("web"));
  it("keeps the selected project when it owns the repo", () => expect(projectForRepo(projects, "acme/web", "docs")?.id).toBe("docs"));
  it("falls back to a product listing the repo", () => expect(projectForRepo(projects, "acme/api", "web")?.id).toBe("docs"));
  it("is null for an unknown repo", () => expect(projectForRepo(projects, "x/y")).toBeNull());
});

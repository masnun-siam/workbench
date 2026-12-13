import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "../../scripts/check-styles.mjs");
const OPT = "// @ui-tokens\n";

let dirs: string[] = [];
afterEach(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  dirs = [];
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "check-styles-"));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

function run(root: string, ...extra: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", root, ...extra], { cwd: root, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("check-styles.mjs", () => {
  it.each([
    ["sub-12px text", `<span className="text-[10px]">x</span>`, /a\.tsx:2: text-\[10px\] is below 12px; use text-caption/],
    ["sub-12px rem", `<span className="text-[0.65rem]">x</span>`, /a\.tsx:2: text-\[0\.65rem\] is below 0\.75rem/],
    ["11px outside a kbd", `<span className="text-[11px]">⌘K</span>`, /a\.tsx:2: text-\[11px\] is below 12px/],
    ["text-hint outside a kbd", `<div className="text-hint">x</div>`, /a\.tsx:2: text-hint \(11px\) is only for <kbd>/],
    ["raw palette class", `<div className="hover:bg-zinc-800/60">x</div>`, /a\.tsx:2: raw palette class hover:bg-zinc-800\/60; use a token: bg-surface or bg-raised/],
    ["raw accent class", `<p className="text-rose-400">x</p>`, /raw palette class text-rose-400; use a token: text-danger/],
    ["window.confirm", `if (window.confirm("sure?")) go();`, /a\.tsx:2: window\.confirm is not allowed here; use useConfirm\(\)/],
    ["toLocaleString", `const s = n.toLocaleString();`, /toLocaleString is not allowed here; use formatNumber/],
    ["toLocaleDateString", `const s = d.toLocaleDateString();`, /toLocaleDateString is not allowed here/],
    ["toLocaleTimeString", `const s = d.toLocaleTimeString();`, /toLocaleTimeString is not allowed here/],
    ["Intl.DateTimeFormat", `const f = new Intl.DateTimeFormat("en");`, /Intl\.DateTimeFormat is not allowed here; use lib\/format/],
  ])("an opted-in file fails for %s, naming file, line, class and the token to use", (_rule, line, message) => {
    const root = tree({ "a.tsx": `${OPT}${line}\n` });
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(message);
  });

  it("the same files without the first-line comment pass (outside git)", () => {
    const root = tree({
      "a.tsx": `<div className="text-[10px] bg-zinc-800">x</div>\nwindow.confirm("x"); d.toLocaleString();\n`,
    });
    const r = run(root);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/no git merge base with main; skipped/);
  });

  it("a <kbd> chip may use text-hint or text-[11px], even across lines", () => {
    const root = tree({
      "a.tsx": `${OPT}<kbd className="text-hint text-fg-muted">⌘K</kbd>\n<kbd\n  className="text-[11px]"\n>Esc</kbd>\n`,
    });
    expect(run(root)).toMatchObject({ code: 0 });
  });

  it("10px is not allowed even inside a <kbd>", () => {
    const root = tree({ "a.tsx": `${OPT}<kbd className="text-[10px]">⌘K</kbd>\n` });
    expect(run(root).code).toBe(1);
  });

  it("the comment only counts on the first line", () => {
    const root = tree({ "a.tsx": `import x from "y";\n${OPT}<div className="bg-zinc-800" />\n` });
    expect(run(root).code).toBe(0);
  });

  it("test files are not scanned", () => {
    const root = tree({ "a.test.tsx": `${OPT}<div className="bg-zinc-800 text-[9px]" />\n` });
    expect(run(root).code).toBe(0);
  });

  describe("in a git repository", () => {
    function repo(): string {
      const root = tree({ "old.tsx": `<span className="text-[10px]">legacy</span>\n` });
      const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
      g("init", "-q", "-b", "main");
      g("-c", "user.email=t@example.com", "-c", "user.name=t", "add", ".");
      g("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "base");
      g("checkout", "-q", "-b", "feature");
      return root;
    }

    it("existing sub-12px lines pass; a line added since the merge base with main fails", () => {
      const root = repo();
      expect(run(root).code).toBe(0);
      writeFileSync(join(root, "old.tsx"), `<span className="text-[10px]">legacy</span>\n<b className="text-[11px]">new</b>\n`);
      const r = run(root);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/old\.tsx:2: text-\[11px\] is below 12px.*\(new line\)/);
      expect(r.out).not.toMatch(/old\.tsx:1/);
    });

    it("a new untracked file counts as added; palette classes stay allowed without the comment", () => {
      const root = repo();
      writeFileSync(join(root, "new.tsx"), `<div className="bg-zinc-900 text-[9px]" />\n`);
      const r = run(root);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/new\.tsx:1: text-\[9px\]/);
      expect(r.out).not.toMatch(/palette/);
    });
  });

  it("passes on the current tree", () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

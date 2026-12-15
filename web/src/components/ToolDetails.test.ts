import { describe, expect, it } from "vitest";
import { describeToolInput, formatToolOutput, humanizeKey, toReadable } from "./ToolDetails";

describe("humanizeKey", () => {
  it("splits snake and camel case", () => {
    expect(humanizeKey("file_path")).toBe("file path");
    expect(humanizeKey("TargetFile")).toBe("target file");
  });
});

describe("describeToolInput", () => {
  it("renders an Edit as path + diff", () => {
    const f = describeToolInput({ file_path: "/a/b.ts", old_string: "x", new_string: "y", replace_all: false });
    expect(f).toEqual([
      { kind: "path", label: "file path", value: "/a/b.ts" },
      { kind: "inline", label: "replace all", value: "false" },
      { kind: "diff", label: "change", before: "x", after: "y" },
    ]);
  });

  it("puts long or multi-line strings in a block and nested values in an outline", () => {
    const f = describeToolInput({ skill: "vibexp:prime", content: "a\nb", opts: { depth: 2, tags: ["x"] } });
    expect(f[0]).toEqual({ kind: "inline", label: "skill", value: "vibexp:prime" });
    expect(f[1]).toEqual({ kind: "block", label: "content", value: "a\nb" });
    expect(f[2]).toEqual({ kind: "block", label: "opts", value: "depth: 2\ntags:\n  - x" });
  });

  it("skips empty values and handles non-objects", () => {
    expect(describeToolInput({ a: null, b: "" })).toEqual([]);
    expect(describeToolInput(undefined)).toEqual([]);
    expect(describeToolInput("hi")).toEqual([{ kind: "block", label: "input", value: "hi" }]);
  });
});

describe("toReadable / formatToolOutput", () => {
  it("outlines objects and arrays without JSON punctuation", () => {
    expect(toReadable({ a: 1, list: [{ id: 1, name: "n" }], empty: [] })).toBe(
      "a: 1\nlist:\n  - id: 1\n    name: n\nempty: (none)"
    );
  });

  it("formats JSON output and leaves plain text alone", () => {
    expect(formatToolOutput('{"ok":true,"items":["a","b"]}')).toBe("ok: true\nitems:\n  - a\n  - b");
    expect(formatToolOutput("plain {text}")).toBe("plain {text}");
    expect(formatToolOutput("{not json")).toBe("{not json");
  });
});

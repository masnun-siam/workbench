// @ui-tokens
import { describe, expect, it } from "vitest";
import { cliVersion } from "./cliVersion";

describe("cliVersion", () => {
  it("extracts the number from a version banner", () => {
    expect(cliVersion("gh version 2.106.1 (2026-12-03)")).toBe("2.106.1");
    expect(cliVersion("git version 2.45.0")).toBe("2.45.0");
    expect(cliVersion("v1.4.2")).toBe("1.4.2");
    expect(cliVersion("jev 0.9.0-beta.1\nbuilt today")).toBe("0.9.0-beta.1");
  });
  it("falls back to the first line, and null when empty", () => {
    expect(cliVersion("unknown\nsecond")).toBe("unknown");
    expect(cliVersion("  ")).toBeNull();
    expect(cliVersion(null)).toBeNull();
  });
});

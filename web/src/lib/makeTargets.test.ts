import { describe, expect, it } from "vitest";
import { cleanTargetDescription, confirmBody, isReadOnlyTarget } from "./makeTargets";

const WORKBENCH_TARGETS = [
  "help", "setup", "up", "down", "restart", "status", "logs", "url", "build", "rebuild",
  "dev", "test", "https-up", "https-down", "android-build", "android-install", "android-release",
  "android-install-release", "android-keystore", "android-publish",
];

describe("isReadOnlyTarget", () => {
  it("classifies the 20 Workbench targets: 4 read-only, 16 confirm", () => {
    const ro = WORKBENCH_TARGETS.filter(isReadOnlyTarget);
    expect(ro.sort()).toEqual(["help", "logs", "status", "url"]);
    expect(WORKBENCH_TARGETS.length - ro.length).toBe(16);
  });
  it("applies by name to project Makefiles too", () => {
    expect(isReadOnlyTarget("build")).toBe(false);
  });
});

describe("confirmBody", () => {
  it("uses the self-target note for Workbench", () => {
    expect(confirmBody({ is_workbench: true, dir: "/wb" }, "down")).toMatch(/UI goes offline/);
  });
  it("falls back to a generic line naming the dir", () => {
    expect(confirmBody({ is_workbench: false, dir: "/repo" }, "down")).toBe(
      "Runs `make down` in /repo. It may change files or services."
    );
    expect(confirmBody({ is_workbench: true, dir: "/wb" }, "test")).toMatch(/in \/wb/);
  });
});

describe("cleanTargetDescription", () => {
  it("drops make variables and unescapes quotes", () => {
    expect(cleanTargetDescription("Tail server logs ($(LOG_FILE))")).toBe("Tail server logs");
    expect(
      cleanTargetDescription('Build + verify release-signed APK and publish it for OTA (NOTES=\\"...\\" optional)')
    ).toBe('Build + verify release-signed APK and publish it for OTA (NOTES="..." optional)');
    expect(cleanTargetDescription("Start daemon (default HOST=$(HOST), PORT=$(PORT))")).toBe(
      "Start daemon"
    );
  });
  it("returns empty for no description", () => {
    expect(cleanTargetDescription(undefined)).toBe("");
  });
});

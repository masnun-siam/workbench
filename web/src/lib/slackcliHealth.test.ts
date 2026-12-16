import { describe, expect, it } from "vitest";
import { slackcliSummary } from "./slackcliHealth";

describe("slackcliSummary", () => {
  it("flags a missing install and an expired login", () => {
    expect(slackcliSummary({ installed: false }).tone).toBe("danger");
    expect(slackcliSummary({ installed: true, auth_ok: false }).text).toContain("slackcli auth login-auto");
  });
  it("describes a healthy login and a pending update", () => {
    expect(slackcliSummary({ installed: true, auth_ok: true, workspace_name: "Acme", auth_type: "browser", update_available: false })).toEqual({
      tone: "ok",
      text: "Signed in to Acme · browser",
    });
    const u = slackcliSummary({ installed: true, auth_ok: true, update_available: true, latest_version: "0.22.0" });
    expect(u.tone).toBe("warning");
    expect(u.text).toContain("0.22.0");
  });
  it("treats an unknown update check as unknown", () => {
    expect(slackcliSummary({ installed: true, auth_ok: true, update_available: null }).text).toContain("unknown");
    expect(slackcliSummary(undefined).tone).toBe("muted");
  });
});

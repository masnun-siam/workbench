import { afterEach, describe, expect, it, vi } from "vitest";
import { api, bootstrapTokenFromUrl, getStoredToken, setStoredToken, verifyToken, withAuthQuery } from "./api";

const KEY = "workbench_bearer_token";

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("token storage", () => {
  it("round-trips a token under workbench_bearer_token, trimmed", () => {
    setStoredToken("  abc123  ");
    expect(localStorage.getItem(KEY)).toBe("abc123");
    expect(getStoredToken()).toBe("abc123");
  });

  it("removes the token when given a blank one", () => {
    setStoredToken("abc123");
    setStoredToken("   ");
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(getStoredToken()).toBe("");
  });
});

describe("bootstrapTokenFromUrl", () => {
  it("stores ?token= and strips it from the URL, keeping other params and the hash", () => {
    window.history.replaceState({}, "", "/?tab=runs&token=t0k&run=r1#x");
    bootstrapTokenFromUrl();
    expect(getStoredToken()).toBe("t0k");
    expect(window.location.search).toBe("?tab=runs&run=r1");
    expect(window.location.hash).toBe("#x");
  });

  it("leaves storage and URL alone when ?token= is blank", () => {
    setStoredToken("existing");
    window.history.replaceState({}, "", "/?token=%20&tab=home");
    bootstrapTokenFromUrl();
    expect(getStoredToken()).toBe("existing");
    expect(window.location.search).toBe("?token=%20&tab=home");
  });
});

describe("withAuthQuery", () => {
  it("returns the URL unchanged without a token", () => {
    expect(withAuthQuery("/api/attention/stream")).toBe("/api/attention/stream");
  });

  it("appends ?token= or &token=, encoded", () => {
    setStoredToken("a b&c");
    expect(withAuthQuery("/api/x")).toBe("/api/x?token=a%20b%26c");
    expect(withAuthQuery("/api/x?y=1")).toBe("/api/x?y=1&token=a%20b%26c");
  });
});

describe("verifyToken", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const respond = (status: number) => {
    globalThis.fetch = vi.fn(async () => new Response("{}", { status })) as typeof fetch;
  };

  it("maps 200 to ok, 401 to rejected and a network error to unreachable", async () => {
    respond(200);
    expect(await verifyToken("t")).toBe("ok");
    respond(401);
    expect(await verifyToken("t")).toBe("rejected");
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect(await verifyToken("t")).toBe("unreachable");
  });

  it("sends the typed token without storing it", async () => {
    respond(200);
    setStoredToken("");
    await verifyToken(" typed ");
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/health", { headers: { Authorization: "Bearer typed" } });
    expect(getStoredToken()).toBe("");
  });
});

describe("projectIssuesPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stub = (headers: Record<string, string>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([{ number: 1 }]), { status: 200, headers }))
    );

  it("reports truncated when X-Result-Truncated is true", async () => {
    stub({ "X-Result-Truncated": "true" });
    const res = await api.projectIssuesPage("p1");
    expect(res.truncated).toBe(true);
    expect(res.issues).toHaveLength(1);
  });

  it("reports not truncated without the header", async () => {
    stub({});
    expect((await api.projectIssuesPage("p1", { state: "open" })).truncated).toBe(false);
  });
});

import type { Page, Request, Route } from "@playwright/test";
import { FIXTURE_PROJECT_ID, shellFixtures } from "../fixtures/shell";

/** A request the page sent to `/api/**`, as recorded by `mockApi`. */
export interface MockRequest {
  method: string;
  url: string;
  /** Path without the query string, e.g. `/api/make/run`. */
  path: string;
  query: URLSearchParams;
  /** The body parsed as JSON; the raw text when it is not JSON; null without a body. */
  body: unknown;
  headers: Record<string, string>;
}

/**
 * A full response. `json` or `body` gives the payload; `sse` serves a list of
 * events as `text/event-stream` (each as `data: <json>`), with a one-day `retry`
 * so `EventSource` does not reconnect in a loop once the list is done.
 */
export interface ResponseDescriptor {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  body?: string;
  sse?: unknown[];
}

/** Builds the response from the request: plain JSON or a response descriptor. */
export type MockHandler = (request: MockRequest) => unknown;

/** A fixture: plain JSON, a function of the request, or a response descriptor. */
export type FixtureValue = MockHandler | ResponseDescriptor | object | string | number | boolean | null;

/** Fixtures keyed `"METHOD /api/path"`; a `*` path segment matches any one segment. */
export type Fixtures = Record<string, FixtureValue>;

const DESCRIPTOR = Symbol("mockApi.response");
const DESCRIPTOR_KEYS = new Set(["status", "headers", "json", "body", "sse"]);

/**
 * Marks a value as a response descriptor. Plain objects with only descriptor keys
 * and one of `json`, `body` or `sse` are read as descriptors too; use `respond()`
 * when that is ambiguous (for example a payload whose only key is `status`).
 */
export function respond(descriptor: ResponseDescriptor): ResponseDescriptor {
  return Object.assign({ [DESCRIPTOR]: true }, descriptor);
}

function isDescriptor(value: unknown): value is ResponseDescriptor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (DESCRIPTOR in value) return true;
  const keys = Object.keys(value);
  return (
    keys.length > 0 &&
    keys.every((k) => DESCRIPTOR_KEYS.has(k)) &&
    keys.some((k) => k === "json" || k === "body" || k === "sse")
  );
}

/** Serves events as one `text/event-stream` body. */
export function sseBody(events: unknown[]): string {
  return ["retry: 86400000\n\n", ...events.map((e) => `data: ${JSON.stringify(e)}\n\n`)].join("");
}

export interface MockCalls {
  /** Requests matching `"METHOD /api/path"` (same matching as fixtures), in order. */
  of(key: string): MockRequest[];
  /** Every recorded `/api/**` request, in order. */
  all: MockRequest[];
  /** `"METHOD /path"` of each request no fixture or override answered (and each blocked external request). */
  unmatched: string[];
}

export interface MockApiOptions {
  /** Value seeded into `wb.theme` (#5's theme store). Default `"system"`, so `colorScheme` decides. */
  theme?: "system" | "dark" | "light";
  /** Seeded selected project id (`wb.selectedProject`). Default the fixture project. */
  projectId?: string;
  /** Bearer token seeded into `workbench_bearer_token`. */
  token?: string;
}

export const FIXTURE_TOKEN = "test-token";

function keyMatches(pattern: string, method: string, path: string): boolean {
  const sp = pattern.indexOf(" ");
  if (sp < 0) return false;
  if (pattern.slice(0, sp).toUpperCase() !== method) return false;
  const want = pattern.slice(sp + 1).split("/");
  const got = path.split("/");
  if (want.length !== got.length) return false;
  return want.every((seg, i) => seg === "*" || seg === got[i]);
}

/** Exact keys win over wildcard keys; among wildcards, the most literal segments win. */
function findFixture(fixtures: Fixtures, method: string, path: string): FixtureValue | typeof NONE {
  const exact = `${method} ${path}`;
  if (Object.prototype.hasOwnProperty.call(fixtures, exact)) return fixtures[exact];
  let best: string | null = null;
  let bestScore = -1;
  for (const key of Object.keys(fixtures)) {
    if (!key.includes("*") || !keyMatches(key, method, path)) continue;
    const score = key.split("/").filter((s) => s !== "*").length;
    if (score > bestScore) {
      best = key;
      bestScore = score;
    }
  }
  return best === null ? NONE : fixtures[best];
}

const NONE = Symbol("none");

function parseBody(request: Request): unknown {
  const text = request.postData();
  if (text == null || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function fulfill(route: Route, value: unknown): Promise<void> {
  if (isDescriptor(value)) {
    const headers = { ...(value.headers ?? {}) };
    if (value.sse) {
      await route.fulfill({
        status: value.status ?? 200,
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...headers },
        body: sseBody(value.sse),
      });
      return;
    }
    if (value.body !== undefined) {
      await route.fulfill({ status: value.status ?? 200, headers, body: value.body });
      return;
    }
    await route.fulfill({
      status: value.status ?? 200,
      headers: { "Content-Type": "application/json", ...headers },
      body: value.json === undefined ? "" : JSON.stringify(value.json),
    });
    return;
  }
  await route.fulfill({
    status: 200,
    headers: { "Content-Type": "application/json" },
    body: value === undefined ? "" : JSON.stringify(value),
  });
}

/**
 * Answers every `/api/**` request from fixtures, blocks `/ws/**` sockets and any
 * request to another origin, and seeds the bearer token, the selected project and
 * the theme in `localStorage`. Call it before `page.goto`.
 *
 * `overrides` win over the shell fixtures. A request with no fixture is answered
 * `404 {"error":"unmocked"}` and listed in `calls.unmatched`; a `.../stream` path
 * with no fixture gets an empty SSE body instead.
 */
export async function mockApi(
  page: Page,
  overrides: Fixtures = {},
  options: MockApiOptions = {},
): Promise<MockCalls> {
  const fixtures: Fixtures = { ...shellFixtures, ...overrides };
  const all: MockRequest[] = [];
  const unmatched: string[] = [];

  await page.addInitScript(
    ({ token, projectId, theme }) => {
      // Seed once per page; a test that changes these keeps its change across reloads.
      const seed = (k: string, v: string) => {
        if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
      };
      seed("workbench_bearer_token", token);
      seed("wb.selectedProject", projectId);
      seed("wb.theme", theme);
    },
    {
      token: options.token ?? FIXTURE_TOKEN,
      projectId: options.projectId ?? FIXTURE_PROJECT_ID,
      theme: options.theme ?? "system",
    },
  );

  // Anything leaving the preview origin is blocked and reported (fonts, CDNs, analytics).
  await page.route(
    (url) => /^https?:$/.test(url.protocol) && url.hostname !== "127.0.0.1" && url.hostname !== "localhost",
    async (route) => {
      const req = route.request();
      unmatched.push(`${req.method()} ${req.url()}`);
      await route.abort("blockedbyclient");
    },
  );

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method().toUpperCase();
    const recorded: MockRequest = {
      method,
      url: req.url(),
      path: url.pathname,
      query: url.searchParams,
      body: parseBody(req),
      headers: await req.allHeaders(),
    };
    all.push(recorded);

    const found = findFixture(fixtures, method, url.pathname);
    if (found === NONE) {
      if (url.pathname.endsWith("/stream")) {
        await fulfill(route, respond({ sse: [] }));
        return;
      }
      unmatched.push(`${method} ${url.pathname}`);
      await fulfill(route, respond({ status: 404, json: { error: "unmocked" } }));
      return;
    }
    const value = typeof found === "function" ? await found(recorded) : found;
    await fulfill(route, value);
  });

  // PTY and dictation sockets: accept and stay silent, never reach a server.
  await page.routeWebSocket(/\/ws\//, () => {});

  return {
    of: (key: string) => all.filter((r) => keyMatches(key, r.method, r.path)),
    all,
    unmatched,
  };
}

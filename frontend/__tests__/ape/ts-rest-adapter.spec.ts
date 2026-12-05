import { initContract } from "@ts-rest/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("../../src/ts/auth/system", () => ({
  getIdToken: vi.fn(async () => "test-token"),
}));

vi.mock("../../src/ts/states/banners", () => ({
  addBanner: vi.fn(),
}));

import { buildClient } from "../../src/ts/ape/adapters/ts-rest-adapter";
import { ACCESS_SESSION_EXPIRED_MESSAGE } from "../../src/ts/utils/access-session";

const c = initContract();
const testContract = c.router({
  saveResult: {
    method: "POST",
    path: "/results",
    body: z.object({ wpm: z.number() }),
    responses: {
      200: z.object({
        message: z.string(),
        data: z.object({ id: z.string() }),
      }),
      401: z.object({ message: z.string() }),
      500: z.object({ message: z.string() }),
    },
  },
});

function makeOpaqueRedirectResponse(): Response {
  const res = new Response(null, { status: 200 });
  Object.defineProperty(res, "type", { value: "opaqueredirect" });
  Object.defineProperty(res, "status", { value: 0 });
  Object.defineProperty(res, "ok", { value: false });
  return res;
}

describe("ape/adapters/ts-rest-adapter", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("passes redirect: 'manual' and credentials: 'include' and parses normal JSON responses", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "ok", data: { id: "r1" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = buildClient(testContract, "/api", 5_000);
    const res = await client.saveResult({ body: { wpm: 120 } });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/results");
    expect(init.credentials).toBe("include");
    expect(init.redirect).toBe("manual");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: "ok", data: { id: "r1" } });
  });

  it("turns opaqueredirect responses into a 401 session-expired response", async () => {
    const fetchMock = vi.fn(async () => makeOpaqueRedirectResponse());
    vi.stubGlobal("fetch", fetchMock);

    const client = buildClient(testContract, "/api", 5_000);
    const res = await client.saveResult({ body: { wpm: 120 } });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: ACCESS_SESSION_EXPIRED_MESSAGE });
  });

  it("turns 302/303 redirects to Cloudflare Access into a 401 session-expired response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            Location:
              "https://beavertype.cloudflareaccess.com/cdn-cgi/access/login/beavertype.com",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: {
            Location: "/cdn-cgi/access/login?kid=abc",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = buildClient(testContract, "/api", 5_000);

    const res302 = await client.saveResult({ body: { wpm: 120 } });
    expect(res302.status).toBe(401);
    expect(res302.body).toEqual({ message: ACCESS_SESSION_EXPIRED_MESSAGE });

    const res303 = await client.saveResult({ body: { wpm: 120 } });
    expect(res303.status).toBe(401);
    expect(res303.body).toEqual({ message: ACCESS_SESSION_EXPIRED_MESSAGE });
  });

  it("does not misclassify a non-Access 302 redirect as session expiry", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("Moved", {
          status: 302,
          headers: {
            "Content-Type": "text/plain",
            Location: "https://example.com/other",
          },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = buildClient(testContract, "/api", 5_000);
    const res = await client.saveResult({ body: { wpm: 120 } });

    expect(res.status).toBe(302);
    expect(res.body).toBe("Moved");
  });

  it("still returns 500 with error message on genuine network failure", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = buildClient(testContract, "http://localhost:5005", 5_000);
    const res = await client.saveResult({ body: { wpm: 120 } });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Failed to fetch" });
  });
});

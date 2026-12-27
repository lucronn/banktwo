import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/server.js";
import { loadConfig, type Config } from "../src/config.js";
import { ConnectorError } from "../src/errors.js";

const config: Config = {
  host: "127.0.0.1", port: 3001, upstreamBaseUrl: "https://autoapitwo.test",
  publicBaseUrl: "https://banktwo.cars.tk",
  requestTimeoutMs: 500, retryAttempts: 3, retryDelayMs: 0, retryAfterCapSeconds: 0,
  maxResponseBytes: 1024, maxCacheEntries: 8, maxCacheBytes: 4096, maxConcurrentUpstream: 2,
  cacheTtlSeconds: 60, maxClientRequestsPerWindow: 10, clientRateWindowSeconds: 60,
  opaqueRefSecret: "test-secret-with-at-least-thirty-two-bytes",
};
const apps: FastifyInstance[] = [];
async function app(fetcher: typeof fetch = fetch, verifyApiKey = async () => true) {
  const instance = await createApp(config, fetcher, verifyApiKey);
  apps.push(instance);
  return instance;
}
const callerToken = "adk_banktwo_fixture";
async function get(instance: FastifyInstance, url: string) {
  return instance.inject({ url, headers: { authorization: `Bearer ${callerToken}` } });
}
afterEach(async () => { await Promise.all(apps.splice(0).map((instance) => instance.close())); });

describe("Direct upstream authorization", () => {
  const providerToken = "fixture-provider-token";
  const direct = loadConfig({
    UPSTREAM_BASE_URL: config.upstreamBaseUrl,
    UPSTREAM_BEARER_TOKEN: providerToken,
    RETRY_DELAY_MS: "0",
  });

  it("accepts a provider token for an explicit HTTPS origin and keeps it optional", () => {
    expect(direct.upstreamBearerToken).toBe(providerToken);
    expect(loadConfig({}).upstreamBearerToken).toBeUndefined();
    expect(loadConfig({ UPSTREAM_BASE_URL: "http://127.0.0.1:3103" }).upstreamBearerToken).toBeUndefined();
  });

  it.each([
    undefined,
    "  ",
    "https://autoapitwo.vercel.app",
    "https://AUTOAPITWO.vercel.app:443/",
    "https://autoapitwo.vercel.app.",
    "http://127.0.0.1:3103",
  ])("rejects a provider token for upstream %s", (origin) => {
    expect(() => loadConfig({ UPSTREAM_BASE_URL: origin, UPSTREAM_BEARER_TOKEN: providerToken })).toThrow();
  });

  it.each([" ", "\t", "\n"])("rejects whitespace inside a provider token (%j)", (separator) => {
    expect(() => loadConfig({
      UPSTREAM_BASE_URL: config.upstreamBaseUrl,
      UPSTREAM_BEARER_TOKEN: `fixture${separator}token`,
    })).toThrow();
  });

  async function catalog(providerResponse: Response, settings: Config = direct) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(providerResponse);
    const instance = await createApp(settings, fetcher, async (token) => token === callerToken);
    apps.push(instance);
    const reply = await get(instance, "/v1/catalog/years");

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe(`${settings.upstreamBaseUrl}/api/v1/fleet/years`);
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    headers.forEach((value) => expect(value).not.toContain(callerToken));
    const visible = JSON.stringify([reply.headers, reply.body]);
    expect(visible).not.toContain(providerToken);
    expect(visible).not.toContain(callerToken);
    return { reply, headers };
  }

  it("uses only the provider token upstream after checking the caller key", async () => {
    const { reply, headers } = await catalog(Response.json([{ year: "2022" }]));
    expect(reply.statusCode).toBe(200);
    expect(reply.json().items).toMatchObject([{ year: 2022 }]);
    expect(headers.get("authorization")).toBe(`Bearer ${providerToken}`);
  });

  it("omits upstream authorization when the provider token is unset", async () => {
    const { reply, headers } = await catalog(Response.json([{ year: "2022" }]), config);
    expect(reply.statusCode).toBe(200);
    expect(headers.has("authorization")).toBe(false);
  });

  it("refuses a redirect without following or forwarding it", async () => {
    const { reply } = await catalog(new Response(null, {
      status: 302,
      headers: { location: "https://redirect.test/years" },
    }));
    expect(reply.statusCode).toBe(502);
    expect(reply.headers.location).toBeUndefined();
    expect(reply.body).not.toContain("redirect.test");
  });

  it.each([401, 403])("returns one sanitized provider failure for HTTP %i", async (status) => {
    const { reply, headers } = await catalog(new Response(`private diagnostic: ${providerToken}`, { status }));
    expect(headers.get("authorization")).toBe(`Bearer ${providerToken}`);
    expect(reply.statusCode).toBe(502);
    expect(reply.json().error.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(reply.body).not.toContain("private diagnostic");
    expect(reply.json().error).not.toHaveProperty("upstream_status");
  });
});

describe("Banktwo read-only connector", () => {
  it.each(["", "&binary=true"])("returns thumbnail bytes without attempting JSON parsing (%s)", async (flag) => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const instance = await app(vi.fn(async () => new Response(bytes, { headers: { "content-type": "image/jpeg" } })) as typeof fetch);
    const path = encodeURIComponent("/api/v1/content/carids/12/thumbnails/a");
    const response = await get(instance, `/v1/content/carids/12/resource?path=${path}${flag}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("image/jpeg");
    expect(response.rawPayload).toEqual(bytes);
  });

  it("requires an API key before any catalog or article source work", async () => {
    const fetcher = vi.fn();
    const instance = await createApp(config, fetcher as typeof fetch, async () => false);
    apps.push(instance);
    const response = await instance.inject("/v1/fleet/years");
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthenticated");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed when the shared key store is unavailable and leaves health checks public", async () => {
    const instance = await app(fetch, async () => {
      throw new ConnectorError("key_store_unavailable", "API key validation is temporarily unavailable", 503);
    });
    expect((await instance.inject("/healthz")).statusCode).toBe(200);
    const response = await instance.inject({ url: "/v1/fleet/years", headers: { authorization: "Bearer adk_banktwo_test" } });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("database secret");
  });

  it("serves fleet resources through the fixed upstream origin and reuses its bounded cache", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify([{
      year: "2012",
      _links: { self: { href: "https://autoapitwo.test/api/v1/fleet/years/2012?locale=en_US" } },
    }]), { status: 200, headers: { "content-type": "application/json" } }));
    const instance = await app(fetcher as typeof fetch);
    const first = await get(instance, "/v1/fleet/years");
    const second = await get(instance, "/v1/fleet/years");
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual([{
      year: "2012",
      _links: { self: { href: "https://banktwo.cars.tk/v1/fleet/years/2012?locale=en_US" } },
    }]);
    expect(first.body).not.toContain("autoapitwo");
    expect(first.headers["x-source-uri"]).toBeUndefined();
    expect(first.headers["x-content-sha256"]).toMatch(/^[a-f0-9]{64}$/);
    expect(second.statusCode).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed vehicle and resource paths before an upstream request", async () => {
    const fetcher = vi.fn();
    const instance = await app(fetcher as typeof fetch);
    expect((await get(instance, "/v1/fleet/carids/not-a-number")).statusCode).toBe(400);
    expect((await get(instance, `/v1/content/carids/123/resource?path=${encodeURIComponent("/api/v1/content/carids/123/../../admin")}`)).statusCode).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("forwards catalog and selected article/image resources through scoped routes", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.endsWith("/image.png") ? new Uint8Array([1, 2, 3]) : JSON.stringify({ article: "ok" });
      return new Response(body, { status: 200, headers: { "content-type": url.endsWith(".png") ? "image/png" : "application/json" } });
    });
    const instance = await app(fetcher as typeof fetch);
    const fleetPath = encodeURIComponent("/api/v1/fleet/years/2012/makes/Ram/models/Ram%201500/engines");
    const fleet = await get(instance, `/v1/fleet/resource?path=${fleetPath}`);
    expect(fleet.statusCode).toBe(200);
    expect(String(fetcher.mock.calls[0][0])).toBe("https://autoapitwo.test/api/v1/fleet/years/2012/makes/Ram/models/Ram%201500/engines");

    const articlePath = encodeURIComponent("/api/v1/content/carids/12/components/867/itypes/401/nonstandards/210265");
    const article = await get(instance, `/v1/content/carids/12/resource?path=${articlePath}`);
    expect(article.statusCode).toBe(200);
    expect(article.json()).toEqual({ article: "ok" });

    const imagePath = encodeURIComponent("/api/v1/content/carids/12/images/image.png");
    const image = await get(instance, `/v1/content/carids/12/resource?path=${imagePath}&binary=true`);
    expect(image.statusCode).toBe(200);
    expect(image.headers["content-type"]).toContain("image/png");
    expect(image.rawPayload).toEqual(Buffer.from([1, 2, 3]));
  });

  it("preserves only validated query parameters on a vehicle-scoped content resource", async () => {
    const fetcher = vi.fn(async (_input: string | URL | Request) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    const instance = await app(fetcher as typeof fetch);
    const path = encodeURIComponent("/api/v1/content/carids/12/articles/9");
    const good = await get(instance, `/v1/content/carids/12/resource?path=${path}&sourceQuery=${encodeURIComponent("searchTerm=oil%20pump")}`);
    expect(good.statusCode).toBe(200);
    expect(String(fetcher.mock.calls[0][0])).toContain("searchTerm=oil%20pump");
    const bad = await get(instance, `/v1/content/carids/12/resource?path=${path}&sourceQuery=${encodeURIComponent("redirect=https://evil.test")}`);
    expect(bad.statusCode).toBe(200);
    expect(String(fetcher.mock.calls[1][0])).toBe("https://autoapitwo.test/api/v1/content/carids/12/articles/9?redirect=https://evil.test");
  });

  it("returns sanitized upstream failures and retains upstream status only", async () => {
    const fetcher = vi.fn(async () => new Response("sensitive provider payload", { status: 503 }));
    const instance = await app(fetcher as typeof fetch);
    const response = await get(instance, "/v1/fleet/years");
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatchObject({ code: "upstream_error", upstream_status: 503, retryable: true });
    expect(response.body).not.toContain("sensitive provider payload");
    expect(fetcher).toHaveBeenCalledTimes(config.retryAttempts);
  });

  it("retries a transient network failure and succeeds without exposing the failed attempt", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("socket details should not escape"))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ year: "2012" }]), { status: 200, headers: { "content-type": "application/json" } }));
    const instance = await app(fetcher as typeof fetch);
    const response = await get(instance, "/v1/fleet/years");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([{ year: "2012" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("serves health and documents bearer auth in OpenAPI", async () => {
    const instance = await app();
    expect((await instance.inject("/healthz")).json()).toEqual({ status: "ok" });
    expect((await instance.inject("/readyz")).json()).toEqual({ status: "ready" });
    const document = (await instance.inject("/openapi.json")).json();
    expect(document.info.title).toBe("Banktwo Source Connector API");
    expect(document.components.securitySchemes.BanktwoBearer).toBeDefined();
    expect(document.security).toEqual([{ BanktwoBearer: [] }]);
    expect(document.paths["/v1/fleet/years"]).toBeDefined();
    expect(document.paths["/v1/content/carids/{carId}/resource"]).toBeDefined();
  });
});

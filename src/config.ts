import { randomBytes } from "node:crypto";

export type Config = {
  host: string;
  port: number;
  apiKeysDatabaseUrl?: string;
  upstreamBaseUrl: string;
  upstreamBearerToken?: string;
  requireUpstreamSuccess?: boolean;
  publicBaseUrl: string;
  requestTimeoutMs: number;
  retryAttempts: number;
  retryDelayMs: number;
  retryAfterCapSeconds: number;
  maxResponseBytes: number;
  maxCacheEntries: number;
  maxCacheBytes: number;
  maxConcurrentUpstream: number;
  cacheTtlSeconds: number;
  maxClientRequestsPerWindow: number;
  clientRateWindowSeconds: number;
  opaqueRefSecret: string;
};

function positiveInteger(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer`);
  return value;
}

function nonNegativeInteger(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${key} must be a non-negative integer`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const upstreamBaseUrl = env.UPSTREAM_BASE_URL?.trim() || "https://autoapitwo.vercel.app";
  const upstream = new URL(upstreamBaseUrl);
  const localUpstream = upstream.protocol === "http:" && upstream.hostname === "127.0.0.1" && upstream.port === "3103";
  if ((!localUpstream && upstream.protocol !== "https:") || upstream.username || upstream.password || upstream.pathname !== "/" || upstream.search || upstream.hash) {
    throw new Error("UPSTREAM_BASE_URL must be an HTTPS origin or the VPS loopback upstream without credentials or a path");
  }
  const upstreamBearerToken = env.UPSTREAM_BEARER_TOKEN?.trim() || undefined;
  if (upstreamBearerToken) {
    if (!env.UPSTREAM_BASE_URL?.trim() || upstream.protocol !== "https:" || upstream.hostname.replace(/\.+$/, "") === "autoapitwo.vercel.app") {
      throw new Error("Provider authentication requires an explicit HTTPS provider origin");
    }
    if (!/^[A-Za-z0-9._~+/-]+=*$/.test(upstreamBearerToken)) {
      throw new Error("Invalid UPSTREAM_BEARER_TOKEN format");
    }
  }
  const opaqueRefSecret = env.OPAQUE_REF_SECRET?.trim();
  if (opaqueRefSecret && Buffer.byteLength(opaqueRefSecret) < 32) throw new Error("OPAQUE_REF_SECRET must contain at least 32 bytes");
  if (!opaqueRefSecret && env.NODE_ENV === "production") throw new Error("OPAQUE_REF_SECRET is required in production");
  const publicBaseUrl = env.PUBLIC_BASE_URL?.trim() || "https://banktwo.cars.tk";
  const publicBase = new URL(publicBaseUrl);
  if (publicBase.protocol !== "https:" || publicBase.username || publicBase.password || publicBase.pathname !== "/" || publicBase.search || publicBase.hash) {
    throw new Error("PUBLIC_BASE_URL must be an HTTPS origin without credentials or a path");
  }
  return {
    host: env.HOST?.trim() || "127.0.0.1",
    port: positiveInteger(env, "PORT", 3001),
    apiKeysDatabaseUrl: env.API_KEYS_DATABASE_URL?.trim() || undefined,
    upstreamBaseUrl: upstream.origin,
    upstreamBearerToken,
    requireUpstreamSuccess: env.REQUIRE_UPSTREAM_SUCCESS === "true",
    publicBaseUrl: publicBase.origin,
    requestTimeoutMs: positiveInteger(env, "REQUEST_TIMEOUT_MS", 20_000),
    retryAttempts: positiveInteger(env, "RETRY_ATTEMPTS", 3),
    retryDelayMs: nonNegativeInteger(env, "RETRY_DELAY_MS", 250),
    retryAfterCapSeconds: positiveInteger(env, "RETRY_AFTER_CAP_SECONDS", 30),
    maxResponseBytes: positiveInteger(env, "MAX_RESPONSE_BYTES", 8 * 1024 * 1024),
    maxCacheEntries: positiveInteger(env, "MAX_CACHE_ENTRIES", 256),
    maxCacheBytes: positiveInteger(env, "MAX_CACHE_BYTES", 64 * 1024 * 1024),
    maxConcurrentUpstream: positiveInteger(env, "MAX_CONCURRENT_UPSTREAM", 8),
    cacheTtlSeconds: positiveInteger(env, "CACHE_TTL_SECONDS", 300),
    maxClientRequestsPerWindow: positiveInteger(env, "MAX_CLIENT_REQUESTS_PER_WINDOW", 120),
    clientRateWindowSeconds: positiveInteger(env, "CLIENT_RATE_WINDOW_SECONDS", 60),
    opaqueRefSecret: opaqueRefSecret || randomBytes(32).toString("hex"),
  };
}

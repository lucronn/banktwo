# Banktwo

Banktwo is an independent read-only source connector. It owns the upstream
vehicle catalog, article search, resource validation, retry, cache, and rate
limits. AutoData calls its provider-neutral Source Connector v1 API over HTTP;
Banktwo does not need AutoData code, database access, or Bankone routes.

The intended direct service origin is `https://banktwo.cars.tk`. A deployment
serves `/v1` at the origin root, plus `/healthz` and `/readyz`; it does not
require `MOUNT_PATH=/banktwo` or a shared-path gateway. Domain attachment and
production traffic changes are separate deployment operations.

## Run

Node.js 22 or newer is required.

```sh
npm ci
cp .env.example .env
npm run dev
```

The local listener defaults to `127.0.0.1:3001`. Set `HOST=0.0.0.0` in a
container. `UPSTREAM_BASE_URL` is the fixed HTTPS origin for the Banktwo source
and defaults to `https://autoapitwo.vercel.app`; caller input cannot change it.
The Dockerfile builds and runs this repository alone.

For a provider that serves the same fleet and content API over HTTPS, set
`UPSTREAM_BASE_URL` to its origin and supply its service credential through
`UPSTREAM_BEARER_TOKEN`. Provider authentication is independent of the
incoming Banktwo key. The connector rejects redirects and keeps the credential
off the loopback gateway and the default Vercel origin.

`/healthz` checks the process. `/readyz` returns 503 after upstream failures
until a live read succeeds. Set `REQUIRE_UPSTREAM_SUCCESS=true` on a directly
routed instance to return 503 with `unverified` before the first live read.
Use an authenticated catalog read to verify a fresh deployment. Readiness
checks and cache hits never send provider requests.

## Source Connector v1

- `GET /v1/capabilities`
- `GET /v1/catalog/{years|makes|models|configurations}` with scoped selector
  query parameters and continuation cursors
- `POST /v1/vehicle-resolutions`
- `GET /v1/vehicles/{opaqueRef}/articles`
- `POST /v1/vehicles/{opaqueRef}/article-search`
- `GET /v1/resources/{opaqueRef}`

The v1 API returns `provider: banktwo`, a request ID, source revision, fetch
time, source locator, explicit page completion, and opaque references. It
returns all matching vehicle candidates without silently selecting one.
Resources include SHA-256 and either original source text or base64 binary
bytes.
Article resources can declare `asset_bindings`, a bounded list of
`{source_url, resource_ref}` pairs. `source_url` preserves the exact
HTML-decoded attribute, and each bound reference is declared in
`asset_resource_refs`. Banktwo binds `<img src>` in article JSON, localized SVGs in authored HTML, and eligible
PDF links and embeds in article HTML, including HTML alongside structured HAL
blocks. A consumer verifies the returned media type and PDF bytes before
using the document. The sidecar preserves the original `content` and SHA-256.
References stay on the configured source origin and in the selected vehicle
namespace. Component and thumbnail paths accept bounded `locale` and
`region` queries. An authored image may also name a single-segment `svgs`
resource with those queries. Consumers must support the optional sidecar
before deploying a connector that emits it.

The previous `/v1/fleet/*` and `/v1/content/*` endpoints remain temporarily for
existing callers during cutover. New integrations should use the Source
Connector operations. OpenAPI JSON is at `/openapi.json`, with Swagger UI at
`/docs`.

## Operational limits

The transport uses GET only, a fixed HTTPS origin, no redirects, a bounded
response size and timeout, bounded concurrency and cache, and a client rate
limit. A partial article-index traversal fails rather than returning an
apparently complete list. All v1 errors use stable error codes and omit
upstream response bodies.

## Verify

```sh
npm ci
npm test
npm run lint
npm run build
```

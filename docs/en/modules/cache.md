# Cache

> **Modules covered:** `cache`
> **Level:** intermediate  ·  **Reading time:** 13 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

A cache keeps the answer of something slow so the next request does not repeat the work. Tenshi has **one cache interface with two drivers**: the memory of the process (default, nothing to install) and Redis (optional, shared by every process).

It also has an **HTTP cache** (`ETag` and `Cache-Control`, so a browser can ask "did it change?" and get an empty `304`), and a small **admin module** `cache` to see the counters and to empty a namespace. The cache itself always works; the module only adds the admin routes.

## 2. A small, complete example

**In code.** A namespace is a named box of entries. `wrap` means "give me the value, and if it is missing run this loader and store the result".

```ts
import { cacheNamespace } from "@TenshiJS/cache/CacheFactory";

const udc = cacheNamespace("udc", { stamp: "cache:udc" });

// the loader runs once, even if 10 requests ask at the same moment (single-flight)
const rows = await udc.wrap("all", 300, () => loadRowsFromDatabase(), { tags: ["udc"] });

// after a change: every entry with the tag is removed
await udc.invalidateTag("udc");
```

**From the admin API.** After a few reads of `GET /udc/get_all` the admin looks at the counters:

```bash
curl http://localhost:3000/cache/stats \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "driver": "memory",
    "prefix": "tenshi",
    "namespaces": [
      { "namespace": "ai", "driver": "memory", "hits": 0, "misses": 0, "sets": 0, "deletes": 0,
        "invalidations": 0, "loads": 0, "coalesced": 0, "errors": 0, "hit_rate": 0 },
      { "namespace": "permissions", "driver": "memory", "hits": 2, "misses": 1, "sets": 1, "deletes": 0,
        "invalidations": 0, "loads": 1, "coalesced": 0, "errors": 0, "hit_rate": 0.6666666666666666 },
      { "namespace": "prompts", "driver": "memory", "hits": 0, "misses": 0, "sets": 0, "deletes": 0,
        "invalidations": 0, "loads": 0, "coalesced": 0, "errors": 0, "hit_rate": 0 },
      { "namespace": "udc", "driver": "memory", "hits": 2, "misses": 2, "sets": 2, "deletes": 0,
        "invalidations": 1, "loads": 2, "coalesced": 0, "errors": 0, "hit_rate": 0.5 }
    ]
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|---|---|
| `driver`, `prefix` | The driver in use (`memory` or `redis`) and the prefix put before every key. |
| `namespace` | One box of entries (`udc`, `permissions`, `ai`, `prompts`...). Declared namespaces appear before their first use. |
| `hits` / `misses` | Reads answered from the cache / reads that needed the loader. |
| `hit_rate` | `hits / (hits + misses)`; 0 when nothing was read. |
| `loads` | How many times a loader really ran. |
| `coalesced` | Callers that waited for a loader that was already running (single-flight). |
| `invalidations` | Calls to `invalidateTag` and `clear`. |
| `errors` | Driver failures that were skipped (the app keeps working). |

The counters are **per process**: in a cluster each process has its own.

**Empty one tag of a namespace** (needs `cache.clear`, always audited as `cache.cleared`):

```bash
curl -X DELETE http://localhost:3000/cache/namespaces/udc/tags/probe-tag \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "namespace": "udc", "tag": "probe-tag", "removed": 1 },
  "info": "The cache was cleared"
}
```

`removed` is how many entries went away. `DELETE /cache/namespaces/:name` empties the whole namespace (`tag` and `removed` come back `null`). A client without the permission gets:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "This user is not authorized to perform this function"
}
```

**HTTP cache with an ETag.** Add a rule to `CACHE.HTTP.RULES` (no code, no restart):

```json
{ "PATH": "/udc/*", "METHODS": ["GET", "HEAD"], "MAX_AGE_SECONDS": 30, "SCOPE": "private", "ETAG": true }
```

First request: `200` with the headers `ETag: W/"aHfI0BEeS-PTXwDf2QqAoMPxZL0"` and `Cache-Control: private, max-age=30`. The browser asks again with `If-None-Match`:

```bash
curl -i http://localhost:3000/udc/get_all?code=colors \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H 'If-None-Match: W/"aHfI0BEeS-PTXwDf2QqAoMPxZL0"'
```

The answer is `304` with the same `ETag`, `Cache-Control: private, max-age=30` and an **empty body**. If the data changed, the tag no longer matches and the answer is `200` with the new body.

## 3. How it works inside

**The pieces** (all in `tenshi/cache/`):

| File | Role |
|---|---|
| `ICacheStore.ts` | The interface (`get`, `set`, `del`, `wrap`, `invalidateTag`, `clear`, `stats`) and the driver contract `ICacheBackend`. |
| `CacheStore.ts` | The logic that does not depend on the driver: single-flight, tags, TTL, counters, tenant keys, stamps. |
| `backends/MemoryCacheBackend.ts`, `backends/RedisCacheBackend.ts` | The two drivers (Adapter pattern). |
| `CacheFactory.ts` | `startCache`, `cacheNamespace`, `isolatedNamespace`, `defineCacheNamespace`, `cacheStatistics` (Factory pattern). |
| `VersionStamps.ts` | A number per namespace in the table `tenshi_cache_versions`, used to invalidate across processes. |
| `middlewares/HttpCacheMiddleware.ts` | `httpCache()` and the `CACHE.HTTP.RULES` rules. |
| `builtin/cache/` | The admin module: `GET /cache/stats`, `DELETE /cache/namespaces/:name[/tags/:tag]`. |

**Single-flight.** If 10 requests ask for the same missing key while its loader runs, the loader runs **once** and the other nine wait for that result. A loader that throws stores nothing and the error reaches all waiters.

```mermaid
sequenceDiagram
    participant A as Request A
    participant B as Request B
    participant S as CacheStore.wrap
    participant L as Loader (database)
    A->>S: wrap("all")
    S->>L: run loader
    B->>S: wrap("all")
    Note over S: same key, loader running: B waits (coalesced)
    L-->>S: rows
    S-->>A: rows (stored with ttl and tags)
    S-->>B: the same rows
```

**Tags.** Each entry can carry tags; `invalidateTag("udc")` removes every entry with that tag in one call.

**Cross-process invalidation.** With the memory driver, every PM2/cluster process has its own memory. When process 1 invalidates a namespace it calls `bumpStamp` (version + 1 in the database) and empties its own copy. The other processes compare the stamp at most every `CACHE.STAMP_CHECK_SECONDS` (1 s) and empty theirs when it moved. No message broker needed. With Redis all processes already share the same memory, so stamps are not compared. See [ADR 0015](../adr/0015-cross-process-invalidation-stamps.md).

**Tenant namespaces.** A namespace made with `tenant: true` puts the organization of the request in every key and tag ([multi-tenant](multi-tenant.md)).

**A failing driver never breaks the caller.** A read that fails counts as a miss; a write that fails is skipped. **Invalidations are different**: if removing fails the error is thrown, because serving stale data silently is worse than an error.

**Where Tenshi uses it:**

- Permissions and plans: a private in-process memory with stamps (`permissions`, `plans`), because they are structures with Maps read on every request.
- UDC lists (`get_all` and its count): tag `udc`, stamp `cache:udc`, emptied after the commit of every change, never read inside a transaction. `UDC.CACHE_SECONDS` (300) controls it; 0 turns it off.
- AI answers, **opt-in per call**: `ai.chat(request, { cache: { ttlSeconds: 3600, promptVersion: "faq-v3" } })`. The key includes the model, the prompt version, the user (or the organization with `share: "organization"`). A hit reserves no credits and writes no `ai_usage` row ([credits](credits.md)).
- **Not** the revocation of tokens and sessions: that is security with synchronous reads and stays as it was.

**HTTP cache rules.** For a GET/HEAD answer with status 2xx: add a weak `ETag` (a hash of the body), answer `304` when `If-None-Match` matches, and set `Cache-Control`. Errors always get `no-store`. A request carrying a JWT or API key is **never** `public`, whatever the rule says. Without a rule nothing is added (the implicit Express ETag is off).

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `CACHE.DRIVER` | `"memory"` | `"memory"` or `"redis"` (needs the optional package `ioredis`). Restart required. |
| `CACHE.PREFIX` | `"tenshi"` | Prefix of every key; two apps on one Redis never meet. |
| `CACHE.DEFAULT_TTL_SECONDS` | `300` | TTL when the code does not say (0 = never). |
| `CACHE.MAX_KEYS` | `10000` | Memory driver limit; when full, the oldest entries leave (0 = no limit). |
| `CACHE.STAMP_CHECK_SECONDS` | `1` | How often a process compares stamps. |
| `CACHE.REDIS.URL` | `""` | Set with the env var `TENSHI_REDIS_URL`, never in the file. |
| `CACHE.HTTP.RULES` | `[]` | The ETag / Cache-Control rules (`PATH`, `METHODS`, `MAX_AGE_SECONDS`, `SCOPE`, `ETAG`). |
| `UDC.CACHE_SECONDS` | `300` | Cache of the UDC lists. |

Routes and permissions: `GET /cache/stats` needs `cache.read`; the two `DELETE` routes need `cache.clear`. The admin role receives both. `MODULES.cache` is on by default; off, those routes answer 404.

Redis is optional: if `CACHE.DRIVER` is `"redis"` and the package, the URL or the server is missing, the app stops at start with a clear message, and the URL is never written in it ([ADR 0020](../adr/0020-optional-dependencies.md)).

### The Redis client

The Redis driver uses `ioredis` 5 (optional dependency): `lazyConnect`, a `retryStrategy` that gives up, and a `PING` at start, so a start against a server that is down fails at once with a clear message. A `rediss://` address in `CACHE.REDIS.URL` turns TLS on. ioredis 6 is the current line upstream; Tenshi has not moved to it because the suite has no real Redis to prove the change.

## 4. Why it was built this way

**Decision: one interface, two drivers.** Code uses `cacheNamespace(...)` and never knows if it is memory or Redis. See [ADR 0010](../adr/0010-cache-store-abstraction.md).

- *Discarded:* using `node-cache` directly everywhere (every module had its own cache with its own invalidation) or requiring Redis for everyone.
- *Cost:* a thin layer, and values must be plain JSON data (the memory driver keeps the object itself, so you must never mutate what you got).

**Decision: memory by default, Redis optional.** A new developer runs the project with nothing installed. The price is that a cluster needs the stamps to keep processes in sync (a small DB read per second per namespace); Redis removes that need.

**Decision: stamps in the database instead of a message bus.** The database is already there and a number is enough to say "something changed". *Cost:* invalidation reaches other processes within about `STAMP_CHECK_SECONDS`, not instantly.

**Decision: token revocation is left outside the new cache.** It is a security rule with synchronous reads and tests that must pass unchanged; moving it gave no gain and a risk.

**Decision: AI cache is opt-in.** The same question may legitimately need a fresh answer, and a cached answer must include the prompt version, or an old answer would survive a prompt change.

## 5. What it protects

- **Stampede (thundering herd):** single-flight stops 100 requests from running the same slow query when a hot key expires.
- **Stale data after a change:** tags, stamps and invalidation after the **commit** (not before: a rolled-back change leaves the cache untouched). Remaining risk: a read that started before a commit may store old data until the TTL ends.
- **Data leaks between tenants and users:** tenant namespaces include the organization; AI answers are for who asked (user by default); a request with a JWT or API key is never marked `public`, so a shared proxy cannot keep a personal answer.
- **Cache failure taking the app down:** driver errors on read and write are skipped and counted in `errors`.
- **Unbounded memory:** `MAX_KEYS` and TTL.
- **Secrets in logs:** the Redis URL never appears in an error message.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/Cache.test.ts` | `single-flight: 10 callers of the same empty key run the loader once`; `tags: invalidateTag removes every entry with the tag and only those`; `keeps the organizations apart in a tenant namespace`; `describe('a failing driver never breaks the caller')`; `describe('two processes of a cluster ...')`. |
| `test/unit/CacheFactory.test.ts` | `chooses redis only when asked`; `stops the start when the package ioredis is not installed`; `stops the start when the server cannot be reached, without writing the address`. |
| `test/unit/CacheAI.test.ts` | `a cached answer holds no credits and charges none`; `is for who asked: another user, another organization, another prompt version...`. |
| `test/unit/HttpCache.test.ts` | `answers 304 when If-None-Match has the ETag`; `a request with a JWT, an API key or a user known to the server is never answered as public`. |
| `test/integration/Cache.test.ts` | `a change in one process empties the others at their next call, with no message between them`; `a change inside a transaction empties the lists after its commit, never before`. |
| `test/e2e/Cache.e2e.test.ts` | `the admin sees the counters of every namespace; a client and a visitor cannot`; `the admin empties a namespace or one tag of it, and it is audited`; the `ETag and Cache-Control by route` block. |

## 7. For interviews

**Q:** What is single-flight and why does it matter?
**A:** When a popular key is missing, only one caller runs the loader and the others wait for its result. In Tenshi `wrap` does it, and the test with 10 callers shows the loader runs once. It prevents a stampede on the database.

**Q:** How do you invalidate a cache that lives in the memory of several processes?
**A:** With a version stamp in the database. The process that changes the data bumps the number and clears its copy; the others compare the number every second and clear theirs. With Redis the memory is shared, so no stamp is needed.

**Q:** What is an ETag and what does a 304 save?
**A:** An ETag is a fingerprint of the response body. The browser sends it back in `If-None-Match`; if it matches, the server answers 304 with no body, saving bandwidth. Tenshi builds weak ETags from a hash of the body and only for routes with a rule.

**Q:** Why is a personal response never `Cache-Control: public`?
**A:** A shared cache (a proxy or CDN) could serve one user's data to another. Tenshi forces `private` when the request has a JWT or API key, whatever the rule says.

**Q:** What happens if Redis goes down?
**A:** Reads count as misses and writes are skipped, so the app keeps working and hits the database. Invalidations are not skipped: they throw, because serving stale data silently is worse.

## 8. Try it yourself

Run the unit tests of the cache (no database needed):

```bash
npx jest test/unit/Cache.test.ts test/unit/HttpCache.test.ts
```

Observe `single-flight: 10 callers of the same empty key run the loader once` in the list of passing tests. Then start the app, read `GET /udc/get_all` twice with an admin token, and call `GET /cache/stats`: in the `udc` namespace `hits` has grown. Add a rule to `CACHE.HTTP.RULES` as shown above (the file is hot-reloaded) and repeat the request with `If-None-Match` to see the `304`.

---
**Previous:** [AI credits](credits.md) · **Next:** [Queue and jobs](queue-and-jobs.md) · **Index:** [Documentation index](../README.md)

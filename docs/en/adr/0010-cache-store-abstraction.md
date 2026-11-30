# 0010. A cache store abstraction (memory or Redis)

**Status:** accepted

## Context

Several parts of Tenshi cache data (UDC lists, AI answers, permissions, plans). Each had its own small cache. Some deployments run one process, others a cluster, and some want Redis. Redis must not become a requirement.

## Decision

- One interface, **`ICacheStore`** (`tenshi/cache`), implemented by `CacheStore` over a **backend adapter** (`ICacheBackend`): `MemoryCacheBackend` (default, node-cache with a tag index and `MAX_KEYS`) or `RedisCacheBackend` (`CACHE.DRIVER = "redis"`, `TENSHI_REDIS_URL`).
- `CacheStore` adds **single-flight** (concurrent misses of one key run the loader once), tags, TTL, statistics and **keys that include the organization** for tenant data.
- If the driver fails on a read or write, it is treated as a cache miss; **invalidations do propagate errors**.
- `ioredis` is an **optional dependency**, loaded only with the Redis driver. A missing package, URL or server stops the start with a clear message that never prints the URL.
- Permissions and plans always use per-process memory (they are `Map`s read on every request); their cross-process invalidation uses [version stamps](0015-cross-process-invalidation-stamps.md). With Redis, stamps are not compared in shared namespaces because the store is already shared.
- **The revocation caches of tokens and sessions stay separate** (`nodeCacheUtils`, `SessionActivity`): they are security decisions with synchronous reads, and moving them to the abstraction gave no benefit and some risk.
- HTTP caching (ETag and `Cache-Control`) is **opt-in per route or rule**; the implicit Express ETag is off. A request with a JWT or API key is never marked `public`; errors are `no-store`.

## Alternatives considered

- **Use Redis directly everywhere.** Makes Redis mandatory and tests harder.
- **Keep one ad hoc cache per feature.** Duplicated bugs (no single-flight, no tenant-safe keys).
- **A third-party cache-manager library.** Another dependency for a small surface we need to control (tenant, stamps, tags).

## Consequences

- A read that started before a commit may cache old data until its TTL (300 s by default for UDC).
- Counters in `/cache/stats` are per process.
- Two mechanisms intentionally remain apart (revocation caches and `ICacheStore`).

## Related guides and tests

- [Cache](../modules/cache.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0020](0020-optional-dependencies.md)
- `test/unit/Cache.test.ts`, `test/unit/CacheFactory.test.ts`, `test/unit/HttpCache.test.ts`, `test/integration/Cache.test.ts`, `test/e2e/Cache.e2e.test.ts`

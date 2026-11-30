# 0015. Cross-process invalidation with version stamps

**Status:** accepted

## Context

A cluster runs several processes. Permissions, plans and revoked sessions are cached in memory in each process. When an admin changes a role or a user logs out everywhere, the other processes must notice quickly. Using a message broker would add a new service to every deployment.

## Decision

- A table, **`tenshi_cache_versions`**, holds one **stamp** per name (`permissions`, `sessions`, `plans`, `cache:<namespace>`). The API is `refreshStamps / stampOf / bumpStamp`.
- The process that changes data calls `bumpStamp` **inside the transaction** and invalidates its own cache **after the commit** (an immediate effect in that process). Other processes see the new stamp when they read it and drop their cache.
- **Sessions:** to make a revocation effective across the whole cluster at once, every authenticated request reads the stamps in **one primary-key query**. If the sessions stamp changed, the "not revoked" caches are cleared. The cost is **one extra query per authenticated request** (before, with a warm cache, there were none). In return, logout, logout-all, session closing and a role change are visible at once in every process (before, up to 5 seconds).
- Stamps for permissions and plans are checked at most every few seconds (`CACHE.STAMP_CHECK_SECONDS`, `PLANS.CACHE_CHECK_SECONDS`).
- With the Redis driver, shared namespaces do not compare stamps, because the store is already shared.

## Alternatives considered

- **A broker or Redis pub/sub for invalidation.** Fast, but forces another service on every installation; the stamp table works with only the database and pm2/native clusters.
- **Short TTLs only.** Simple, but a revoked token would keep working for the TTL.
- **No cache for permissions.** Correct but adds a query per request for every permission check.

## Consequences

- One small indexed read per authenticated request.
- The mechanism sits behind a small API, so a broker could replace it later without touching callers.
- A change can be seen with a delay equal to the check interval for caches other than sessions.

## Related guides and tests

- [Cache](../modules/cache.md), [Roles and permissions](../modules/roles-and-permissions.md), [Authentication and OAuth](../modules/auth.md), [ADR 0010](0010-cache-store-abstraction.md)
- `test/integration/RbacAndSessions.test.ts`, `test/e2e/RbacSessions.e2e.test.ts`, `test/integration/Cache.test.ts`

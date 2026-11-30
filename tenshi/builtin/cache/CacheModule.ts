import { defineModule } from "@TenshiJS/modules/defineModule";
import CacheRoutes, { CACHE_CLEAR_PERMISSION, CACHE_READ_PERMISSION } from "@TenshiJS/builtin/cache/routers/CacheRoutes";

/**
 * Module cache: the admin of the cache of tenshi/cache. The cache itself needs no module:
 * it always works (CACHE.DRIVER, "memory" by default). Off: the admin routes answer 404.
 */
export const cacheModule = defineModule({
    name: "cache",
    version: "2.0.0",
    description: "Admin of the cache: counters of the namespaces and a way to empty them",
    enabledByDefault: true,
    routes: () => [new CacheRoutes()],
    permissions: [
        { key: CACHE_READ_PERMISSION, description: "See the counters of the cache (hits, misses, per namespace)" },
        { key: CACHE_CLEAR_PERMISSION, description: "Empty a namespace or a tag of the cache (audited)" },
    ],
    auditedActions: ["cache.cleared"],
});

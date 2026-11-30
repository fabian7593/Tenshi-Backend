import ConfigManager from "tenshi/config/ConfigManager";
import { StampName } from "tenshi/cache/VersionStamps";
import { CacheError, CacheStats, ICacheBackend, ICacheStore } from "tenshi/cache/ICacheStore";
import { CacheStore } from "tenshi/cache/CacheStore";
import { MemoryCacheBackend } from "tenshi/cache/backends/MemoryCacheBackend";
import { RedisCacheBackend, RedisClientLike } from "tenshi/cache/backends/RedisCacheBackend";
import { connectRedis, ModuleLoader } from "tenshi/cache/backends/RedisConnection";

/*
    Factory of the cache: builds the driver CACHE.DRIVER names and hands out namespaces.

        await startCache();                          once, when the application starts (createApp)
        const udc = cacheNamespace("udc", { stamp: "cache:udc" });      anywhere, when it is needed
        const own = isolatedNamespace("permissions", { stamp: "permissions" });

    Two kinds of namespace:
     - cacheNamespace(): lives in the driver of CACHE.DRIVER ("memory", or "redis" when the
       application chooses it). Made once and found again by its name;
     - isolatedNamespace(): lives in a memory of its own in this process, with any driver. For what
       is not plain data (the permissions and the plans are structures with Maps, read on every
       request: they must not cross the network), and for the tests that need "another process".

    Nothing here opens a connection unless CACHE.DRIVER is "redis".
*/

/** How a namespace is made. */
export interface NamespaceOptions {
    /** The stamp the processes of a cluster compare to empty their copy together (see CacheStore.ts) */
    stamp?: StampName;
    /** Seconds between two comparisons of the stamp (read on every use). Default CACHE.STAMP_CHECK_SECONDS */
    checkSeconds?: () => number;
    /** The keys and tags carry the organization of the request (multi-tenant) */
    tenant?: boolean;
}

/** What the application shares: the driver in use. */
interface Started {
    backend: ICacheBackend;
}

let started: Started | null = null;
let memoryBackend: MemoryCacheBackend | null = null;
const namespaces = new Map<string, CacheStore>();
/** The namespaces the application declared (name -> how they are made), so the admin knows them before their first use. */
const definitions = new Map<string, NamespaceOptions>();

function config() {
    return ConfigManager.getInstance().getConfig().CACHE;
}

/** The memory driver of the process (one for the whole process). */
function memory(): MemoryCacheBackend {
    if (memoryBackend === null) {
        memoryBackend = new MemoryCacheBackend(Math.max(0, Number(config().MAX_KEYS) || 0));
    }
    return memoryBackend;
}

/** The driver of CACHE.DRIVER: the memory of the process, or the Redis client that startCache() opened. */
function driver(): ICacheBackend {
    if (started !== null) return started.backend;
    if (config().DRIVER === "redis") {
        throw new CacheError("CACHE.DRIVER is \"redis\": call startCache() before using the cache (the application does it when it starts).");
    }
    return memory();
}

/** Dependencies of startCache() that the tests replace. */
export interface StartCacheDependencies {
    /** The Redis client (default: ioredis, connected to CACHE.REDIS.URL) */
    redisClient?: RedisClientLike;
    /** How the optional package "ioredis" is loaded */
    loadModule?: ModuleLoader;
}

/**
 * Opens the driver of CACHE.DRIVER. With "memory" (the default) there is nothing to open. With
 * "redis" the package and the server must be there: otherwise it throws an error that says what to
 * do, and only then (the application never needs Redis unless it chooses it).
 */
export async function startCache(dependencies: StartCacheDependencies = {}): Promise<void> {
    if (started !== null) return;
    const settings = config();
    if (settings.DRIVER !== "redis") {
        started = { backend: memory() };
        return;
    }
    const client = dependencies.redisClient ?? await connectRedis({ URL: settings.REDIS.URL }, dependencies.loadModule);
    started = { backend: new RedisCacheBackend(client) };
}

/** Closes what startCache() opened (the Redis connection). The memory driver stays. */
export async function closeCache(): Promise<void> {
    const current = started;
    started = null;
    if (current !== null && current.backend !== memoryBackend) {
        await current.backend.close();
        // The namespaces that lived in the closed driver are made again when they are used
        for (const [name, store] of [...namespaces]) {
            if (store.stats().driver === current.backend.driver) namespaces.delete(name);
        }
    }
}

/**
 * Declares a namespace (a module does it when it loads): the admin lists it and can empty it even
 * before the first use in this process. Nothing is opened.
 */
export function defineCacheNamespace(name: string, options: NamespaceOptions = {}): void {
    definitions.set(name, options);
}

/**
 * A namespace of the cache: made the first time, the same one afterwards. [options] says how to
 * make it (default: the ones given to defineCacheNamespace, else the plain ones).
 */
export function cacheNamespace(name: string, options?: NamespaceOptions): ICacheStore {
    const known = namespaces.get(name);
    if (known !== undefined) return known;
    return register(name, options ?? definitions.get(name) ?? {}, driver());
}

/**
 * A namespace with a memory of its own in this process, whatever CACHE.DRIVER is. It replaces the
 * namespace of that name in the list of the admin. In the tests, two of them with the same stamp
 * stand for two processes of a cluster.
 */
export function isolatedNamespace(name: string, options: NamespaceOptions = {}): ICacheStore {
    return register(name, options, new MemoryCacheBackend(Math.max(0, Number(config().MAX_KEYS) || 0)));
}

function register(name: string, options: NamespaceOptions, backend: ICacheBackend): CacheStore {
    const store = new CacheStore({
        backend,
        prefix: config().PREFIX,
        namespace: name,
        defaultTtlSeconds: () => config().DEFAULT_TTL_SECONDS,
        stamp: options.stamp,
        checkSeconds: options.checkSeconds ?? (() => config().STAMP_CHECK_SECONDS),
        tenant: options.tenant,
    });
    namespaces.set(name, store);
    return store;
}

/** The root store for the code that needs a cache without a namespace of its own. */
export function getCache(): ICacheStore {
    return cacheNamespace("default");
}

/** The names of every namespace the admin can see: the declared ones and the ones in use. */
export function cacheNamespaceNames(): string[] {
    return [...new Set([...definitions.keys(), ...namespaces.keys()])].sort();
}

/** The counters of every namespace (the declared ones are made now: they start at zero). */
export function cacheStatistics(): CacheStats[] {
    return cacheNamespaceNames().map(name => cacheNamespace(name).stats());
}

/** The driver in use ("memory" or "redis") and the prefix of the keys. */
export function cacheInfo(): { driver: string; prefix: string } {
    return { driver: driver().driver, prefix: config().PREFIX };
}

/** Tests only: forget the driver and every namespace (the next use starts again). */
export function resetCacheForTests(): void {
    started = null;
    memoryBackend = null;
    namespaces.clear();
    definitions.clear();
}

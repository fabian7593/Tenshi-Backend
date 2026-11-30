/*
    The cache of Tenshi: one interface, two drivers (Adapter + Factory).

        const udc = cacheNamespace("udc");
        const rows = await udc.wrap("all", 300, () => loadTheRows(), { tags: ["udc"] });
        await udc.invalidateTag("udc");     // after a change: the rows are loaded again

    - CACHE.DRIVER "memory" (default): the memory of the process (node-cache). In a PM2 cluster every
      process has its own memory: a namespace made with a `stamp` is emptied in the other processes
      too, because the stamp is a number in the database (tenshi/cache/VersionStamps.ts) that they
      compare.
    - CACHE.DRIVER "redis" (optional, never required): one memory shared by every process. The
      package "ioredis" is an optional dependency and only needed when this driver is chosen.

    The values must be plain data (JSON): objects, arrays, texts, numbers, booleans and null. The
    memory driver keeps the value itself (no copy): never change a value you got from the cache.
    `undefined` is never stored.
*/

/** What can be given to set() and wrap(). */
export interface CacheSetOptions {
    /** Seconds until the entry expires. 0 = never; missing = CACHE.DEFAULT_TTL_SECONDS */
    ttlSeconds?: number;
    /** Labels of the entry: invalidateTag(tag) removes every entry that has it */
    tags?: string[];
}

/** The options of wrap(): the ttl is its own argument. */
export type CacheWrapOptions = Pick<CacheSetOptions, "tags">;

/** The counters of one namespace in this process (they start from zero when the process starts). */
export interface CacheStats {
    namespace: string;
    /** The driver that holds its entries: "memory" or "redis" */
    driver: string;
    /** Answers found in the cache */
    hits: number;
    /** Answers that were not in the cache (the loader of wrap() ran, or get() answered undefined) */
    misses: number;
    sets: number;
    /** Entries removed one by one with del() */
    deletes: number;
    /** Calls to invalidateTag() and clear() */
    invalidations: number;
    /** Runs of the loader of wrap() */
    loads: number;
    /** Callers of wrap() that waited for a loader that was already running (single-flight) */
    coalesced: number;
    /** Operations of the driver that failed (the cache is skipped: the application keeps working) */
    errors: number;
    /** hits / (hits + misses), 0 when there were no reads */
    hitRate: number;
}

export interface ICacheStore {
    /** The name of the namespace ("default" for the root store). */
    readonly name: string;

    /** The value of [key], or undefined when it is not there (or it expired). */
    get<T = unknown>(key: string): Promise<T | undefined>;

    /** Stores [value] (never undefined). */
    set(key: string, value: unknown, options?: CacheSetOptions): Promise<void>;

    /** Removes [key]; true when it was there. */
    del(key: string): Promise<boolean>;

    /**
     * The value of [key]; when it is not there, runs [loader] and stores what it returns for
     * [ttlSeconds]. Single-flight: callers that ask for the same missing key while its loader runs
     * wait for that one run (the loader runs once, not once per caller). A loader that throws stores
     * nothing and the error reaches every waiting caller. A loader that returns undefined stores nothing.
     */
    wrap<T>(key: string, ttlSeconds: number, loader: () => Promise<T> | T, options?: CacheWrapOptions): Promise<T>;

    /** Removes every entry of the namespace that has [tag]; answers how many. */
    invalidateTag(tag: string): Promise<number>;

    /** Removes every entry of the namespace. */
    clear(): Promise<void>;

    /**
     * Forgets what this process holds without telling the other processes: for the change that
     * already moved the stamp of the namespace by itself (inside its own transaction).
     */
    invalidateLocal(): Promise<void>;

    /** The counters of this namespace in this process. */
    stats(): CacheStats;
}

/** What a driver (adapter) must do. The keys it receives are complete: prefix, namespace and key. */
export interface ICacheBackend {
    /** "memory" or "redis" */
    readonly driver: string;
    /** true = every process of the cluster sees the same entries (redis), so no stamp is needed */
    readonly shared: boolean;
    /** The entry of [key]; undefined when it is not there. The value is wrapped so null can be stored. */
    get(key: string): Promise<{ value: unknown } | undefined>;
    set(key: string, value: unknown, ttlSeconds: number, tags: string[]): Promise<void>;
    del(key: string): Promise<boolean>;
    /** Removes the entries that have [tag] (the tag is complete); answers how many. */
    deleteByTag(tag: string): Promise<number>;
    /** Removes the entries whose key starts with [prefix]; answers how many. */
    deleteByPrefix(prefix: string): Promise<number>;
    /** Releases what the driver holds (timers, connections). */
    close(): Promise<void>;
}

/** A wrong use of the cache (a key or a name that is not valid) or a driver that cannot start. */
export class CacheError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CacheError";
    }
}

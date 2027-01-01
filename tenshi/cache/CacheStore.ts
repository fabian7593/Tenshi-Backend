import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import { bumpStamp, refreshStamps, stampOf, stampsAgeMs, StampName } from "tenshi/cache/VersionStamps";
import { currentTransaction } from "tenshi/persistance/TransactionScope";
import { CacheError, CacheSetOptions, CacheStats, CacheWrapOptions, ICacheBackend, ICacheStore } from "tenshi/cache/ICacheStore";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    One namespace of the cache: the part every driver shares (the driver only keeps entries).

    On top of a driver (ICacheBackend) it adds:
     - the names: every complete key is  <prefix>:<namespace>:k:<key>  and every tag
       <prefix>:<namespace>:t:<tag>, so two applications (or two namespaces) never meet;
     - single-flight in wrap();
     - the counters of the admin (stats());
     - the tenant: a namespace made with `tenant: true` puts the organization of the request in every
       key and tag, so an organization never reads what another one stored (multi-tenant mode);
     - the stamp: a namespace made with `stamp` tells the other processes of a cluster when something
       was invalidated (a number in the database, see VersionStamps.ts); they compare it and empty
       their copy. A driver that every process shares (redis) needs no stamp;
     - a cache that does not break the application: when the driver fails while reading or writing, the
       call goes on as if the entry were missing (the failure is counted in stats().errors). Removing
       entries (del, invalidateTag, clear) does not hide a failure: stale data is worse than an error.
*/

export interface CacheStoreOptions {
    backend: ICacheBackend;
    /** The name of the application: keeps two applications that share a Redis apart */
    prefix: string;
    namespace: string;
    /** Seconds an entry lives when the call does not say (read on every use: CACHE.DEFAULT_TTL_SECONDS) */
    defaultTtlSeconds: () => number;
    /** The stamp the other processes compare to know this namespace was invalidated */
    stamp?: StampName;
    /** Seconds between two comparisons of the stamp (read on every use); 0 = on every call */
    checkSeconds?: () => number;
    /** The keys and tags carry the organization of the request */
    tenant?: boolean;
}

const NAMESPACE_NAME = /^[a-z][a-z0-9_.-]{0,39}$/;
const PREFIX_NAME = /^[A-Za-z0-9_.-]{1,40}$/;
const TAG_NAME = /^[A-Za-z0-9_.:@-]{1,100}$/;
const MAX_KEY_LENGTH = 512;

/** What a running wrap() answers to the callers that wait for it. */
interface Answer {
    value: unknown;
    /** true = it was already in the cache; false = the loader ran */
    cached: boolean;
}

export class CacheStore implements ICacheStore {
    readonly name: string;

    private readonly counters = { hits: 0, misses: 0, sets: 0, deletes: 0, invalidations: 0, loads: 0, coalesced: 0, errors: 0 };
    private readonly running = new Map<string, Promise<Answer>>();
    /** The stamp read the last time (null: none yet) and when it was compared */
    private seenStamp: number | null = null;
    private checkedAt = 0;

    constructor(private readonly options: CacheStoreOptions) {
        if (!NAMESPACE_NAME.test(options.namespace)) {
            throw new CacheError(`The cache namespace "${options.namespace}" is not valid: lowercase letters, digits, "_", "." and "-", starting with a letter (40 characters at most)`);
        }
        if (!PREFIX_NAME.test(options.prefix)) {
            throw new CacheError(`CACHE.PREFIX "${options.prefix}" is not valid: letters, digits, "_", "." and "-" (40 characters at most)`);
        }
        this.name = options.namespace;
    }

    //*************************************** */
    //   ICacheStore
    //*************************************** */

    async get<T = unknown>(key: string): Promise<T | undefined> {
        await this.follow();
        const found = await this.read(this.entryKey(key));
        if (found === undefined) {
            this.counters.misses++;
            return undefined;
        }
        this.counters.hits++;
        return found.value as T;
    }

    async set(key: string, value: unknown, options: CacheSetOptions = {}): Promise<void> {
        await this.write(this.entryKey(key), value, options);
    }

    async del(key: string): Promise<boolean> {
        const removed = await this.guardedRemoval(() => this.options.backend.del(this.entryKey(key)));
        this.counters.deletes++;
        await this.announce();
        return removed;
    }

    async wrap<T>(key: string, ttlSeconds: number, loader: () => Promise<T> | T, options: CacheWrapOptions = {}): Promise<T> {
        const full = this.entryKey(key);
        const waiting = this.running.get(full);
        // A transaction never waits for the run of another caller: it holds a connection, and that run may be waiting for one
        if (waiting !== undefined && currentTransaction() !== null) {
            return (await this.readOrLoad(full, ttlSeconds, loader, options)).value as T;
        }
        if (waiting !== undefined) {
            // Single-flight: the same key is being read or loaded right now, share that run
            return waiting.then((answer) => {
                if (answer.cached) this.counters.hits++;
                else this.counters.coalesced++;
                return answer.value as T;
            });
        }
        const run = this.readOrLoad(full, ttlSeconds, loader, options).finally(() => this.running.delete(full));
        this.running.set(full, run);
        return run.then((answer) => answer.value as T);
    }

    async invalidateTag(tag: string): Promise<number> {
        const removed = await this.guardedRemoval(() => this.options.backend.deleteByTag(this.tagKey(tag)));
        this.counters.invalidations++;
        await this.announce();
        return removed;
    }

    async clear(): Promise<void> {
        await this.guardedRemoval(() => this.options.backend.deleteByPrefix(this.namespacePrefix()));
        this.counters.invalidations++;
        await this.announce();
    }

    async invalidateLocal(): Promise<void> {
        // Compare the stamp again at the next call (a change may have moved it a moment ago)
        this.checkedAt = 0;
        await this.options.backend.deleteByPrefix(this.namespacePrefix());
    }

    stats(): CacheStats {
        const reads = this.counters.hits + this.counters.misses;
        return {
            namespace: this.name,
            driver: this.options.backend.driver,
            ...this.counters,
            hitRate: reads === 0 ? 0 : this.counters.hits / reads,
        };
    }

    //*************************************** */
    //   Inside
    //*************************************** */

    /** The answer of one wrap(): the entry, or what the loader returns (stored for the next callers). */
    private async readOrLoad<T>(full: string, ttlSeconds: number, loader: () => Promise<T> | T, options: CacheWrapOptions): Promise<Answer> {
        await this.follow();
        const found = await this.read(full);
        if (found !== undefined) {
            this.counters.hits++;
            return { value: found.value, cached: true };
        }
        this.counters.misses++;
        this.counters.loads++;
        const value = await loader();
        // What a transaction reads may have its own changes, not saved yet: it is for it, not for the others
        if (currentTransaction() === null) await this.write(full, value, { ttlSeconds, tags: options.tags });
        return { value, cached: false };
    }

    /** The entry of a complete key; undefined when it is missing or the driver failed. */
    private async read(full: string): Promise<{ value: unknown } | undefined> {
        try {
            return await this.options.backend.get(full);
        } catch (error) {
            this.failed("read", error);
            return undefined;
        }
    }

    /** Stores a value; a failure of the driver is counted and skipped. undefined is never stored. */
    private async write(full: string, value: unknown, options: CacheSetOptions): Promise<void> {
        if (value === undefined) return;
        const ttl = options.ttlSeconds;
        const seconds = typeof ttl === "number" && Number.isFinite(ttl) && ttl >= 0 ? ttl : Math.max(0, Number(this.options.defaultTtlSeconds()) || 0);
        const tags = (options.tags ?? []).map(tag => this.tagKey(tag));
        try {
            await this.options.backend.set(full, value, seconds, tags);
            this.counters.sets++;
        } catch (error) {
            this.failed("write", error);
        }
    }

    /** Removes through the driver; a failure is counted and thrown. */
    private async guardedRemoval<T>(work: () => Promise<T>): Promise<T> {
        try {
            return await work();
        } catch (error) {
            this.failed("remove", error);
            throw error;
        }
    }

    private failed(action: string, error: unknown): void {
        this.counters.errors++;
        debuggingMessage(`Cache ${this.name}: the ${this.options.backend.driver} driver failed to ${action}: ${String((error as Error)?.message ?? error)}`);
    }

    /** The other processes empty their copy of this namespace (not needed when the driver is shared). */
    private async announce(): Promise<void> {
        if (this.options.stamp !== undefined && !this.options.backend.shared) {
            await bumpStamp(this.options.stamp);
        }
    }

    /**
     * Compares the stamp of the namespace (at most every checkSeconds) and empties this process's
     * copy when another process moved it.
     */
    private async follow(): Promise<void> {
        const stamp = this.options.stamp;
        if (stamp === undefined || this.options.backend.shared) return;
        const checkMs = Math.max(0, Number(this.options.checkSeconds?.() ?? 1) || 0) * 1000;
        if (this.seenStamp !== null && checkMs > 0 && Date.now() - this.checkedAt < checkMs) return;
        if (checkMs === 0 || stampsAgeMs() >= checkMs) await refreshStamps();
        this.checkedAt = Date.now();
        const current = stampOf(stamp);
        if (this.seenStamp !== null && current !== this.seenStamp) {
            await this.options.backend.deleteByPrefix(this.namespacePrefix());
        }
        this.seenStamp = current;
    }

    private namespacePrefix(): string {
        return `${this.options.prefix}:${this.options.namespace}:`;
    }

    /** "o:<organization>:" in a tenant namespace ("-" when the request has none), else nothing. */
    private tenantPart(): string {
        return this.options.tenant === true ? `o:${currentOrganizationId() ?? "-"}:` : "";
    }

    private entryKey(key: string): string {
        if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
            throw new CacheError(`A cache key is a text of 1 to ${MAX_KEY_LENGTH} characters`);
        }
        return `${this.namespacePrefix()}k:${this.tenantPart()}${key}`;
    }

    private tagKey(tag: string): string {
        if (typeof tag !== "string" || !TAG_NAME.test(tag)) {
            throw new CacheError(`The cache tag "${String(tag).slice(0, 40)}" is not valid: letters, digits and "_", ".", ":", "@", "-" (100 characters at most)`);
        }
        return `${this.namespacePrefix()}t:${this.tenantPart()}${tag}`;
    }
}

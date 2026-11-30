import NodeCache from "node-cache";
import { ICacheBackend } from "tenshi/cache/ICacheStore";

/*
    The memory driver: node-cache inside the process (CACHE.DRIVER = "memory", the default).

    - The value is kept as it is (no copy): a cached value must be treated as read-only.
    - Tags: an index tag -> keys, kept in step with the entries (an entry that expires or is removed
      leaves its tags).
    - MAX_KEYS: when the cache is full, the oldest 10 % of the entries make room (never an error).
*/

interface Entry {
    value: unknown;
    tags: string[];
}

export class MemoryCacheBackend implements ICacheBackend {
    readonly driver = "memory";
    readonly shared = false;

    private readonly cache: NodeCache;
    private readonly keysByTag = new Map<string, Set<string>>();

    /** @param maxKeys the most entries kept (0 = no limit) */
    constructor(private readonly maxKeys: number = 0) {
        this.cache = new NodeCache({ stdTTL: 0, checkperiod: 60, useClones: false });
        // An entry that expired or was removed leaves the tag index
        this.cache.on("expired", (_key: string, entry: Entry) => this.unindex(_key, entry));
        this.cache.on("del", (_key: string, entry: Entry) => this.unindex(_key, entry));
    }

    async get(key: string): Promise<{ value: unknown } | undefined> {
        const entry = this.cache.get<Entry>(key);
        return entry === undefined ? undefined : { value: entry.value };
    }

    async set(key: string, value: unknown, ttlSeconds: number, tags: string[]): Promise<void> {
        const isNew = !this.cache.has(key);
        if (isNew && this.maxKeys > 0 && this.cache.getStats().keys >= this.maxKeys) {
            this.makeRoom();
        }
        // Replacing an entry: it may have had other tags
        if (!isNew) this.cache.del(key);
        const uniqueTags = [...new Set(tags)];
        this.cache.set(key, { value, tags: uniqueTags } as Entry, ttlSeconds);
        for (const tag of uniqueTags) {
            const keys = this.keysByTag.get(tag) ?? new Set<string>();
            keys.add(key);
            this.keysByTag.set(tag, keys);
        }
    }

    async del(key: string): Promise<boolean> {
        return this.cache.del(key) > 0;
    }

    async deleteByTag(tag: string): Promise<number> {
        const keys = [...(this.keysByTag.get(tag) ?? [])];
        return this.cache.del(keys);
    }

    async deleteByPrefix(prefix: string): Promise<number> {
        return this.cache.del(this.cache.keys().filter(key => key.startsWith(prefix)));
    }

    async close(): Promise<void> {
        this.cache.close();
        this.cache.flushAll();
        this.keysByTag.clear();
    }

    /** Removes the oldest tenth of the entries (node-cache lists the keys oldest first). */
    private makeRoom(): void {
        this.cache.del(this.cache.keys().slice(0, Math.max(1, Math.ceil(this.maxKeys / 10))));
    }

    private unindex(key: string, entry: Entry): void {
        for (const tag of entry.tags) {
            // An entry that expires is announced twice by node-cache ("del" and then "expired"): the second
            // time its tags already left the index (this threw inside the timer of node-cache)
            const keys = this.keysByTag.get(tag);
            if (keys === undefined) continue;
            keys.delete(key);
            if (keys.size === 0) this.keysByTag.delete(tag);
        }
    }
}

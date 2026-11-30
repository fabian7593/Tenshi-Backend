import { ICacheBackend } from "tenshi/cache/ICacheStore";

/*
    The Redis driver (CACHE.DRIVER = "redis"): one memory shared by every process of the cluster.

    It talks to the client through RedisClientLike, the few commands of "ioredis" it needs, so the
    package is only loaded when this driver is chosen (RedisConnection.ts) and the tests use a fake
    client. Values are stored as JSON text, the tags of an entry as Redis sets (tag -> keys).
*/

/** The commands of an ioredis client that this driver uses. */
export interface RedisClientLike {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, mode?: "EX", seconds?: number): Promise<unknown>;
    del(...keys: string[]): Promise<number>;
    sadd(key: string, ...members: string[]): Promise<number>;
    smembers(key: string): Promise<string[]>;
    ttl(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<number>;
    persist(key: string): Promise<number>;
    scan(cursor: string, matchToken: "MATCH", pattern: string, countToken: "COUNT", count: number): Promise<[string, string[]]>;
    quit(): Promise<unknown>;
}

/** Keys removed with one DEL (a very long list would block the server). */
const DELETE_BATCH = 500;

export class RedisCacheBackend implements ICacheBackend {
    readonly driver = "redis";
    readonly shared = true;

    constructor(private readonly client: RedisClientLike) {}

    async get(key: string): Promise<{ value: unknown } | undefined> {
        const text = await this.client.get(key);
        return text === null ? undefined : { value: (JSON.parse(text) as { v: unknown }).v };
    }

    async set(key: string, value: unknown, ttlSeconds: number, tags: string[]): Promise<void> {
        const text = JSON.stringify({ v: value });
        if (ttlSeconds > 0) {
            await this.client.set(key, text, "EX", Math.ceil(ttlSeconds));
        } else {
            await this.client.set(key, text);
        }
        for (const tag of new Set(tags)) {
            // Read before adding: -2 = the set does not exist yet, -1 = it exists and never expires
            const current = await this.client.ttl(tag);
            await this.client.sadd(tag, key);
            await this.keepTagAtLeast(tag, ttlSeconds, current);
        }
    }

    async del(key: string): Promise<boolean> {
        return (await this.client.del(key)) > 0;
    }

    async deleteByTag(tag: string): Promise<number> {
        const keys = await this.client.smembers(tag);
        const removed = await this.deleteKeys(keys);
        await this.client.del(tag);
        return removed;
    }

    async deleteByPrefix(prefix: string): Promise<number> {
        // The prefix is made of letters, digits and "_.:-" only (CacheStore checks every name), so it has no glob characters
        let cursor = "0";
        let removed = 0;
        do {
            const [next, keys] = await this.client.scan(cursor, "MATCH", `${prefix}*`, "COUNT", DELETE_BATCH);
            removed += await this.deleteKeys(keys);
            cursor = next;
        } while (cursor !== "0");
        return removed;
    }

    async close(): Promise<void> {
        await this.client.quit();
    }

    /** The tag set must live as long as its longest entry (0 = an entry that never expires). */
    private async keepTagAtLeast(tag: string, ttlSeconds: number, currentTtl: number): Promise<void> {
        if (ttlSeconds <= 0) {
            await this.client.persist(tag);
        } else if (currentTtl !== -1) {
            // A set that already never expires (an entry without ttl has this tag) stays as it is
            await this.client.expire(tag, Math.max(currentTtl, Math.ceil(ttlSeconds)));
        }
    }

    private async deleteKeys(keys: string[]): Promise<number> {
        let removed = 0;
        for (let from = 0; from < keys.length; from += DELETE_BATCH) {
            removed += await this.client.del(...keys.slice(from, from + DELETE_BATCH));
        }
        return removed;
    }
}


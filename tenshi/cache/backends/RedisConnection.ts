import { CacheError } from "tenshi/cache/ICacheStore";
import { RedisClientLike } from "tenshi/cache/backends/RedisCacheBackend";

/*
    Opens the connection of the Redis driver. The package "ioredis" (MIT) is an optional dependency:
    it is only loaded here, and only when CACHE.DRIVER is "redis". Without the package, or without a
    server to talk to, the start stops with a message that says what to do. The address (it may hold
    a password) is never written in a message.
*/

/** Loads a package by name (require, replaceable in the tests). */
export type ModuleLoader = (name: string) => any;

/** What the connection needs from the configuration (CACHE.REDIS). */
export interface RedisConnectionSettings {
    /** redis://[user:password@]host:port[/db] (rediss:// for TLS). Better set it with TENSHI_REDIS_URL */
    URL: string;
}

/** The client connected and checked with a PING. */
export async function connectRedis(settings: RedisConnectionSettings, load: ModuleLoader = require): Promise<RedisClientLike> {
    if (settings.URL.trim() === "") {
        throw new CacheError("CACHE.DRIVER is \"redis\" but CACHE.REDIS.URL is empty (set it, or the environment variable TENSHI_REDIS_URL).");
    }
    let Redis: any;
    try {
        Redis = load("ioredis");
    } catch {
        throw new CacheError("CACHE.DRIVER is \"redis\" but the package \"ioredis\" is not installed: run \"npm install ioredis\", or use CACHE.DRIVER \"memory\".");
    }
    // Without retries: a start against a server that is down must fail, not wait for ever
    const client = new (Redis.default ?? Redis)(settings.URL, {
        lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null, connectTimeout: 5000,
    });
    try {
        await client.connect();
        await client.ping();
    } catch (error: any) {
        client.disconnect();
        throw new CacheError(`CACHE.DRIVER is "redis" but the server of CACHE.REDIS.URL cannot be reached: ${String(error?.message ?? error)}`);
    }
    return client as RedisClientLike;
}

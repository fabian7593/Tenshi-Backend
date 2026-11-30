import ConfigManager, { applyEnvOverrides, normalizeCacheConfig } from '@TenshiJS/config/ConfigManager';
import {
    cacheInfo, cacheNamespace, cacheNamespaceNames, cacheStatistics, closeCache, defineCacheNamespace, getCache,
    isolatedNamespace, resetCacheForTests, startCache,
} from '@TenshiJS/cache/CacheFactory';
import { CacheError } from '@TenshiJS/cache/ICacheStore';
import { connectRedis } from '@TenshiJS/cache/backends/RedisConnection';
import { FakeRedis } from '../support/FakeRedis';

/*
    The factory of the cache: memory by default, Redis only when it is chosen (and then its
    package and server must be there), the namespaces, and the CACHE section of the configuration.
*/
jest.mock('tenshi/cache/VersionStamps', () => ({
    refreshStamps: async () => undefined,
    stampOf: () => 0,
    stampsAgeMs: () => 0,
    bumpStamp: async () => undefined,
}));

const cacheConfig = () => ConfigManager.getInstance().getConfig().CACHE;
let saved: ReturnType<typeof cacheConfig>;

beforeEach(() => {
    saved = JSON.parse(JSON.stringify(cacheConfig()));
    resetCacheForTests();
});

afterEach(() => {
    Object.assign(cacheConfig(), saved);
    resetCacheForTests();
});

/** A class that behaves like the Redis class of ioredis, for connectRedis. */
function fakeRedisClass(behaviour: { connectError?: Error } = {}) {
    const instances: any[] = [];
    class FakeRedisClass extends FakeRedis {
        readonly disconnect = jest.fn();
        constructor(readonly url: string, readonly options: Record<string, unknown>) {
            super();
            instances.push(this);
        }
        async connect() { if (behaviour.connectError) throw behaviour.connectError; }
        async ping() { return 'PONG'; }
    }
    return { FakeRedisClass, instances };
}

describe('the CACHE section of the configuration', () => {
    it('is the memory of each process by default, with safe defaults', () => {
        expect(normalizeCacheConfig(undefined)).toEqual({
            DRIVER: 'memory', PREFIX: 'tenshi', DEFAULT_TTL_SECONDS: 300, MAX_KEYS: 10000, STAMP_CHECK_SECONDS: 1,
            REDIS: { URL: '' }, HTTP: { RULES: [] },
        });
        // The development configuration needs no CACHE section at all
        expect(cacheConfig().DRIVER).toBe('memory');
    });

    it('chooses redis only when asked, and keeps the other values when they are valid', () => {
        const config = normalizeCacheConfig({
            DRIVER: 'redis', PREFIX: 'my-app', DEFAULT_TTL_SECONDS: 0, MAX_KEYS: 12.7, STAMP_CHECK_SECONDS: 3,
            REDIS: { URL: 'redis://localhost:6379' },
        });
        expect(config).toMatchObject({ DRIVER: 'redis', PREFIX: 'my-app', DEFAULT_TTL_SECONDS: 0, MAX_KEYS: 12, STAMP_CHECK_SECONDS: 3, REDIS: { URL: 'redis://localhost:6379' } });
        // Anything else is memory; a prefix with strange characters (it goes into every key) is replaced
        expect(normalizeCacheConfig({ DRIVER: 'memcached' }).DRIVER).toBe('memory');
        expect(normalizeCacheConfig({ PREFIX: 'bad prefix*' }).PREFIX).toBe('tenshi');
        expect(normalizeCacheConfig({ PREFIX: 7 }).PREFIX).toBe('tenshi');
        expect(normalizeCacheConfig({ DEFAULT_TTL_SECONDS: -1, MAX_KEYS: 'x' })).toMatchObject({ DEFAULT_TTL_SECONDS: 300, MAX_KEYS: 10000 });
    });

    it('fills the HTTP rules and drops the ones without a usable path', () => {
        const { HTTP } = normalizeCacheConfig({
            HTTP: { RULES: [
                { PATH: '/plans', MAX_AGE_SECONDS: 60, SCOPE: 'public', ETAG: false, METHODS: ['get', 'POST', 'head'] },
                { PATH: '/udc/*' },
                { PATH: 'no-slash' },
                { MAX_AGE_SECONDS: 5 },
                'not a rule',
                { PATH: '/x', METHODS: ['POST'], SCOPE: 'anything' },
            ] },
        });
        expect(HTTP.RULES).toEqual([
            { PATH: '/plans', METHODS: ['GET', 'HEAD'], MAX_AGE_SECONDS: 60, SCOPE: 'public', ETAG: false },
            { PATH: '/udc/*', METHODS: ['GET', 'HEAD'], MAX_AGE_SECONDS: 0, SCOPE: 'private', ETAG: true },
            { PATH: '/x', METHODS: ['GET', 'HEAD'], MAX_AGE_SECONDS: 0, SCOPE: 'private', ETAG: true },
        ]);
        expect(normalizeCacheConfig({ HTTP: { RULES: 'nope' } }).HTTP.RULES).toEqual([]);
    });

    it('the address of Redis comes from the environment (TENSHI_REDIS_URL), never from the file', () => {
        const config: any = {};
        expect(applyEnvOverrides(config, { TENSHI_REDIS_URL: 'redis://:secret@cache.local:6379/2' })).toEqual(['TENSHI_REDIS_URL']);
        expect(config.CACHE.REDIS.URL).toBe('redis://:secret@cache.local:6379/2');
    });
});

describe('memory driver (the default)', () => {
    it('needs nothing to start and never loads Redis', async () => {
        const loadModule = jest.fn();
        await startCache({ loadModule });
        await startCache({ loadModule });
        expect(loadModule).not.toHaveBeenCalled();
        expect(cacheInfo()).toEqual({ driver: 'memory', prefix: 'tenshi' });
        await closeCache();
        // Closing is harmless, and the memory keeps working
        await getCache().set('k', 1);
        expect(await getCache().get('k')).toBe(1);
    });

    it('works without startCache (a tool or a test that never started the application)', async () => {
        const udc = cacheNamespace('udc', { stamp: 'cache:udc' });
        await udc.set('k', [1]);
        expect(cacheNamespace('udc')).toBe(udc);
        expect(await udc.get('k')).toEqual([1]);
    });

    it('lists the namespaces, the declared ones before their first use, with their counters', async () => {
        defineCacheNamespace('declared', { tenant: true });
        await cacheNamespace('used').get('x');
        isolatedNamespace('own');
        expect(cacheNamespaceNames()).toEqual(['declared', 'own', 'used']);
        const stats = cacheStatistics();
        expect(stats.map(item => item.namespace)).toEqual(['declared', 'own', 'used']);
        expect(stats.find(item => item.namespace === 'used')).toMatchObject({ misses: 1, driver: 'memory' });
        expect(stats.find(item => item.namespace === 'declared')).toMatchObject({ hits: 0, misses: 0 });
    });

    it('makes a declared namespace the way it was declared, and an isolated one with a memory of its own', async () => {
        defineCacheNamespace('tenantic', { tenant: true });
        const store = cacheNamespace('tenantic');
        await store.set('k', 1);
        // The tenant key: another namespace made apart (isolated) never sees the entry
        const apart = isolatedNamespace('tenantic', { tenant: true });
        expect(await apart.get('k')).toBeUndefined();
        expect(cacheNamespace('tenantic')).toBe(apart);
        expect(await getCache().get('k')).toBeUndefined();
        expect(getCache().name).toBe('default');
    });

    it('uses CACHE.PREFIX and CACHE.DEFAULT_TTL_SECONDS and MAX_KEYS of the configuration', async () => {
        // The memory driver is made on first use, with the MAX_KEYS of that moment
        cacheConfig().MAX_KEYS = 2;
        cacheConfig().PREFIX = 'bad prefix';
        expect(() => cacheNamespace('x')).toThrow(CacheError);
        cacheConfig().PREFIX = 'mine';
        const store = cacheNamespace('limited');
        await store.set('a', 1);
        await store.set('b', 2);
        await store.set('c', 3);
        expect(await store.get('a')).toBeUndefined();
        expect(await store.get('c')).toBe(3);
        expect(cacheInfo().prefix).toBe('mine');
    });
});

describe('redis driver (only when the application chooses it)', () => {
    it('stops the start with a clear message when nothing says where the server is', async () => {
        cacheConfig().DRIVER = 'redis';
        cacheConfig().REDIS.URL = '';
        await expect(startCache({ loadModule: jest.fn() })).rejects.toThrow(/CACHE\.REDIS\.URL is empty.*TENSHI_REDIS_URL/);
    });

    it('stops the start when the package ioredis is not installed', async () => {
        cacheConfig().DRIVER = 'redis';
        cacheConfig().REDIS.URL = 'redis://localhost:6379';
        const loadModule = jest.fn(() => { throw new Error("Cannot find module 'ioredis'"); });
        await expect(startCache({ loadModule })).rejects.toThrow(/package "ioredis" is not installed.*npm install ioredis/);
        expect(loadModule).toHaveBeenCalledWith('ioredis');
    });

    it('stops the start when the server cannot be reached, without writing the address', async () => {
        cacheConfig().DRIVER = 'redis';
        cacheConfig().REDIS.URL = 'redis://:topsecret@cache.local:6379';
        const { FakeRedisClass, instances } = fakeRedisClass({ connectError: new Error('connect ECONNREFUSED') });
        const failure = await startCache({ loadModule: () => FakeRedisClass }).catch(error => error);
        expect(failure).toBeInstanceOf(CacheError);
        expect(failure.message).toMatch(/cannot be reached: connect ECONNREFUSED/);
        expect(failure.message).not.toContain('topsecret');
        expect(instances[0].disconnect).toHaveBeenCalled();
        // The cache is not usable after a failed start
        expect(() => cacheNamespace('x')).toThrow(/call startCache/);
    });

    it('connects (the class of the package may be its default export), shares one memory and closes', async () => {
        cacheConfig().DRIVER = 'redis';
        cacheConfig().REDIS.URL = 'redis://localhost:6379';
        const { FakeRedisClass, instances } = fakeRedisClass();
        await startCache({ loadModule: () => ({ default: FakeRedisClass }) });
        await startCache({ loadModule: () => { throw new Error('not twice'); } });
        expect(instances).toHaveLength(1);
        expect(instances[0].url).toBe('redis://localhost:6379');
        expect(instances[0].options).toMatchObject({ lazyConnect: true, maxRetriesPerRequest: 1 });
        expect((instances[0].options.retryStrategy as () => unknown)()).toBeNull();

        const store = cacheNamespace('shared');
        await store.set('k', { a: 1 }, { tags: ['t'] });
        expect(await store.get('k')).toEqual({ a: 1 });
        expect(store.stats().driver).toBe('redis');
        expect(cacheInfo().driver).toBe('redis');
        // What the permissions and the plans keep (Maps) stays in the memory of the process
        expect(isolatedNamespace('permissions').stats().driver).toBe('memory');

        await closeCache();
        expect(instances[0].quit).toHaveBeenCalled();
        // The namespaces of the closed driver are made again when they are used; the isolated ones stay
        expect(cacheNamespaceNames()).toContain('permissions');
        expect(() => cacheNamespace('shared')).toThrow(/call startCache/);
    });

    it('takes a client that was already opened (tests)', async () => {
        cacheConfig().DRIVER = 'redis';
        const client = new FakeRedis();
        await startCache({ redisClient: client });
        await cacheNamespace('direct').set('k', 1);
        expect(await cacheNamespace('direct').get('k')).toBe(1);
    });

    it('connectRedis accepts the plain export of the package too', async () => {
        const { FakeRedisClass } = fakeRedisClass();
        const client = await connectRedis({ URL: 'redis://localhost' }, () => FakeRedisClass);
        expect(client).toBeInstanceOf(FakeRedisClass);
        await expect(connectRedis({ URL: '   ' }, () => FakeRedisClass)).rejects.toThrow(CacheError);
    });
});

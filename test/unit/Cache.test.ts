import { CacheStore } from '@TenshiJS/cache/CacheStore';
import { CacheError, ICacheBackend } from '@TenshiJS/cache/ICacheStore';
import { MemoryCacheBackend } from '@TenshiJS/cache/backends/MemoryCacheBackend';
import { RedisCacheBackend } from '@TenshiJS/cache/backends/RedisCacheBackend';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { FakeRedis } from '../support/FakeRedis';

/*
    The cache of without a database: the memory driver, the Redis driver with a fake client,
    the shared part (CacheStore: single-flight, tags, ttl, stats, tenant, stamps) and its failures.
    The stamps of the database are replaced by a table in memory shared by the "processes" of a test.
*/

// The stamps: `shared` stands for the table tenshi_cache_versions, `known` for what one process read
const mockStamps = new Map<string, number>();
const mockKnown = new Map<string, number>();
let mockReadAt = 0;
jest.mock('tenshi/cache/VersionStamps', () => ({
    refreshStamps: jest.fn(async () => {
        for (const [name, version] of mockStamps) mockKnown.set(name, version);
        mockReadAt = Date.now();
    }),
    stampOf: (name: string) => mockKnown.get(name) ?? 0,
    stampsAgeMs: () => (mockReadAt === 0 ? Infinity : Date.now() - mockReadAt),
    bumpStamp: jest.fn(async (name: string) => { mockStamps.set(name, (mockStamps.get(name) ?? 0) + 1); }),
}));
import { bumpStamp, refreshStamps } from 'tenshi/cache/VersionStamps';
import { runInTransactionScope } from 'tenshi/persistance/TransactionScope';

function storeOf(backend: ICacheBackend = new MemoryCacheBackend(), extra: Partial<ConstructorParameters<typeof CacheStore>[0]> = {}): CacheStore {
    return new CacheStore({ backend, prefix: 'app', namespace: 'test', defaultTtlSeconds: () => 300, ...extra });
}

/** A promise that is resolved by hand. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}

let clockOffsetMs = 0;
const realNow = Date.now.bind(Date);

let clock: jest.SpyInstance;

beforeEach(() => {
    mockStamps.clear();
    mockKnown.clear();
    mockReadAt = 0;
    clockOffsetMs = 0;
    clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
    (bumpStamp as jest.Mock).mockClear();
    (refreshStamps as jest.Mock).mockClear();
});

afterEach(() => clock.mockRestore());

describe('MemoryCacheBackend', () => {
    it('keeps values (also null), forgets them with del and answers undefined for the missing ones', async () => {
        const backend = new MemoryCacheBackend();
        await backend.set('a', { x: 1 }, 0, []);
        await backend.set('n', null, 0, []);
        expect(await backend.get('a')).toEqual({ value: { x: 1 } });
        expect(await backend.get('n')).toEqual({ value: null });
        expect(await backend.get('missing')).toBeUndefined();
        expect(await backend.del('a')).toBe(true);
        expect(await backend.del('a')).toBe(false);
        await backend.close();
    });

    it('expires an entry after its ttl and removes it from the tag index', async () => {
        const backend = new MemoryCacheBackend();
        await backend.set('short', 1, 10, ['t']);
        await backend.set('long', 2, 0, ['t']);
        clockOffsetMs = 11_000;
        expect(await backend.get('short')).toBeUndefined();
        expect(await backend.get('long')).toEqual({ value: 2 });
        // Only the entry that is still there is removed by the tag
        expect(await backend.deleteByTag('t')).toBe(1);
        expect(await backend.get('long')).toBeUndefined();
        await backend.close();
    });

    it('The last entry of a tag that expires leaves the index without throwing (node-cache announces it twice)', async () => {
        const backend = new MemoryCacheBackend();
        await backend.set('alone', 1, 10, ['only']);
        clockOffsetMs = 11_000;
        expect(await backend.get('alone')).toBeUndefined();
        expect(await backend.deleteByTag('only')).toBe(0);
        await backend.close();
    });

    it('removes by tag, handles an unknown tag and a replaced entry with other tags', async () => {
        const backend = new MemoryCacheBackend();
        await backend.set('a', 1, 0, ['x', 'y', 'x']);
        await backend.set('b', 2, 0, ['y']);
        await backend.set('c', 3, 0, ['z']);
        expect(await backend.deleteByTag('nothing')).toBe(0);
        // a is replaced: it no longer has the tag x
        await backend.set('a', 10, 0, ['y']);
        expect(await backend.deleteByTag('x')).toBe(0);
        expect(await backend.deleteByTag('y')).toBe(2);
        expect(await backend.get('c')).toEqual({ value: 3 });
        await backend.close();
    });

    it('removes by prefix', async () => {
        const backend = new MemoryCacheBackend();
        await backend.set('one:1', 1, 0, []);
        await backend.set('one:2', 2, 0, []);
        await backend.set('two:1', 3, 0, []);
        expect(await backend.deleteByPrefix('one:')).toBe(2);
        expect(await backend.get('two:1')).toEqual({ value: 3 });
        await backend.close();
    });

    it('with MAX_KEYS makes room by removing the oldest entries, never failing', async () => {
        const backend = new MemoryCacheBackend(10);
        for (let i = 0; i < 10; i++) await backend.set(`k${i}`, i, 0, []);
        await backend.set('k10', 10, 0, []);
        // The oldest tenth (one entry) left
        expect(await backend.get('k0')).toBeUndefined();
        expect(await backend.get('k1')).toEqual({ value: 1 });
        expect(await backend.get('k10')).toEqual({ value: 10 });
        // Replacing a key that is there does not remove anything
        await backend.set('k1', 11, 0, []);
        expect(await backend.get('k2')).toEqual({ value: 2 });
        await backend.close();
    });
});

describe('RedisCacheBackend (fake client)', () => {
    it('stores JSON with the ttl of Redis, also null, and answers undefined for a missing key', async () => {
        const client = new FakeRedis();
        const backend = new RedisCacheBackend(client);
        expect(backend.shared).toBe(true);
        await backend.set('a', { list: [1, 2] }, 60, []);
        await backend.set('n', null, 0, []);
        expect(await backend.get('a')).toEqual({ value: { list: [1, 2] } });
        expect(await backend.get('n')).toEqual({ value: null });
        expect(await backend.get('missing')).toBeUndefined();
        expect(client.ttlOf('a')).toBe(60);
        expect(client.ttlOf('n')).toBe(-1);
        expect(await backend.del('a')).toBe(true);
        expect(await backend.del('a')).toBe(false);
    });

    it('keeps the tag set as long as its longest entry', async () => {
        const client = new FakeRedis();
        const backend = new RedisCacheBackend(client);
        await backend.set('a', 1, 30, ['t']);
        expect(client.ttlOf('t')).toBe(30);
        // A longer entry stretches it; a shorter one does not shrink it
        await backend.set('b', 2, 90, ['t']);
        expect(client.ttlOf('t')).toBe(90);
        await backend.set('c', 3, 10, ['t']);
        expect(client.ttlOf('t')).toBe(90);
        // An entry that never expires makes the set never expire; a later one with a ttl leaves it so
        await backend.set('d', 4, 0, ['t']);
        expect(client.ttlOf('t')).toBe(-1);
        await backend.set('e', 5, 20, ['t']);
        expect(client.ttlOf('t')).toBe(-1);
        expect(await backend.deleteByTag('t')).toBe(5);
        expect(client.has('t')).toBe(false);
        expect(await backend.get('a')).toBeUndefined();
        expect(await backend.deleteByTag('t')).toBe(0);
    });

    it('removes by prefix across the pages of SCAN and in batches', async () => {
        const client = new FakeRedis(40);
        const backend = new RedisCacheBackend(client);
        for (let i = 0; i < 1200; i++) await backend.set(`app:ns:k:${i}`, i, 0, []);
        await backend.set('app:other:k:1', 1, 0, []);
        expect(await backend.deleteByPrefix('app:ns:')).toBe(1200);
        expect(await backend.get('app:other:k:1')).toEqual({ value: 1 });
        expect(client.deleteCalls.every(size => size <= 500)).toBe(true);
    });

    it('closes the connection', async () => {
        const client = new FakeRedis();
        await new RedisCacheBackend(client).close();
        expect(client.quit).toHaveBeenCalled();
    });
});

describe('CacheStore', () => {
    it('gets, sets, deletes, and answers undefined for what is missing', async () => {
        const store = storeOf();
        expect(await store.get('a')).toBeUndefined();
        await store.set('a', { n: 1 });
        expect(await store.get('a')).toEqual({ n: 1 });
        expect(await store.del('a')).toBe(true);
        expect(await store.del('a')).toBe(false);
        // undefined is never stored
        await store.set('u', undefined);
        expect(await store.get('u')).toBeUndefined();
        expect(store.name).toBe('test');
    });

    it('uses the default ttl, its own ttl, or no expiry', async () => {
        const store = storeOf(new MemoryCacheBackend(), { defaultTtlSeconds: () => 100 });
        await store.set('default', 1);
        await store.set('own', 2, { ttlSeconds: 10 });
        await store.set('forever', 3, { ttlSeconds: 0 });
        // A wrong ttl falls back to the default
        await store.set('wrong', 4, { ttlSeconds: -5 });
        clockOffsetMs = 11_000;
        expect(await store.get('own')).toBeUndefined();
        expect(await store.get('default')).toBe(1);
        clockOffsetMs = 101_000;
        expect(await store.get('default')).toBeUndefined();
        expect(await store.get('wrong')).toBeUndefined();
        expect(await store.get('forever')).toBe(3);
    });

    it('treats a default ttl that is not a number as no expiry', async () => {
        const store = storeOf(new MemoryCacheBackend(), { defaultTtlSeconds: () => NaN });
        await store.set('a', 1);
        clockOffsetMs = 999_999_000;
        expect(await store.get('a')).toBe(1);
    });

    it('wrap loads once, then answers from the cache; a loader that returns undefined stores nothing', async () => {
        const store = storeOf();
        const loader = jest.fn(async () => ({ rows: 3 }));
        expect(await store.wrap('k', 60, loader)).toEqual({ rows: 3 });
        expect(await store.wrap('k', 60, loader)).toEqual({ rows: 3 });
        expect(loader).toHaveBeenCalledTimes(1);

        const nothing = jest.fn(() => undefined);
        expect(await store.wrap('none', 60, nothing)).toBeUndefined();
        expect(await store.wrap('none', 60, nothing)).toBeUndefined();
        expect(nothing).toHaveBeenCalledTimes(2);
        // A synchronous loader works too
        expect(await store.wrap('sync', 60, () => 7)).toBe(7);
    });

    it('single-flight: 10 callers of the same empty key run the loader once', async () => {
        const store = storeOf();
        const gate = deferred<string>();
        const loader = jest.fn(() => gate.promise);
        const callers = Array.from({ length: 10 }, () => store.wrap('same', 60, loader));
        // Let every caller reach the cache before the loader answers
        await new Promise(resolve => setImmediate(resolve));
        gate.resolve('value');
        expect(await Promise.all(callers)).toEqual(Array(10).fill('value'));
        expect(loader).toHaveBeenCalledTimes(1);
        const stats = store.stats();
        expect(stats.loads).toBe(1);
        expect(stats.coalesced).toBe(9);
        expect(stats.misses).toBe(1);
    });

    it('a transaction never waits for the load of another caller, and what it reads is only for it', async () => {
        const store = storeOf();
        const gate = deferred<string>();
        const outside = store.wrap('same', 60, () => gate.promise);
        await new Promise(resolve => setImmediate(resolve));
        const inside = <T>(work: () => Promise<T>) => runInTransactionScope({ manager: {} as any, afterCommit: [], lockConflict: false }, work);
        // The load of the other one is still running (it may be waiting for the connection this transaction holds)
        expect(await inside(() => store.wrap('same', 60, async () => 'not saved yet'))).toBe('not saved yet');
        gate.resolve('value');
        expect(await outside).toBe('value');
        expect(await inside(() => store.wrap('other', 60, async () => 'not saved yet'))).toBe('not saved yet');
        expect(await store.get('other')).toBeUndefined();
    });

    it('single-flight on a key that is already cached counts the callers as hits', async () => {
        const store = storeOf();
        await store.set('hot', 'v');
        const loader = jest.fn(async () => 'never');
        const answers = await Promise.all([store.wrap('hot', 60, loader), store.wrap('hot', 60, loader), store.wrap('hot', 60, loader)]);
        expect(answers).toEqual(['v', 'v', 'v']);
        expect(loader).not.toHaveBeenCalled();
        expect(store.stats().hits).toBe(3);
        expect(store.stats().coalesced).toBe(0);
    });

    it('different keys load at the same time; a failing loader stores nothing and reaches every waiter', async () => {
        const store = storeOf();
        const a = deferred<string>();
        const b = deferred<string>();
        const first = store.wrap('a', 60, () => a.promise);
        const second = store.wrap('b', 60, () => b.promise);
        b.resolve('B');
        a.resolve('A');
        expect(await Promise.all([first, second])).toEqual(['A', 'B']);

        const failure = deferred<string>();
        const loader = jest.fn(() => failure.promise);
        const waiting = [store.wrap('bad', 60, loader), store.wrap('bad', 60, loader)];
        await new Promise(resolve => setImmediate(resolve));
        failure.reject(new Error('boom'));
        for (const call of waiting) await expect(call).rejects.toThrow('boom');
        expect(loader).toHaveBeenCalledTimes(1);
        // The failure was not stored: the next call tries again
        expect(await store.wrap('bad', 60, async () => 'fixed')).toBe('fixed');
    });

    it('tags: invalidateTag removes every entry with the tag and only those', async () => {
        const store = storeOf();
        await store.set('a', 1, { tags: ['group:1'] });
        await store.set('b', 2, { tags: ['group:1', 'other'] });
        await store.set('c', 3, { tags: ['group:2'] });
        await store.wrap('d', 60, () => 4, { tags: ['group:1'] });
        expect(await store.invalidateTag('group:1')).toBe(3);
        expect(await store.get('a')).toBeUndefined();
        expect(await store.get('b')).toBeUndefined();
        expect(await store.get('d')).toBeUndefined();
        expect(await store.get('c')).toBe(3);
        expect(await store.invalidateTag('group:1')).toBe(0);
        expect(store.stats().invalidations).toBe(2);
    });

    it('clear removes the namespace and not its neighbours; two prefixes never meet', async () => {
        const backend = new MemoryCacheBackend();
        const one = storeOf(backend, { namespace: 'one' });
        const two = storeOf(backend, { namespace: 'two' });
        const otherApp = storeOf(backend, { namespace: 'one', prefix: 'other' });
        await one.set('k', 1);
        await two.set('k', 2);
        await otherApp.set('k', 3);
        await one.clear();
        expect(await one.get('k')).toBeUndefined();
        expect(await two.get('k')).toBe(2);
        expect(await otherApp.get('k')).toBe(3);
    });

    it('stats: hits, misses, sets, deletes, hit rate and the driver', async () => {
        const store = storeOf();
        expect(store.stats()).toMatchObject({ namespace: 'test', driver: 'memory', hits: 0, misses: 0, hitRate: 0 });
        await store.get('a');
        await store.set('a', 1);
        await store.get('a');
        await store.get('a');
        await store.del('a');
        expect(store.stats()).toMatchObject({ hits: 2, misses: 1, sets: 1, deletes: 1, errors: 0 });
        expect(store.stats().hitRate).toBeCloseTo(2 / 3);
    });

    it('refuses names, keys and tags that are not valid', async () => {
        expect(() => storeOf(new MemoryCacheBackend(), { namespace: 'Bad Name' })).toThrow(CacheError);
        expect(() => storeOf(new MemoryCacheBackend(), { prefix: 'bad prefix' })).toThrow(CacheError);
        const store = storeOf();
        await expect(store.get('')).rejects.toThrow(CacheError);
        await expect(store.set('x'.repeat(513), 1)).rejects.toThrow(CacheError);
        await expect(store.wrap('', 1, () => 1)).rejects.toThrow(CacheError);
        await expect(store.invalidateTag('has space')).rejects.toThrow(CacheError);
        await expect(store.set('k', 1, { tags: ['bad tag'] })).rejects.toThrow(CacheError);
        await expect(store.invalidateTag(undefined as any)).rejects.toThrow(CacheError);
    });

    it('keeps the organizations apart in a tenant namespace (org A never gets an entry of org B)', async () => {
        const store = storeOf(new MemoryCacheBackend(), { tenant: true });
        await runWithTenant('org-a', () => store.set('settings', { owner: 'A' }, { tags: ['settings'] }));
        await runWithTenant('org-b', () => store.set('settings', { owner: 'B' }, { tags: ['settings'] }));

        expect(await runWithTenant('org-a', () => store.get('settings'))).toEqual({ owner: 'A' });
        expect(await runWithTenant('org-b', () => store.get('settings'))).toEqual({ owner: 'B' });
        // No organization (or another one) never sees them
        expect(await store.get('settings')).toBeUndefined();
        expect(await runWithTenant('org-c', () => store.get('settings'))).toBeUndefined();

        // wrap: each organization loads its own value, even for the same key at the same time
        const loads: string[] = [];
        const loaderFor = (org: string) => async () => { loads.push(org); return org; };
        const answers = await Promise.all([
            runWithTenant('org-a', () => store.wrap('fresh', 60, loaderFor('a'))),
            runWithTenant('org-b', () => store.wrap('fresh', 60, loaderFor('b'))),
        ]);
        expect(answers).toEqual(['a', 'b']);
        expect(loads.sort()).toEqual(['a', 'b']);

        // A tag of one organization does not touch the other one
        expect(await runWithTenant('org-a', () => store.invalidateTag('settings'))).toBe(1);
        expect(await runWithTenant('org-a', () => store.get('settings'))).toBeUndefined();
        expect(await runWithTenant('org-b', () => store.get('settings'))).toEqual({ owner: 'B' });
    });

    it('a namespace that is not tenant shares its keys, whatever the organization', async () => {
        const store = storeOf();
        await runWithTenant('org-a', () => store.set('shared', 1));
        expect(await runWithTenant('org-b', () => store.get('shared'))).toBe(1);
    });

    describe('a failing driver never breaks the caller', () => {
        function brokenBackend(fail: Array<'get' | 'set' | 'del' | 'tag' | 'prefix'>): ICacheBackend {
            const memory = new MemoryCacheBackend();
            const boom = () => Promise.reject(new Error('driver is down'));
            return {
                driver: 'memory', shared: false,
                get: (key) => (fail.includes('get') ? boom() : memory.get(key)),
                set: (key, value, ttl, tags) => (fail.includes('set') ? boom() : memory.set(key, value, ttl, tags)),
                del: (key) => (fail.includes('del') ? boom() : memory.del(key)),
                deleteByTag: (tag) => (fail.includes('tag') ? boom() : memory.deleteByTag(tag)),
                deleteByPrefix: (prefix) => (fail.includes('prefix') ? boom() : memory.deleteByPrefix(prefix)),
                close: () => memory.close(),
            };
        }

        it('a read that fails is a miss and a write that fails is skipped', async () => {
            const store = storeOf(brokenBackend(['get', 'set']));
            expect(await store.get('a')).toBeUndefined();
            await store.set('a', 1);
            expect(await store.wrap('b', 60, async () => 'loaded')).toBe('loaded');
            expect(store.stats().errors).toBe(4);
            expect(store.stats().sets).toBe(0);
        });

        it('removing does not hide a failure: stale data is worse than an error', async () => {
            const store = storeOf(brokenBackend(['del', 'tag', 'prefix']));
            await expect(store.del('a')).rejects.toThrow('driver is down');
            await expect(store.invalidateTag('t')).rejects.toThrow('driver is down');
            await expect(store.clear()).rejects.toThrow('driver is down');
            expect(store.stats().errors).toBe(3);
            expect(bumpStamp).not.toHaveBeenCalled();
        });
    });

    describe('two processes of a cluster (each with its own memory) and the stamp of the namespace', () => {
        const newProcess = () => storeOf(new MemoryCacheBackend(), { namespace: 'udc', stamp: 'cache:udc', checkSeconds: () => 0 });

        it('invalidateTag in one process empties the other one at its next call', async () => {
            const first = newProcess();
            const second = newProcess();
            await first.set('rows', [1], { tags: ['udc'] });
            await second.set('rows', [1], { tags: ['udc'] });
            await first.get('rows');
            await second.get('rows');
            expect(bumpStamp).not.toHaveBeenCalled();

            expect(await first.invalidateTag('udc')).toBe(1);
            expect(bumpStamp).toHaveBeenCalledWith('cache:udc');
            expect(await first.get('rows')).toBeUndefined();
            // The second process still had its copy until it looked at the stamp
            expect(await second.get('rows')).toBeUndefined();
            await second.set('rows', [2], { tags: ['udc'] });
            expect(await second.get('rows')).toEqual([2]);
            // A stamp that did not move leaves it alone
            expect(await second.get('rows')).toEqual([2]);
        });

        it('clear and del also reach the other process; set does not', async () => {
            const first = newProcess();
            const second = newProcess();
            await second.get('warm');
            await second.set('a', 1);
            await first.set('b', 2);
            expect(await second.get('a')).toBe(1);

            await first.del('b');
            expect(await second.get('a')).toBeUndefined();
            await second.set('a', 1);
            await first.clear();
            expect(await second.get('a')).toBeUndefined();
            expect(bumpStamp).toHaveBeenCalledTimes(2);
        });

        it('compares the stamp at most every checkSeconds', async () => {
            const first = newProcess();
            const second = storeOf(new MemoryCacheBackend(), { namespace: 'udc', stamp: 'cache:udc', checkSeconds: () => 5 });
            await second.set('rows', 1);
            expect(await second.get('rows')).toBe(1);
            const reads = (refreshStamps as jest.Mock).mock.calls.length;
            await first.clear();
            // Inside the 5 seconds it does not look: it still serves its copy
            expect(await second.get('rows')).toBe(1);
            expect((refreshStamps as jest.Mock).mock.calls.length).toBe(reads);
            clockOffsetMs = 6_000;
            expect(await second.get('rows')).toBeUndefined();
        });

        it('invalidateLocal forgets this process only, and looks at the stamp again at once', async () => {
            const first = newProcess();
            const second = newProcess();
            await first.set('a', 1);
            await second.set('a', 1);
            await first.invalidateLocal();
            expect(await first.get('a')).toBeUndefined();
            expect(await second.get('a')).toBe(1);
            expect(bumpStamp).not.toHaveBeenCalled();
        });

        it('a driver that every process shares needs no stamp: nothing is compared, nothing is moved', async () => {
            const client = new FakeRedis();
            const first = storeOf(new RedisCacheBackend(client), { stamp: 'cache:udc', checkSeconds: () => 0 });
            const second = storeOf(new RedisCacheBackend(client), { stamp: 'cache:udc', checkSeconds: () => 0 });
            await first.set('shared', 'v', { tags: ['t'] });
            expect(await second.get('shared')).toBe('v');
            await first.invalidateTag('t');
            expect(await second.get('shared')).toBeUndefined();
            expect(bumpStamp).not.toHaveBeenCalled();
            expect(refreshStamps).not.toHaveBeenCalled();
            expect(second.stats().driver).toBe('redis');
        });

        it('a namespace without a stamp never looks at one', async () => {
            const store = storeOf();
            await store.get('a');
            await store.clear();
            expect(refreshStamps).not.toHaveBeenCalled();
            expect(bumpStamp).not.toHaveBeenCalled();
        });

        it('checks the stamp on every call when checkSeconds is not given (1 second)', async () => {
            const store = storeOf(new MemoryCacheBackend(), { stamp: 'cache:udc' });
            await store.get('a');
            await store.get('a');
            expect((refreshStamps as jest.Mock).mock.calls.length).toBe(1);
        });
    });
});

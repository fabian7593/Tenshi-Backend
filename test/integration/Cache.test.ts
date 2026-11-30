import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { outsideTransaction } from '@TenshiJS/persistance/TransactionScope';
import { stampOf } from '@TenshiJS/cache/VersionStamps';
import { cacheNamespace, closeCache, resetCacheForTests, startCache } from '@TenshiJS/cache/CacheFactory';
import { CacheStore } from '@TenshiJS/cache/CacheStore';
import { MemoryCacheBackend } from '@TenshiJS/cache/backends/MemoryCacheBackend';
import { RedisCacheBackend } from '@TenshiJS/cache/backends/RedisCacheBackend';
import { connectRedis } from '@TenshiJS/cache/backends/RedisConnection';
import { PlanCatalog, CatalogSnapshot } from '@TenshiJS/billing/PlanCatalog';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import UdcRepository from '@TenshiJS/builtin/udc/repositories/UdcRepository';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The cache with a database: the stamps that carry an invalidation from one process to another (two
    namespaces with their own memory stand for two processes of a PM2 cluster), the cache of the UDC
    lists (filled, emptied by every change after its commit, never used inside a transaction), and
    an opt-in check against a real Redis (TENSHI_TEST_REDIS_URL, off by default).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const stampName = `cache:test-${run}` as const;

describeWithDb('The stamp that empties the cache of the other processes', () => {
    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM `tenshi_cache_versions` WHERE `name` = ?', [stampName]);
    });

    /** A namespace with a memory of its own: one process of the cluster (the stamp is the shared database). */
    function processOf(namespace: string) {
        return new CacheStore({
            backend: new MemoryCacheBackend(), prefix: 'test', namespace, defaultTtlSeconds: () => 300, stamp: stampName, checkSeconds: () => 0,
        });
    }

    it('a change in one process empties the others at their next call, with no message between them', async () => {
        const first = processOf("first");
        const second = processOf("second");
        await first.set('rows', ['a'], { tags: ['list'] });
        await second.set('rows', ['a'], { tags: ['list'] });
        expect(await first.get('rows')).toEqual(['a']);
        expect(await second.get('rows')).toEqual(['a']);

        await first.invalidateTag('list');
        expect(await first.get('rows')).toBeUndefined();
        // The second one learns from the number in the database
        expect(await second.get('rows')).toBeUndefined();
        expect(stampOf(stampName)).toBeGreaterThan(0);

        // Once it learned, what it stores stays until the next change
        await second.set('rows', ['b'], { tags: ['list'] });
        expect(await second.get('rows')).toEqual(['b']);
        expect(await second.get('rows')).toEqual(['b']);
        await second.clear();
        expect(await first.get('rows')).toBeUndefined();
    });

    it('a PlanCatalog loads once until its stamp moves, and invalidate() forgets it at once', async () => {
        const empty: CatalogSnapshot = { plans: [], byCode: new Map(), byId: new Map(), pricesById: new Map(), defaultPlan: null };
        const load = jest.fn(async () => empty);
        const catalog = new PlanCatalog(load);
        expect(catalog.cached().plans).toEqual([]);
        await catalog.snapshot();
        await catalog.snapshot();
        expect(load).toHaveBeenCalledTimes(1);
        expect(catalog.cached()).toBe(empty);
        await catalog.invalidate();
        expect(catalog.cached()).not.toBe(empty);
        await catalog.snapshot();
        expect(load).toHaveBeenCalledTimes(2);
    });
});

describeWithDb('The UDC lists in the cache', () => {
    let repository: UdcRepository;
    const code = (n: number) => `cache-${run}-${n}`;
    const filter = { where: { type: `CACHE_${run}`.toUpperCase().slice(0, 60) } };
    let saved: number;

    const rows = async () => (await repository.findAll(true, filter, 1, 50)) ?? [];
    const udc = () => cacheNamespace('udc', { stamp: 'cache:udc' });
    const row = (n: number, extra: Partial<UnitDynamicCentral> = {}) =>
        Object.assign(new UnitDynamicCentral(), { code: code(n), name: `Row ${n}`, type: filter.where.type, value1: String(n), ...extra });

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
        repository = new UdcRepository();
        resetCacheForTests();
        await startCache();
        saved = config.UDC.CACHE_SECONDS;
        config.UDC.CACHE_SECONDS = 300;
    });

    afterAll(async () => {
        config.UDC.CACHE_SECONDS = saved;
        const ds = await Database.getInstance();
        await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`cache-${run}-%`) });
        await ds.query('DELETE FROM `tenshi_cache_versions` WHERE `name` = ?', ['cache:udc']);
        await closeCache();
        resetCacheForTests();
        await Database.closeConnection();
    });

    it('the second read of the same list comes from the cache, the rows and the count', async () => {
        await repository.add(row(1));
        expect((await rows()).map(item => item.code)).toEqual([code(1)]);
        const before = udc().stats();
        expect((await rows()).map(item => item.code)).toEqual([code(1)]);
        const pagination = await repository.count(true, filter, 1, 50);
        expect(pagination).toMatchObject({ total: 1, page: 1, size: 50, total_pages: 1 });
        expect((await repository.count(true, filter, 1, 50))?.total).toBe(1);
        const after = udc().stats();
        expect(after.hits - before.hits).toBe(2);
        expect(after.loads - before.loads).toBe(1);
        // Another page or another filter is another question
        expect(await repository.findAll(true, filter, 2, 50)).toEqual([]);
        expect(await repository.findAll(true, { where: { code: code(1) } }, 1, 50)).toHaveLength(1);
    });

    it('every change empties the lists: add, edit, delete (logical and real), delete by condition', async () => {
        await rows();
        const created = await repository.add(row(2));
        expect((await rows()).map(item => item.code)).toEqual([code(1), code(2)]);

        await repository.update(created.id, { name: 'Renamed' }, true);
        expect((await rows()).find(item => item.code === code(2))?.name).toBe('Renamed');

        await repository.logicalRemove(created.id);
        expect((await rows()).map(item => item.code)).toEqual([code(1)]);

        const third = await repository.add(row(3));
        expect(await rows()).toHaveLength(2);
        await repository.remove(third.id);
        expect(await rows()).toHaveLength(1);

        await repository.add(row(4));
        expect(await rows()).toHaveLength(2);
        await repository.removeByOptions({ where: { code: code(4) } });
        expect(await rows()).toHaveLength(1);
    });

    it('a change inside a transaction empties the lists after its commit, never before; a rollback leaves them', async () => {
        expect(await rows()).toHaveLength(1);
        await withTransaction(async (manager) => {
            await repository.withManager(manager).add(row(5));
            // Not committed: a reader outside the transaction still gets the old list from the cache
            expect(await outsideTransaction(() => rows())).toHaveLength(1);
            // The transaction reads the database (never the cache): it sees its own change
            expect(await repository.withManager(manager).findAll(true, filter, 1, 50)).toHaveLength(2);
        });
        expect(await rows()).toHaveLength(2);

        const before = udc().stats().invalidations;
        await expect(withTransaction(async (manager) => {
            await repository.withManager(manager).add(row(6));
            throw new Error('rolled back');
        })).rejects.toThrow('rolled back');
        expect(await rows()).toHaveLength(2);
        expect(udc().stats().invalidations).toBe(before);
    });

    it('the ambient transaction is never read from the cache either', async () => {
        await withTransaction(async () => {
            const before = udc().stats();
            await repository.add(row(7));
            expect(await repository.findAll(true, filter, 1, 50)).toHaveLength(3);
            expect(udc().stats().hits).toBe(before.hits);
        });
        expect(await rows()).toHaveLength(3);
    });

    it('UDC.CACHE_SECONDS = 0 turns the cache off', async () => {
        config.UDC.CACHE_SECONDS = 0;
        try {
            const before = udc().stats();
            await rows();
            await rows();
            await repository.count(true, filter, 1, 50);
            expect(udc().stats()).toMatchObject({ hits: before.hits, loads: before.loads });
        } finally {
            config.UDC.CACHE_SECONDS = 300;
        }
    });

    it('another process learns of the change with the stamp "cache:udc"', async () => {
        const other = new CacheStore({
            backend: new MemoryCacheBackend(), prefix: 'tenshi', namespace: 'udc',
            defaultTtlSeconds: () => 300, stamp: 'cache:udc', checkSeconds: () => 0,
        });
        await other.set('rows', ['stale']);
        expect(await other.get('rows')).toEqual(['stale']);
        await repository.add(row(8));
        expect(await other.get('rows')).toBeUndefined();
    });
});

// A real Redis server: opt-in with TENSHI_TEST_REDIS_URL (off by default; nothing else needs it)
const realRedis = process.env.TENSHI_TEST_REDIS_URL ? describe : describe.skip;
realRedis('C: a real Redis server (opt-in, TENSHI_TEST_REDIS_URL)', () => {
    it('stores, expires, tags, single-flight and clear work the same as in memory', async () => {
        const client = await connectRedis({ URL: process.env.TENSHI_TEST_REDIS_URL as string });
        const backend = new RedisCacheBackend(client);
        const store = new CacheStore({ backend, prefix: `test${run}`.slice(0, 40), namespace: 'real', defaultTtlSeconds: () => 60 });
        try {
            await store.set('a', { n: 1 }, { tags: ['t'] });
            expect(await store.get('a')).toEqual({ n: 1 });
            let loads = 0;
            const answers = await Promise.all(Array.from({ length: 10 }, () => store.wrap('w', 30, async () => { loads++; return 'v'; })));
            expect(answers).toEqual(Array(10).fill('v'));
            expect(loads).toBe(1);
            expect(await store.invalidateTag('t')).toBe(1);
            expect(await store.get('a')).toBeUndefined();
        } finally {
            await store.clear();
            await backend.close();
        }
    });
});

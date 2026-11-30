import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import { Like } from 'typeorm';
import { TestItem, TestPlainItem } from '../support/entities/TestItem';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
const code = (suffix: string) => `${run}-${suffix}`;

describeWithDb('GenericRepository against MariaDB', () => {
    let repository: GenericRepository;
    let plain: GenericRepository;

    beforeAll(async () => {
        // The tables come from the migrations (the test tables of test/support/migrations, run at the
        // start with DB.MIGRATIONS_RUN; never synchronize)
        await Database.getInstance([TestItem, TestPlainItem]);
        repository = new GenericRepository(TestItem);
        plain = new GenericRepository(TestPlainItem);
        await repository.ready();
        await plain.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(TestItem).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(TestPlainItem).delete({ code: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    async function seed(suffix: string, extra: Partial<TestItem> = {}): Promise<TestItem> {
        return await repository.add({ code: code(suffix), name: `item ${suffix}`, tenant: 't1', user_id: 'alice', ...extra });
    }

    it('adds and finds by id and by code', async () => {
        const item = await seed('a');
        expect(item.id).toBeGreaterThan(0);
        expect((await repository.findById(item.id, true))?.code).toBe(code('a'));
        expect((await repository.findByCode(code('a'), true))?.id).toBe(item.id);
        expect(await repository.findById(item.id, true, { where: { tenant: 't2' } })).toBeNull();
    });

    it('Update changes a row inside the scope and refuses one outside it', async () => {
        const item = await seed('b');

        const outside = await repository.update(item.id, { name: 'hacked' }, false, { where: { user_id: 'bob' } });
        expect(outside).toBeNull();
        expect((await repository.findById(item.id, false))?.name).toBe('item b');

        const inside = await repository.update(item.id, { name: 'renamed', id: 999999 }, false, { where: { user_id: 'alice' }, skip: 5, take: 1 });
        expect(inside?.name).toBe('renamed');
        expect(inside?.id).toBe(item.id); // the primary key never changes through the body
    });

    it('Update refuses a row that does not exist or is logically deleted', async () => {
        expect(await repository.update(987654321, { name: 'x' }, false)).toBeNull();
        const item = await seed('c', { is_deleted: true });
        expect(await repository.update(item.id, { name: 'x' }, true)).toBeNull();
        expect(await repository.update(item.id, { name: 'x' }, false)).not.toBeNull();
    });

    it('An array where (OR) keeps the id in every branch', async () => {
        const item = await seed('d', { tenant: 't3' });
        const other = await seed('e', { tenant: 't3' });
        const updated = await repository.update(item.id, { name: 'or' }, false, { where: [{ tenant: 't3' }, { tenant: 't9' }] });
        expect(updated?.name).toBe('or');
        expect((await repository.findById(other.id, false))?.name).toBe('item e');
    });

    it('A1 remove() fix: nothing is deleted when the row is outside the scope', async () => {
        const item = await seed('f');
        expect(await repository.remove(item.id, { where: { tenant: 'other' } })).toBeNull();
        expect(await repository.findById(item.id, false)).not.toBeNull();

        const removed = await repository.remove(item.id, { where: { tenant: 't1' } });
        expect(removed?.id).toBe(item.id);
        expect(await repository.findById(item.id, false)).toBeNull();
        expect(await repository.remove(item.id)).toBeNull();
    });

    it('LogicalRemove inside the scope, once', async () => {
        const item = await seed('g');
        expect(await repository.logicalRemove(item.id, { where: { user_id: 'bob' } })).toBeNull();
        const removed = await repository.logicalRemove(item.id, { where: { user_id: 'alice' } });
        expect(removed?.is_deleted).toBe(true);
        expect(await repository.findById(item.id, true)).toBeNull();
        expect(await repository.logicalRemove(item.id)).toBeNull();
    });

    it('logicalRemove refuses entities without is_deleted', async () => {
        const row = await plain.add({ code: code('plain') });
        await expect(plain.logicalRemove(row.id)).rejects.toThrow(/is_deleted/);
    });

    it('removeByOptions refuses to delete without conditions', async () => {
        await expect(repository.removeByOptions({ where: {} })).rejects.toThrow(/where/);
        await expect(repository.removeByOptions(null)).rejects.toThrow(/where/);
        await seed('h', { tenant: 'to-remove' });
        const result = await repository.removeByOptions({ where: { code: code('h') } });
        expect(result.affected).toBe(1);
    });

    it('pages, counts and finds by options', async () => {
        for (const suffix of ['p1', 'p2', 'p3']) await seed(suffix, { tenant: 'paging' });
        const options = { where: { tenant: 'paging' }, order: { id: 'ASC' as const } };
        const page1 = await repository.findAll(true, options, 1, 2);
        const page2 = await repository.findAll(true, options, 2, 2);
        expect(page1!.map(i => i.code)).toEqual([code('p1'), code('p2')]);
        expect(page2!.map(i => i.code)).toEqual([code('p3')]);
        expect(await repository.count(true, options, 1, 2)).toEqual({ total: 3, page: 1, size: 2, total_pages: 2 });
        expect((await repository.findByOptions(true, true, options)).length).toBe(3);
        expect((await repository.findByOptions(true, false, options))?.code).toBe(code('p1'));
        // Invalid page values fall back to the first page
        expect((await repository.findAll(true, options, -3, 2))!.length).toBe(2);
    });

    it('the connection is a singleton, also for concurrent callers', async () => {
        const [a, b] = await Promise.all([Database.getInstance(), Database.getInstance()]);
        expect(a).toBe(b);
        expect(a.isInitialized).toBe(true);
        expect(ConfigManager.getInstance().getConfig().DB.NAME).toBe(a.options.database);
    });
});

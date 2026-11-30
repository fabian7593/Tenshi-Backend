import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction, isInTransaction } from '@TenshiJS/persistance/Transaction';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import GenericService from '@TenshiJS/generics/Services/GenericService';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { TestItem, TestPlainItem } from '../support/entities/TestItem';
import { TestEmbedding } from '../support/entities/TestEmbedding';
import { describeWithDb, newRunId } from '../support/testEnv';

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();

describeWithDb('withTransaction: several writes commit together or roll back together', () => {
    let items: GenericRepository;

    beforeAll(async () => {
        await Database.getInstance([...applicationEntities(config), TestItem, TestPlainItem, TestEmbedding]);
        items = new GenericRepository(TestItem);
        await items.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(TestItem).delete({ code: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    const codes = async () => (await (await Database.getInstance()).getRepository(TestItem)
        .find({ where: { code: Like(`${run}-%`) } })).map(item => item.code).sort();

    it('commits every write when the function ends', async () => {
        const result = await withTransaction(async (manager) => {
            expect(isInTransaction(manager)).toBe(true);
            await items.withManager(manager).add({ code: `${run}-a1`, name: 'one' });
            await items.withManager(manager).add({ code: `${run}-a2`, name: 'two' });
            return 'done';
        });
        expect(result).toBe('done');
        expect(await codes()).toEqual([`${run}-a1`, `${run}-a2`]);
    });

    it('if the SECOND write fails, the FIRST one is rolled back too, and the error reaches the caller', async () => {
        const failure = await withTransaction(async (manager) => {
            await items.withManager(manager).add({ code: `${run}-b1`, name: 'first write' });
            // The same unique code again: the database refuses it
            await items.withManager(manager).add({ code: `${run}-b1`, name: 'second write' });
        }).catch(error => error);

        expect(failure?.code).toBe('ER_DUP_ENTRY');
        expect(await codes()).not.toContain(`${run}-b1`);
    });

    it('an error thrown by the code (not the database) rolls back as well; updates and deletes too', async () => {
        const existing = await items.add({ code: `${run}-c1`, name: 'before' });
        await expect(withTransaction(async (manager) => {
            const bound = items.withManager(manager);
            await bound.update(existing.id, { name: 'changed' }, false);
            await bound.add({ code: `${run}-c2`, name: 'new' });
            await bound.remove((await bound.findByCode(`${run}-a1`, false)).id);
            throw new Error('the business rule failed');
        })).rejects.toThrow('the business rule failed');

        expect((await items.findById(existing.id, false)).name).toBe('before');
        expect(await codes()).toEqual([`${run}-a1`, `${run}-a2`, `${run}-c1`]);
    });

    it('a nested call with the outer manager joins the same transaction (one rollback for both)', async () => {
        await expect(withTransaction(async (outer) => {
            await items.withManager(outer).add({ code: `${run}-d1`, name: 'outer' });
            await withTransaction(async (inner) => {
                expect(inner).toBe(outer);
                await items.withManager(inner).add({ code: `${run}-d2`, name: 'inner' });
            }, { manager: outer });
            throw new Error('rollback both');
        })).rejects.toThrow('rollback both');
        expect(await codes()).not.toEqual(expect.arrayContaining([`${run}-d1`]));
        expect(await codes()).not.toEqual(expect.arrayContaining([`${run}-d2`]));
    });

    it('the copy of withManager keeps the class and leaves the original repository outside the transaction', async () => {
        class ItemRepository extends GenericRepository {
            constructor() { super(TestItem); }
            async countMine(): Promise<number> { return this.getRepository().count({ where: { code: Like(`${run}-%`) } }); }
        }
        const repository = new ItemRepository();
        await repository.ready();
        await withTransaction(async (manager) => {
            const bound = repository.withManager(manager);
            expect(bound).toBeInstanceOf(ItemRepository);
            await bound.add({ code: `${run}-e1`, name: 'inside' });
            // Inside the transaction the new row is visible...
            expect(await bound.countMine()).toBe(4);
            expect(await bound.getEntityManager()).toBe(manager);
        });
        expect(await repository.countMine()).toBe(4);
        expect(() => repository.withManager(null as any)).toThrow(/needs the EntityManager/);
        await expect(withTransaction('not a function' as any)).rejects.toThrow(/needs a function/);
    });

    it('GenericService.transaction gives the manager and its repository bound to it', async () => {
        const service = new GenericService();
        service.setRepositoryServiceValidation(items);
        await expect(service.transaction(async (manager, repository) => {
            await repository.add({ code: `${run}-f1`, name: 'service' });
            await new GenericRepository(TestItem).withManager(manager).add({ code: `${run}-f1`, name: 'duplicate' });
        })).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
        expect(await codes()).not.toContain(`${run}-f1`);

        await service.transaction(async (_manager, repository) => repository.add({ code: `${run}-f2`, name: 'kept' }));
        expect(await codes()).toContain(`${run}-f2`);
    });

    it('updateWithChanges answers the row before and after the change (the audit of what changed)', async () => {
        const item = await items.findByCode(`${run}-f2`, false);
        const changed = await items.updateWithChanges(item.id, { name: 'renamed' }, false);
        expect(changed?.before.name).toBe('kept');
        expect(changed?.after.name).toBe('renamed');
        expect(await items.updateWithChanges(999999999, { name: 'x' }, false)).toBeNull();
    });
});

import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import GenericService from '@TenshiJS/generics/Services/GenericService';
import { eventBus } from '@TenshiJS/events/EventBus';
import { systemContext } from '@TenshiJS/events/EventContext';
import { insertLogBackend } from '@TenshiJS/utils/logsUtils';
import { Log } from '@TenshiJS/entity/Log';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { TestItem, TestPlainItem } from '../support/entities/TestItem';
import { TestEmbedding } from '../support/entities/TestEmbedding';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    of the transactions against MariaDB: the transaction in course (any GenericRepository
    joins it), savepoints for nested calls, events after the commit, and the retries after a
    deadlock or a lock wait timeout (simulated and real ones).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();

describeWithDb('The transaction in course, savepoints, events after the commit and retries on lock conflicts', () => {
    let items: GenericRepository;

    beforeAll(async () => {
        await Database.getInstance([...applicationEntities(config), TestItem, TestPlainItem, TestEmbedding]);
        items = new GenericRepository(TestItem);
        await items.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(TestItem).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(Log).delete({ method: `tx-${run}` });
        await Database.closeConnection();
    });

    const codes = async () => (await (await Database.getInstance()).getRepository(TestItem)
        .find({ where: { code: Like(`${run}-%`) } })).map(item => item.code).sort();

    it('a repository used without the manager joins the transaction in course (and rolls back with it); the logs stay', async () => {
        const previous = config.LOG.LOG_DATABASE;
        config.LOG.LOG_DATABASE = true;
        config.LOG.LOG_SERVER = true;
        try {
            await expect(withTransaction(async () => {
                await items.add({ code: `${run}-a1`, name: 'joined' });
                await new GenericRepository(TestItem).add({ code: `${run}-a2`, name: 'a new repository joins too' });
                expect(await new GenericRepository(TestItem).findByCode(`${run}-a2`, false)).not.toBeNull();
                // The log of an error is written outside the transaction: it is kept after the rollback
                await insertLogBackend(`tx-${run}`, 'TransactionScope', 'kept after the rollback', 500, 'ERROR', null, null);
                throw new Error('roll back');
            })).rejects.toThrow('roll back');
        } finally {
            config.LOG.LOG_DATABASE = previous;
        }
        expect(await codes()).toEqual([]);
        expect(await (await Database.getInstance()).getRepository(Log).count({ where: { method: `tx-${run}` } })).toBe(1);
        await withTransaction(async () => {
            await items.add({ code: `${run}-a3`, name: 'committed' });
        });
        expect(await codes()).toEqual([`${run}-a3`]);
    });

    it('a nested withTransaction is a savepoint: only its writes are undone and the outer work goes on', async () => {
        await withTransaction(async () => {
            await items.add({ code: `${run}-b1`, name: 'outer before' });
            const inner = await withTransaction(async () => {
                await items.add({ code: `${run}-b2`, name: 'inner' });
                throw new Error('inner failed');
            }).catch(error => error.message);
            expect(inner).toBe('inner failed');
            await withTransaction(async () => { await items.add({ code: `${run}-b3`, name: 'inner kept' }); });
            await items.add({ code: `${run}-b4`, name: 'outer after' });
        });
        expect(await codes()).toEqual([`${run}-a3`, `${run}-b1`, `${run}-b3`, `${run}-b4`]);
    });

    it('the events published inside wait for the commit; on a rollback (also of a savepoint) they are dropped', async () => {
        const heard: string[] = [];
        const off = eventBus.on('entity.created', (event: any) => { if (String(event.entity).startsWith(run)) heard.push(event.entity); }, { name: `test:${run}` });
        try {
            const publish = (name: string) => eventBus.publish('entity.created', { entity: `${run}-${name}`, id: null, changes: {}, context: systemContext() } as any);
            await withTransaction(async () => {
                await publish('committed');
                expect(heard).toEqual([]);
                await withTransaction(async () => { await publish('savepoint-undone'); throw new Error('x'); }).catch(() => undefined);
                await withTransaction(async () => { await publish('savepoint-kept'); });
            });
            expect(heard).toEqual([`${run}-committed`, `${run}-savepoint-kept`]);
            await withTransaction(async () => { await publish('rolled-back'); throw new Error('no'); }).catch(() => undefined);
            expect(heard).toEqual([`${run}-committed`, `${run}-savepoint-kept`]);
        } finally {
            off();
        }
    });

    it('a deadlock tries the whole transaction again (DB.TRANSACTION_RETRIES), and gives up after the last try', async () => {
        let attempts = 0;
        const result = await withTransaction(async () => {
            attempts++;
            await items.add({ code: `${run}-c${attempts}`, name: 'try' });
            if (attempts === 1) throw Object.assign(new Error('Deadlock found'), { code: 'ER_LOCK_DEADLOCK', errno: 1213 });
            return 'second try';
        });
        expect(result).toBe('second try');
        // The first try was rolled back: only the row of the second one is there
        expect((await codes()).filter(code => code.includes('-c'))).toEqual([`${run}-c2`]);

        let tries = 0;
        const failure = await withTransaction(async () => {
            tries++;
            throw Object.assign(new Error('Lock wait timeout exceeded'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 });
        }, { retries: 1 }).catch(error => error);
        expect(tries).toBe(2);
        expect(failure.code).toBe('ER_LOCK_WAIT_TIMEOUT');

        tries = 0;
        await expect(withTransaction(async () => { tries++; throw new Error('not a lock'); })).rejects.toThrow('not a lock');
        expect(tries).toBe(1);
    });

    it('two transactions that lock two rows in opposite order (a real deadlock): one is tried again and both finish', async () => {
        const a = await items.add({ code: `${run}-d1`, name: '0' });
        const b = await items.add({ code: `${run}-d2`, name: '0' });
        let locked = 0;
        let release: () => void = () => undefined;
        const bothLocked = new Promise<void>(resolve => { release = resolve; });
        let attempts = 0;
        const move = (first: number, second: number) => withTransaction(async (manager) => {
            attempts++;
            await manager.query('SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [first]);
            if (locked < 2) {
                // The first try of each one: wait until both hold their first row
                locked++;
                if (locked === 2) release();
                await bothLocked;
            }
            await manager.query('SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [second]);
            await manager.query('UPDATE tenshi_test_items SET name = CAST(name AS UNSIGNED) + 1 WHERE id IN (?, ?)', [first, second]);
        }, { retries: 3 });
        await Promise.all([move(a.id, b.id), move(b.id, a.id)]);
        expect(attempts).toBeGreaterThanOrEqual(3);
        const rows = await (await Database.getInstance()).getRepository(TestItem).find({ where: { code: Like(`${run}-d%`) } });
        expect(rows.map(row => row.name)).toEqual(['2', '2']);
    });

    it('a lock wait timeout caught by the work still tries the transaction again (its writes cannot be trusted)', async () => {
        const row = await items.add({ code: `${run}-e1`, name: 'locked' });
        const ds = await Database.getInstance();
        const holder = ds.createQueryRunner();
        await holder.connect();
        await holder.startTransaction();
        await holder.query('SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [row.id]);
        let attempts = 0;
        let caught = 0;
        try {
            const result = await withTransaction(async (manager) => {
                attempts++;
                if (attempts === 1) {
                    // The other connection holds the row: this waits 1 s and fails; the work goes on
                    // (SET STATEMENT: the wait of this query only, the session keeps its own)
                    await manager.query('SET STATEMENT innodb_lock_wait_timeout = 1 FOR SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [row.id])
                        .catch(() => { caught++; });
                    // After the conflict nothing else runs in this transaction
                    await expect(manager.query('SELECT 1')).rejects.toThrow(/deadlock or a lock wait timeout/);
                    await holder.rollbackTransaction();
                    return 'first';
                }
                await manager.query('SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [row.id]);
                return 'second';
            }, { retries: 2 });
            expect(caught).toBe(1);
            expect(result).toBe('second');
            expect(attempts).toBe(2);
        } finally {
            if (holder.isTransactionActive) await holder.rollbackTransaction();
            await holder.release();
        }
    });

    it('GenericService.transaction inside a transaction is a savepoint of it', async () => {
        const service = new GenericService();
        service.setRepositoryServiceValidation(items);
        await withTransaction(async (outer) => {
            await service.transaction(async (manager, repository) => {
                expect(manager).toBe(outer);
                await repository.add({ code: `${run}-f1`, name: 'service' });
            });
            await expect(service.transaction(async (_manager, repository) => {
                await repository.add({ code: `${run}-f2`, name: 'undone' });
                throw new Error('inner');
            })).rejects.toThrow('inner');
        });
        expect(await codes()).toContain(`${run}-f1`);
        expect(await codes()).not.toContain(`${run}-f2`);
    });
});

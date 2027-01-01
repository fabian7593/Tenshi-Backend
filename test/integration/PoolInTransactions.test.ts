import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { PermissionService } from '@TenshiJS/rbac/PermissionService';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { bumpStamp, refreshStamps, stampOf } from '@TenshiJS/cache/VersionStamps';
import { Log } from '@TenshiJS/entity/Log';
import { insertLogBackend } from '@TenshiJS/utils/logsUtils';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    More transactions at the same time than connections in the pool. Each one holds a connection: if the code inside asks for another
    one, all of them wait for a connection that nobody gives back, and the process stops for good. The plans and the permissions are
    read inside many transactions, and now and then they have to look at the database: with the check at every read and nothing in
    memory, that is every time.
*/

const config = ConfigManager.getInstance().getConfig();
const AT_ONCE = 8;

describeWithDb('transactions that read the plans and the permissions, or write a log, with every connection in use', () => {
    const saved = { limit: config.DB.CONNECTION_LIMIT, plans: config.PLANS.CACHE_CHECK_SECONDS, roles: config.ROLES.CACHE_CHECK_SECONDS };

    beforeAll(async () => {
        // The start itself needs two: its lock and the rows it writes
        config.DB.CONNECTION_LIMIT = 2;
        await Database.getInstance(applicationEntities(config));
        config.PLANS.CACHE_CHECK_SECONDS = 0;
        config.ROLES.CACHE_CHECK_SECONDS = 0;
    });

    afterAll(async () => {
        config.DB.CONNECTION_LIMIT = saved.limit;
        config.PLANS.CACHE_CHECK_SECONDS = saved.plans;
        config.ROLES.CACHE_CHECK_SECONDS = saved.roles;
        await (await Database.getInstance()).query("DELETE FROM `tenshi_cache_versions` WHERE `name` = 'cache:pool-test'");
        await Database.closeConnection();
    });

    /** [AT_ONCE] transactions that hold their connection before they run [read]. */
    const together = (read: () => Promise<unknown>) => Promise.all(Array.from({ length: AT_ONCE }, () => withTransaction(async manager => {
        await manager.query('SELECT 1');
        return read();
    })));

    it('the plans: all of them end, with the same plans', async () => {
        await getPlanCatalog().invalidate();
        const outside = (await getPlanCatalog().snapshot()).plans.length;
        await getPlanCatalog().invalidate();
        const answers = await together(async () => (await getPlanCatalog().snapshot()).plans.length);
        expect(answers).toEqual(Array(AT_ONCE).fill(outside));
    }, 20_000);

    it('the permissions: all of them end', async () => {
        const permissions = new PermissionService();
        const answers = await together(() => permissions.roleOf(config.ROLES.ADMIN_ROLE));
        expect(answers.every(role => role !== null && role !== undefined)).toBe(true);
    }, 20_000);

    it('the logs: all of them end, and every line is there, also the ones of the undone', async () => {
        const method = `pool-${newRunId()}`;
        const logs = (await Database.getInstance()).getRepository(Log);
        const before = { ...config.LOG };
        Object.assign(config.LOG, { LOG_DATABASE: true, LOG_SERVER: true });
        try {
            let turn = 0;
            const answers = await Promise.allSettled(Array.from({ length: AT_ONCE }, () => withTransaction(async manager => {
                await manager.query('SELECT 1');
                await insertLogBackend(method, 'PoolInTransactions', 'a line', 500, 'ERROR', null, null);
                if (turn++ % 2 === 0) throw new Error('undone');
            })));
            expect(answers.filter(answer => answer.status === 'rejected')).toHaveLength(AT_ONCE / 2);
            expect(await logs.count({ where: { method } })).toBe(AT_ONCE);
        } finally {
            Object.assign(config.LOG, before);
            await logs.delete({ method });
        }
    }, 20_000);

    it('a change told to the other processes: all of them end, and it is told when the transaction ended', async () => {
        await refreshStamps();
        const before = stampOf('cache:pool-test');
        await together(async () => {
            await bumpStamp('cache:pool-test');
            await refreshStamps();
        });
        await refreshStamps();
        expect(stampOf('cache:pool-test')).toBe(before + AT_ONCE);
        await withTransaction(async manager => {
            await bumpStamp('cache:pool-test');
            const [row] = await manager.query("SELECT `version` FROM `tenshi_cache_versions` WHERE `name` = 'cache:pool-test'");
            expect(Number(row.version)).toBe(before + AT_ONCE);
        });
        await refreshStamps();
        expect(stampOf('cache:pool-test')).toBe(before + AT_ONCE + 1);
    }, 20_000);

    it('a request that loads the plans while the transactions wait for them does not stop them', async () => {
        await getPlanCatalog().invalidate();
        const [inside, outside] = await Promise.all([together(() => getPlanCatalog().snapshot()), ...[getPlanCatalog().snapshot()]]);
        expect(inside).toHaveLength(AT_ONCE);
        expect(outside.plans).toBeDefined();
    }, 20_000);
});

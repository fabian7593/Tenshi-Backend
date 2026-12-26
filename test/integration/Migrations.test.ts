import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { MigrationRunner, MIGRATIONS_TABLE } from '@TenshiJS/persistance/MigrationRunner';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { DatabaseStartupError } from '@TenshiJS/persistance/DatabaseErrors';
import { DBPersistanceFactory } from '@TenshiJS/persistance/DBPersistanceFactory';
import { executeDatabaseQuery } from '@TenshiJS/persistance/DataBaseHelper/ExecuteQuery';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { TestItem, TestPlainItem } from '../support/entities/TestItem';
import { TestEmbedding } from '../support/entities/TestEmbedding';
import { describeWithDb, onMySql } from '../support/testEnv';

const config = ConfigManager.getInstance().getConfig();
// Every module of the framework except the vectors (this suite builds the whole schema from scratch)
config.MODULES.oauth = true;
// SQL Server has no vectors: the entity with one is not for it
const ENTITIES = [...applicationEntities(config), TestItem, TestPlainItem, ...(config.DB.TYPE === 'mssql' ? [] : [TestEmbedding])];
const PENDING_DIR = path.resolve(__dirname, '../../.tmp-test/migrations-pending');

async function tables(dataSource: DataSource): Promise<string[]> {
    const rows = await dataSource.query('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME');
    // typeorm_metadata is TypeORM's own bookkeeping (the expression of the generated columns), not a table of the schema
    return rows.map((row: any) => row.name).filter((name: string) => name !== 'typeorm_metadata');
}

/** A second DataSource on the same database (another process of a cluster). */
async function otherProcess(): Promise<DataSource> {
    const dataSource = Database.newDataSource(config, ENTITIES);
    await dataSource.initialize();
    return dataSource;
}

describeWithDb('migrations against the database (the schema of the integration and e2e tests comes from them)', () => {
    let dataSource: DataSource;
    let runner: MigrationRunner;

    beforeAll(async () => {
        dataSource = await Database.getInstance(ENTITIES);
        runner = new MigrationRunner(dataSource);
        // Whatever an earlier run left (interrupted in the middle, other modules): fully migrated first
        await runner.runPending();
    });

    afterAll(async () => {
        // The database stays fully migrated for the other suites
        await runner.runPending();
        await Database.closeConnection();
        fs.rmSync(PENDING_DIR, { recursive: true, force: true });
    });

    it('builds every table of the entities from scratch, and the schema matches the entities exactly', async () => {
        const reverted = await runner.revert(Infinity);
        expect(reverted).toEqual(expect.arrayContaining(['CoreSchema1795478400000', 'LogProcedures1795478400100', 'SessionsAndRateLimits1795478400200']));
        expect(await tables(dataSource)).toEqual([MIGRATIONS_TABLE]);

        const executed = await runner.runPending();
        // In the order of their timestamps, whatever folder (core or module) they come from
        expect(executed.slice(0, 6)).toEqual(['CoreSchema1795478400000', 'LogProcedures1795478400100', 'Documents1795478400110',
            'Notifications1795478400120', 'UnitDynamicCentral1795478400130', 'SessionsAndRateLimits1795478400200']);
        expect(await tables(dataSource)).toEqual(expect.arrayContaining([
            'documents', 'logs', 'notifications', 'tenshi_rate_limits', 'tenshi_revoked_tokens', 'tenshi_test_items',
            'units_dynamic_central', 'user_notifications', 'users',
            // Social login, 2FA, audit and consents
            'oauth_identities', 'auth_tickets', 'two_factor_recovery_codes', 'audit_logs', 'consents',
            // Queue, webhooks, preferences, subscriptions, quotas and payments
            'jobs', 'webhook_endpoints', 'webhook_deliveries', 'user_preferences', 'subscriptions', 'usage_counters',
            'payments', 'payment_events', 'refunds', 'payment_proofs',
            // The state of the modules
            'tenshi_modules',
        ]));
        expect(executed).toContain('SecurityAndPrivacy1795478400600');
        expect(executed).toEqual(expect.arrayContaining(['OAuthIdentities1795478400610', 'JobsQueue1795478400700', 'Webhooks1795478400710',
            'UserPreferences1795478400800', 'Subscriptions1795478400810', 'Payments1795478400820', 'TenshiModules1795478401000',
            'PaymentIdempotency1795478401100', 'UdcTypesAndMetadata1795478401200']));

        // What migration:generate would write: nothing (the migrations are the entities)
        expect((await schemaDiff(dataSource)).up).toEqual([]);
        expect((await runner.status()).every(state => state.executed)).toBe(true);
        expect(await runner.pending()).toEqual([]);
        // It drops and builds every table of every module (30+ migrations, more each phase): measured
        // 55 s to revert and 76 s to run them on the test machine, past the 120 s of the other tests.
        // 275 s on a machine busy with other work: its time follows the load of the machine, not the code
    }, 600000);

    it('a database of a 2.0 development build records the new names of the migrations that were split', async () => {
        // As a database that ran SampleSchema (it created the tables of three modules and the procedures)
        const split = ['LogProcedures1795478400100', 'Documents1795478400110', 'Notifications1795478400120', 'UnitDynamicCentral1795478400130'];
        await dataSource.query(`DELETE FROM \`${MIGRATIONS_TABLE}\` WHERE name IN (?)`, [split]);
        await dataSource.query(`INSERT INTO \`${MIGRATIONS_TABLE}\` (timestamp, name) VALUES (?, ?)`, [1795478400100, 'SampleSchema1795478400100']);
        expect(await runner.adoptRenamedMigrations()).toEqual(split);
        const names = (await dataSource.query(`SELECT name FROM \`${MIGRATIONS_TABLE}\``)).map((row: any) => row.name);
        expect(names).toEqual(expect.arrayContaining(split));
        expect(names).not.toContain('SampleSchema1795478400100');
        // Nothing runs (the tables are there) and the second time there is nothing to adopt
        expect(await runner.pending()).toEqual([]);
        expect(await runner.adoptRenamedMigrations()).toEqual([]);
        expect((await schemaDiff(dataSource)).up).toEqual([]);
    });

    // PostgreSQL and SQL Server read the same rows with a query (LogRepository): they have no stored procedures of Tenshi
    (onMySql() ? it : it.skip)('creates the stored procedures, callable through the shared pool', async () => {
        const adapter = DBPersistanceFactory.createDBAdapterPersistance(config.DB.TYPE);
        const result: any = await executeDatabaseQuery(adapter, (conn) => adapter.executeQuery(conn, 'CALL GetLogsWithFilters(?, ?, ?, ?, ?)', [null, null, null, 5, 1]));
        expect(Array.isArray(result)).toBe(true);
        const notifications: any = await executeDatabaseQuery(adapter, (conn) => adapter.executeQuery(conn, 'CALL GetUserNotifications(?, ?, ?, ?)', [null, null, 5, 1]));
        expect(Array.isArray(notifications)).toBe(true);
    });

    it('reverts the last migration and runs it again', async () => {
        // The last one executed (TypeORM reverts in the order they ran, not by their timestamps)
        const [{ name: last }] = await dataSource.query(`SELECT name FROM \`${MIGRATIONS_TABLE}\` ORDER BY id DESC LIMIT 1`);
        expect(await runner.revertLast()).toBe(last);
        expect(await runner.pending()).toEqual([last]);
        expect(await runner.runPending()).toEqual([last]);
    });

    it('keeps a 1.x database: the tables are kept and only the new columns are added', async () => {
        // A 1.x database had the tables (synchronize) but no migrations and no 2.0 columns
        await dataSource.query('ALTER TABLE `users` DROP COLUMN IF EXISTS `locked_until`, DROP COLUMN IF EXISTS `sessions_valid_after`, ' +
            'DROP COLUMN IF EXISTS `two_factor_last_step`, DROP COLUMN IF EXISTS `has_password`');
        await dataSource.query('DROP TABLE IF EXISTS `tenshi_revoked_tokens`');
        await dataSource.query('DROP TABLE IF EXISTS `audit_logs`');
        await dataSource.query(`DELETE FROM \`${MIGRATIONS_TABLE}\``);

        const executed = await runner.runPending();
        expect(executed).toEqual(expect.arrayContaining(['CoreSchema1795478400000', 'SessionsAndRateLimits1795478400200', 'SecurityAndPrivacy1795478400600']));
        expect((await schemaDiff(dataSource)).up).toEqual([]);
        expect(await tables(dataSource)).toEqual(expect.arrayContaining(['tenshi_revoked_tokens', 'audit_logs']));
        // The existing accounts keep their password login (has_password defaults to 1)
        const [{ withoutPassword }] = await dataSource.query('SELECT COUNT(*) AS withoutPassword FROM `users` WHERE has_password = 0');
        expect(Number(withoutPassword)).toBe(0);
    });

    it('two processes running the migrations at once execute each one only once (named lock)', async () => {
        await runner.revertLast();
        const other = await otherProcess();
        try {
            const [first, second] = await Promise.all([runner.runPending(), new MigrationRunner(other).runPending()]);
            expect([...first, ...second]).toHaveLength(1);
        } finally {
            await other.destroy();
        }
    });

    it('the app refuses to start with pending migrations when DB.MIGRATIONS_RUN is false, and says what to run', async () => {
        fs.mkdirSync(PENDING_DIR, { recursive: true });
        fs.writeFileSync(path.join(PENDING_DIR, '1795478409999-NotYetRun.ts'),
            'export class NotYetRun1795478409999 { name = "NotYetRun1795478409999"; async up() {} async down() {} }\n');
        await Database.closeConnection();
        Database.addMigrationDirectory(PENDING_DIR);
        config.DB.MIGRATIONS_RUN = false;
        try {
            const failure = await Database.getInstance(ENTITIES).catch(error => error);
            expect(failure).toBeInstanceOf(DatabaseStartupError);
            expect(failure.reason).toBe('pending_migrations');
            expect(failure.message).toContain('NotYetRun1795478409999');
            expect(failure.message).toContain('npm run migration:run');
            expect(Database.isConnected()).toBe(false);
        } finally {
            config.DB.MIGRATIONS_RUN = true;
        }
        // With MIGRATIONS_RUN it runs at the start
        dataSource = await Database.getInstance(ENTITIES);
        runner = new MigrationRunner(dataSource);
        expect(await runner.pending()).toEqual([]);
        await runner.revertLast();
        await Database.closeConnection();
        fs.rmSync(PENDING_DIR, { recursive: true, force: true });
        Database.removeMigrationDirectory(PENDING_DIR);
        dataSource = await Database.getInstance(ENTITIES);
        runner = new MigrationRunner(dataSource);
    });

    it('migration:generate finds what an entity changed', async () => {
        await dataSource.query('ALTER TABLE `logs` DROP COLUMN `platform`');
        try {
            const diff = await schemaDiff(dataSource);
            expect(diff.up.join('\n')).toContain('ADD `platform` varchar(200) NULL');
            expect(diff.down.join('\n')).toContain('DROP COLUMN `platform`');
        } finally {
            await dataSource.query('ALTER TABLE `logs` ADD `platform` varchar(200) NULL');
        }
        expect((await schemaDiff(dataSource)).up).toEqual([]);
    });

    it('explains the connection failures with the next step', async () => {
        await Database.closeConnection();
        const originalPort = config.DB.PORT;
        const originalName = config.DB.NAME;
        try {
            config.DB.PORT = 1;
            const unreachable = await Database.getInstance(ENTITIES).catch(error => error);
            expect(unreachable).toBeInstanceOf(DatabaseStartupError);
            expect(unreachable.reason).toBe('unreachable');

            config.DB.PORT = originalPort;
            config.DB.NAME = `${originalName}_missing_db`;
            const missing = await Database.getInstance(ENTITIES).catch(error => error);
            // "Unknown database" (1049), or "access denied" (1044) when the user cannot see other databases
            expect(['missing_database', 'access_denied']).toContain(missing.reason);
            expect(missing.message).toContain('npm run setup');
            expect(missing.message).toContain(config.DB.NAME);
            expect(missing.message).not.toContain(String(config.DB.PASSWORD || '\u0000no-password'));
        } finally {
            config.DB.PORT = originalPort;
            config.DB.NAME = originalName;
            dataSource = await Database.getInstance(ENTITIES);
            runner = new MigrationRunner(dataSource);
        }
    });
});

import mysql from 'mysql2/promise';
import { prepareTestDatabase } from '../../automation/TestDatabases';
import { ragFulltextHealthWith, rebuildRagFulltextWith } from '../../tenshi/ai/rag/RagFulltextIndex';
import { testDatabaseSettings } from './testEnv';

/*
    Global setup of the integration and e2e levels of jest (once per run, before the suites).

    A database that nobody prepared (npm run test:setup) is prepared here. Otherwise the first suite of the run would do it: it would create
    every table inside the time limit of one test, and the roles with the levels of ITS kind of companies. If that suite is a multi-tenant
    one, the administrator gets the level of a company and not the one of the platform, and other suites fail for a reason nobody sees.

    An abrupt shutdown of the MariaDB of the tests (a reboot, a kill) can leave the FULLTEXT index of rag_chunks empty while the rows are
    there: the suites Rag, Embeddings and Journey then find no new rows. This checks that index in the TEST database of the level and
    rebuilds it only when it is damaged (OPTIMIZE TABLE: no row is deleted or changed).

    It works on the database of the test settings only (TENSHI_ENV_FILE, .env.test, TENSHI_TEST_DB_*), never on another one, and only
    on MySQL / MariaDB. It never fails the run: when the database is not there the suites say so themselves. It prints a line only
    when it repaired something, and never a value of the settings.
*/
type Level = 'integration' | 'e2e';
type Run = (sql: string, params?: unknown[]) => Promise<any>;

/** ROLE_LEVELS.ADMIN (TestConfiguration.test.ts compares them). Jest does not resolve the aliases of that file here. */
const ADMIN_LEVEL = 80;

/** Runs [work] on the test database of the level. Without that database, or when something fails, gives [otherwise]. */
async function onTestDatabase<T>(level: Level, otherwise: T, work: (run: Run) => Promise<T>): Promise<T> {
    const settings = testDatabaseSettings(level);
    if (settings === null || (settings.type !== 'mariadb' && settings.type !== 'mysql')) return otherwise;
    let connection: mysql.Connection | null = null;
    try {
        connection = await mysql.createConnection({
            host: settings.host, port: Number(settings.port), user: settings.user, password: settings.password, database: settings.name,
            connectTimeout: 5000,
        });
        const open = connection;
        return await work(async (sql, params) => (await open.query(sql, params))[0]);
    } catch {
        return otherwise;
    } finally {
        await connection?.end().catch(() => undefined);
    }
}

/**
 * "empty": without its tables or its roles. "multi": its roles were made by a multi-tenant suite (the sample configuration is
 * single-tenant, where the administrator is the one of the platform).
 */
export async function testDatabaseState(run: Run): Promise<'ready' | 'empty' | 'multi'> {
    const tables = await run("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'roles'");
    if (Number(tables[0].n) === 0) return 'empty';
    const admin = await run("SELECT level FROM roles WHERE system_key = 'admin' AND organization_id IS NULL");
    if (admin.length === 0) return 'empty';
    return Number(admin[0].level) === ADMIN_LEVEL ? 'ready' : 'multi';
}

export async function repairTestRagIndex(level: Level): Promise<boolean> {
    return onTestDatabase(level, false, async run => {
        const { status } = await ragFulltextHealthWith(run);
        // The suites remove their rows, so the table is usually empty here and its index cannot prove anything: it is built again too
        if (status !== 'damaged' && status !== 'no-data') return false;
        await rebuildRagFulltextWith(run);
        return status === 'damaged';
    });
}

export default async function globalSetup(_globalConfig: unknown, projectConfig: { displayName?: { name?: string } | string }): Promise<void> {
    const name = typeof projectConfig?.displayName === 'string' ? projectConfig.displayName : projectConfig?.displayName?.name;
    if (name !== 'integration' && name !== 'e2e') return;
    const settings = testDatabaseSettings(name);
    const state = await onTestDatabase(name, 'ready', testDatabaseState);
    if (state === 'empty' && settings !== null) {
        console.log(`\n[test setup] the ${name} test database is empty: preparing it (npm run test:setup). It takes some minutes, only this time.`);
        if (prepareTestDatabase(settings) !== 0) console.warn(`[test setup] the ${name} test database could not be prepared: run npm run test:setup.`);
    }
    if (state === 'multi') {
        console.warn(`\n[test setup] the administrator role of the ${name} test database does not have the level ${ADMIN_LEVEL}: a multi-tenant ` +
            'suite made its roles, and some suites will fail. Write a new name for that database in the test settings and run npm run test:setup.');
    }
    if (await repairTestRagIndex(name)) {
        console.log(`[test setup] the FULLTEXT index of rag_chunks of the ${name} test database was damaged: rebuilt (no row was changed).`);
    }
}

import mysql from 'mysql2/promise';
import { ragFulltextHealthWith, rebuildRagFulltextWith } from '../../tenshi/ai/rag/RagFulltextIndex';
import { testDatabaseSettings } from './testEnv';

/*
    Global setup of the integration and e2e levels of jest (once per run, before the suites).

    An abrupt shutdown of the MariaDB of the tests (a reboot, a kill) can leave the FULLTEXT index of rag_chunks empty while the rows are
    there: the suites Rag, Embeddings and Journey then find no new rows. This checks that index in the TEST database of the level and
    rebuilds it only when it is damaged (OPTIMIZE TABLE: no row is deleted or changed).

    It works on the database of the test settings only (TENSHI_ENV_FILE, .env.test, TENSHI_TEST_DB_*), never on another one, and only
    on MySQL / MariaDB. It never fails the run: when the database is not there the suites say so themselves. It prints a line only
    when it repaired something, and never a value of the settings.
*/
type Level = 'integration' | 'e2e';

export async function repairTestRagIndex(level: Level): Promise<boolean> {
    const settings = testDatabaseSettings(level);
    if (settings === null || (settings.type !== 'mariadb' && settings.type !== 'mysql')) return false;
    let connection: mysql.Connection | null = null;
    try {
        connection = await mysql.createConnection({
            host: settings.host, port: Number(settings.port), user: settings.user, password: settings.password, database: settings.name,
            connectTimeout: 5000,
        });
        const open = connection;
        const run = async (sql: string, params?: unknown[]) => (await open.query(sql, params))[0];
        const { status } = await ragFulltextHealthWith(run);
        // The suites remove their rows, so the table is usually empty here and its index cannot prove anything: it is built again too
        if (status !== 'damaged' && status !== 'no-data') return false;
        await rebuildRagFulltextWith(run);
        return status === 'damaged';
    } catch {
        return false;
    } finally {
        await connection?.end().catch(() => undefined);
    }
}

export default async function globalSetup(_globalConfig: unknown, projectConfig: { displayName?: { name?: string } | string }): Promise<void> {
    const name = typeof projectConfig?.displayName === 'string' ? projectConfig.displayName : projectConfig?.displayName?.name;
    if (name !== 'integration' && name !== 'e2e') return;
    if (await repairTestRagIndex(name)) {
        console.log(`[test setup] the FULLTEXT index of rag_chunks of the ${name} test database was damaged: rebuilt (no row was changed).`);
    }
}

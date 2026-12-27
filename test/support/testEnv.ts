import fs from 'fs';
import path from 'path';
import { useSampleConfig } from './testConfig';

/**
 * Database settings for the integration and e2e tests, never written in the repository.
 *
 * Sources, in order:
 *  1. the file in TENSHI_ENV_FILE (KEY=VALUE lines: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD,
 *     DB_NAME, DB_NAME_E2E);
 *  2. a .env.test file in the project folder (ignored by git), same keys;
 *  3. TENSHI_TEST_DB_HOST, TENSHI_TEST_DB_PORT, TENSHI_TEST_DB_USER, TENSHI_TEST_DB_PASSWORD,
 *     TENSHI_TEST_DB_NAME, TENSHI_TEST_DB_NAME_E2E environment variables (CI).
 *
 * The values are copied to the TENSHI_DB_* overrides of ConfigManager; they are never printed.
 */

export type TestLevel = 'unit' | 'integration' | 'e2e';

const PROJECT_ROOT = path.resolve(__dirname, '../..');

/** Minimal KEY=VALUE parser (comments with #, optional quotes). */
export function parseEnvFile(text: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === '' || line.startsWith('#')) continue;
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!match) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        values[match[1]] = value;
    }
    return values;
}

function readEnvFile(): Record<string, string> {
    const candidates = [process.env.TENSHI_ENV_FILE, path.join(PROJECT_ROOT, '.env.test')]
        .filter((p): p is string => typeof p === 'string' && p.trim() !== '');
    for (const file of candidates) {
        if (fs.existsSync(file)) {
            return parseEnvFile(fs.readFileSync(file, 'utf8'));
        }
    }
    return {};
}

/** Settings shared by every level: quiet, no log files, no network for emails. */
function applyCommonOverrides(): void {
    process.env.NODE_ENV = 'test';
    process.env.TENSHI__SERVER__IS_DEBUGGING = 'false';
    process.env.TENSHI__LOG__LOG_FILE = 'false';
    process.env.TENSHI__LOG__LOG_MIDDLEWARE = 'false';
    process.env.TENSHI_EMAIL_AUTH_USER = '';
    process.env.TENSHI_EMAIL_AUTH_PASSWORD = '';
    // Nothing is ever sent from the tests
    process.env.TENSHI__EMAIL__PROVIDER = 'log';
    // Scheduled jobs only where a test starts them
    process.env.TENSHI__JOBS__ENABLED = 'false';
    useFakeAI();
}

/**
 * AI in the tests: the deterministic fake provider for every profile (no network, no keys, no
 * cost). The profiles of the configuration are removed (a missing profile is the default one) and
 * any real provider setting of the developer's environment is ignored.
 */
function useFakeAI(): void {
    process.env.TENSHI__AI__PROVIDER = 'fake';
    process.env.TENSHI__AI__MODEL = 'fake-chat';
    process.env.TENSHI__AI__EMBEDDING_MODEL = 'fake-hashing-embeddings';
    process.env.TENSHI__AI__PROFILES = '{}';
    // 3.1.4: without profiles the levels are the default ones (standard: the default profile; no advanced)
    process.env.TENSHI__AI__TIERS = '{}';
    process.env.TENSHI__AI__FALLBACK_PROFILE = '';
    // 3.1.25: only the work of the company asks one more call before each question; the suites of the rules turn it on
    process.env.TENSHI__AI__RULES__DEFAULTS__ONLY_WORK = 'false';
    // The deterministic embeddings too (the local model is never loaded by the tests)
    process.env.TENSHI__EMBEDDINGS__PROVIDER = 'fake';
    for (const name of Object.keys(process.env)) {
        if (/^TENSHI_AI_[A-Z0-9_]+_(API_KEY|BASE_URL)$/.test(name)) {
            delete process.env[name];
        }
    }
}

/** The migrations of the test entities (test/support/migrations), added to the framework ones. */
export const TEST_MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Database suites build their schema like a deployment: with the migrations (never synchronize).
 * They run when a suite connects (one process at a time, with the lock of MigrationRunner).
 * TENSHI_MIGRATIONS_DIRS adds the folder of the test tables (see Database.migrationDirectories).
 */
function useMigrations(): void {
    process.env.TENSHI__DB__SYNCHRONIZE = 'false';
    process.env.TENSHI__DB__MIGRATIONS_RUN = 'true';
    process.env.TENSHI_MIGRATIONS_DIRS = TEST_MIGRATIONS_DIR;
}

/** The test database of a level (never printed, never written to the environment here). */
export interface TestDatabaseSettings {
    type: string;
    host: string;
    port: string;
    user: string;
    password: string;
    name: string;
}

/**
 * The settings of the test database of the integration or the e2e level, from the file in TENSHI_ENV_FILE, .env.test or the
 * TENSHI_TEST_DB_* variables; null when none is configured. It changes nothing (the global setup of jest uses it).
 */
export function testDatabaseSettings(level: 'integration' | 'e2e'): TestDatabaseSettings | null {
    const file = readEnvFile();
    const pick = (key: string): string | undefined => file[key] ?? process.env[`TENSHI_TEST_${key}`];
    const host = pick('DB_HOST');
    const name = level === 'e2e' ? (pick('DB_NAME_E2E') ?? undefined) : pick('DB_NAME');
    if (!host || !name) return null;
    return {
        type: pick('DB_TYPE') ?? 'mariadb', host, port: pick('DB_PORT') ?? '3306',
        user: pick('DB_USER') ?? 'root', password: pick('DB_PASSWORD') ?? '', name,
    };
}

/**
 * Prepares the environment of a test level, on the configuration of the tests (test/support/testConfig.ts). For integration and e2e it returns whether a
 * database is configured; the database suites are skipped when it is not (and fail when
 * TENSHI_REQUIRE_DB_TESTS=1, as in CI).
 */
export function prepareTestEnv(level: TestLevel, { sandbox = false } = {}): boolean {
    // Before anything else: from here on, only the sample configuration and what the setup and the tests set
    useSampleConfig(sandbox);
    applyCommonOverrides();

    if (level === 'unit') {
        // Unit tests never reach a database: an unreachable port fails at once
        process.env.TENSHI_DB_HOST = '127.0.0.1';
        process.env.TENSHI_DB_PORT = '1';
        process.env.TENSHI__LOG__LOG_DATABASE = 'false';
        // Logout and closed sessions in memory (no database in the unit tests)
        process.env.TENSHI__JWT__REVOCATION_STORE = 'memory';
        return false;
    }

    const settings = testDatabaseSettings(level);
    if (settings === null) {
        if (process.env.TENSHI_REQUIRE_DB_TESTS === '1') {
            throw new Error(`No test database configured for the ${level} tests (set TENSHI_ENV_FILE or TENSHI_TEST_DB_*)`);
        }
        return false;
    }

    process.env.TENSHI_DB_TYPE = settings.type;
    process.env.TENSHI_DB_HOST = settings.host;
    process.env.TENSHI_DB_PORT = settings.port;
    process.env.TENSHI_DB_USER = settings.user;
    process.env.TENSHI_DB_PASSWORD = settings.password;
    process.env.TENSHI_DB_NAME = settings.name;
    process.env.TENSHI_TEST_DB_AVAILABLE = '1';
    useMigrations();
    return true;
}

/** Whether the database suites of this level can run (set by the setup file). */
export function isTestDbAvailable(): boolean {
    return process.env.TENSHI_TEST_DB_AVAILABLE === '1';
}

/** Whether the test database is MariaDB or MySQL: what only they have (stored procedures, SHOW CREATE TABLE) is tested there. */
export const onMySql = (): boolean => !/^(postgres|mssql)$/.test(process.env.TENSHI_DB_TYPE ?? '');

/** describe() when the test database is configured, describe.skip() otherwise. */
export const describeWithDb: jest.Describe = ((...args: Parameters<jest.Describe>) =>
    (isTestDbAvailable() ? describe : describe.skip)(...args)) as jest.Describe;

/** A short unique text for the data of one test run (so the cleanup only removes its own rows). */
export function newRunId(): string {
    return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

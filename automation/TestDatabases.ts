import path from 'path';
import { spawnSync } from 'child_process';
import { SAMPLE_CONFIG_FILE } from './SampleConfig';
import { modulesTheProjectNeeds } from '../test/support/testConfig';
import { TestDatabaseSettings, testDatabaseSettings } from '../test/support/testEnv';

/*
    npm run test:setup: prepares the two databases of the tests (integration and e2e): it creates the ones that are missing, runs the
    migrations and creates the first administrator. It is npm run setup, with what the tests use and nothing of the project: the sample
    configuration of Tenshi, the databases of the test settings (docs/en/TESTING.md), and neither its .env nor its TENSHI_* variables.
    Run it once, and again when there are new migrations. It never deletes anything, and never prints a password.
*/

/** Off by default, and the suites call every route. SQL Server has no vectors. */
const MODULES = ['oauth', 'credits', 'mcp'];
const VECTOR_MODULES = ['vector', 'semantic', 'embeddings'];

/** The environment of npm run setup for a database of the tests. */
export function setupEnvironment(settings: TestDatabaseSettings, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(base)) {
        if (!/^TENSHI_/i.test(name)) env[name] = value;
    }
    // With NODE_ENV=test the .env of the project is not read
    Object.assign(env, {
        NODE_ENV: 'test', TENSHI_CONFIG: SAMPLE_CONFIG_FILE, TENSHI__LOG__LOG_FILE: 'false', TENSHI__EMBEDDINGS__PROVIDER: 'fake',
        TENSHI_DB_TYPE: settings.type, TENSHI_DB_HOST: settings.host, TENSHI_DB_PORT: settings.port, TENSHI_DB_USER: settings.user,
        TENSHI_DB_PASSWORD: settings.password, TENSHI_DB_NAME: settings.name,
    });
    for (const name of [...MODULES, ...(settings.type === 'mssql' ? [] : VECTOR_MODULES), ...modulesTheProjectNeeds()]) env[`TENSHI__MODULES__${name}`] = 'true';
    return env;
}

/** npm run setup on one database of the tests. Gives its exit code. */
export function prepareTestDatabase(settings: TestDatabaseSettings): number {
    return spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', 'tenshi/cli/setup.ts', '--yes'],
        { cwd: path.resolve(__dirname, '..'), stdio: 'inherit', env: setupEnvironment(settings) }).status ?? 1;
}

function main(): number {
    for (const level of ['integration', 'e2e'] as const) {
        const settings = testDatabaseSettings(level);
        if (settings === null) {
            console.error(`No database for the ${level} tests: write it in the file of TENSHI_ENV_FILE, in .env.test or in TENSHI_TEST_DB_* (see docs/en/TESTING.md)`);
            return 1;
        }
        console.log(`\nThe database of the ${level} tests: ${settings.name}`);
        const status = prepareTestDatabase(settings);
        if (status !== 0) return status;
    }
    return 0;
}

if (require.main === module) {
    process.exit(main());
}

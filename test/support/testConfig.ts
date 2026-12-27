import path from 'path';
import { SAMPLE_CONFIG_FILE, readSampleConfig } from '../../automation/SampleConfig';

/*
    The configuration of the tests. A project edits its tenshi-config.json (its language, its modules, no companies, empty secrets) and the
    tests of the framework must say the same with any of them, so they never read that file: they run on the sample configuration Tenshi
    ships (automation/sample/tenshi-config.json), whose keys are throwaway ones. A test that needs another value sets it itself.

    The environment of whoever runs them does not reach the tests either: every TENSHI_* variable is removed, except the ones written for
    the tests (see TEST_VARIABLES).

    The tests of the modules of a project (src/) may need its own configuration: they import test/support/projectConfig.ts first.
*/

export { SAMPLE_CONFIG_FILE, readSampleConfig };

/** The configuration of the project. Only test/support/projectConfig.ts and the tests that check the project itself use it. */
export const PROJECT_CONFIG_FILE = path.resolve(__dirname, '../..', 'tenshi-config.json');

/** The variables a person or CI writes for the tests: where the test database is, and the tests that are off unless asked for. */
const TEST_VARIABLES = /^TENSHI_(ENV_FILE|REQUIRE_DB_TESTS|TEST_\w+|SANDBOX|SANDBOX_\w+|AI_OLLAMA_TESTS|OLLAMA_TEST_\w+|EMBEDDINGS_(REAL_TESTS|TEST_PATH))$/;

/** Points the configuration to the sample one, and forgets the variables of the project. The keys of a payment sandbox stay when [keepPayments]. */
export function useSampleConfig(keepPayments = false): void {
    for (const name of Object.keys(process.env)) {
        if (!/^TENSHI_/i.test(name) || TEST_VARIABLES.test(name)) continue;
        if (keepPayments && /^TENSHI_PAYMENTS_/.test(name)) continue;
        delete process.env[name];
    }
    process.env.TENSHI_CONFIG = SAMPLE_CONFIG_FILE;
}

/** The variable of each key: the ones the sample configuration has a throwaway value for. */
const KEYS: Readonly<Record<string, string>> = {
    TENSHI_SECRET_API_KEY: 'SERVER.SECRET_API_KEY',
    TENSHI_JWT_MAIN_SECRET: 'JWT.MAIN_TOKEN.SECRET_KEY',
    TENSHI_JWT_REFRESH_SECRET: 'JWT.REFRESH_TOKEN.SECRET_KEY',
    TENSHI_JWT_FORGOT_SECRET: 'JWT.FORGOT_PASS_TOKEN.SECRET_KEY',
    TENSHI_JWT_REGISTER_SECRET: 'JWT.REGISTER_TOKEN.SECRET_KEY',
    // The first administrator of the test database is the one of the sample configuration
    TENSHI_SUPER_ADMIN_EMAIL: 'SUPER_ADMIN.USER_EMAIL',
    TENSHI_SUPER_ADMIN_PASSWORD: 'SUPER_ADMIN.PASSWORD',
    TENSHI_TWO_FACTOR_ENCRYPTION_KEY: 'TWO_FACTOR.ENCRYPTION_KEY',
    TENSHI_WEBHOOKS_ENCRYPTION_KEY: 'WEBHOOKS.ENCRYPTION_KEY',
    TENSHI_MCP_ENCRYPTION_KEY: 'MCP.ENCRYPTION_KEY',
    TENSHI__PAYMENTS__PROVIDERS__FAKE__WEBHOOK_SECRET: 'PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET',
};

/** The configuration of the project with the throwaway keys of the sample one: the real ones live in .env, which the tests never read. */
export function useProjectConfig(): void {
    const sample = readSampleConfig();
    process.env.TENSHI_CONFIG = PROJECT_CONFIG_FILE;
    for (const [variable, dotted] of Object.entries(KEYS)) {
        const value = dotted.split('.').reduce((current: any, key) => current?.[key], sample);
        if (typeof value === 'string' && value !== '') process.env[variable] = value;
    }
}

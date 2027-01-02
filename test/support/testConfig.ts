import fs from 'fs';
import path from 'path';
import { SAMPLE_CONFIG_FILE, readSampleConfig } from '../../automation/SampleConfig';

/*
    The configuration of the tests. A project edits its tenshi-config.json (its language, its modules, no companies, empty secrets) and the
    tests of the framework must say the same with any of them, so they never read that file: they run on the sample configuration Tenshi
    ships (automation/sample/tenshi-config.json), whose keys are throwaway ones. A test that needs another value sets it itself.

    The environment of whoever runs them does not reach the tests either: every TENSHI_* variable is removed, except the ones written for
    the tests (see TEST_VARIABLES).

    The modules of a project (src/modules) stay on, and so does what they need. Their tests may need the configuration of the project
    too: they import test/support/projectConfig.ts first.
*/

export { SAMPLE_CONFIG_FILE, readSampleConfig };

/** The configuration of the project. Only test/support/projectConfig.ts and the tests that check the project itself use it. */
export const PROJECT_CONFIG_FILE = path.resolve(__dirname, '../..', 'tenshi-config.json');

/** The variables a person or CI writes for the tests: where the test database is, and the tests that are off unless asked for. */
const TEST_VARIABLES = /^TENSHI_(ENV_FILE|REQUIRE_DB_TESTS|TEST_\w+|SANDBOX|SANDBOX_\w+|AI_OLLAMA_TESTS|OLLAMA_TEST_\w+|EMBEDDINGS_(REAL_TESTS|TEST_PATH))$/;

const ROOT = path.resolve(__dirname, '../..');

/**
 * The paths that the project opened to everybody (HTTP_REQUEST.REQUEST_WITHOUT_JWT), in any of its environments: tenshi-config.json,
 * tenshi-config.prod.json... Only the test that audits who may call what uses them: with the sample configuration alone it would take a
 * route the project opened for one that asks for a session.
 */
export function pathsTheProjectOpens(folder: string = ROOT): string[] {
    const files = fs.readdirSync(folder).filter(file => /^tenshi-config(\.[\w-]+)?\.json$/.test(file));
    return [...new Set(files.flatMap((file): string[] =>
        JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8').replace(/^\uFEFF/, '')).HTTP_REQUEST?.REQUEST_WITHOUT_JWT ?? []))].sort();
}

/** The modules defined in a folder and the ones each needs. The files are read as text: nothing of the application is loaded before its configuration. */
export function dependenciesIn(folder: string): Map<string, string[]> {
    const found = new Map<string, string[]>();
    if (!fs.existsSync(folder)) return found;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
        for (const file of fs.readdirSync(path.join(folder, entry.name)).filter(file => /Module\.ts$/.test(file))) {
            const text = fs.readFileSync(path.join(folder, entry.name, file), 'utf8');
            const list = /^ {4}dependsOn: \[([^\]]*)\]/m.exec(text)?.[1] ?? '';
            found.set(/^ {4}name: ["'](\w+)["']/m.exec(text)?.[1] ?? entry.name, [...list.matchAll(/["'](\w+)["']/g)].map(match => match[1]));
        }
    }
    return found;
}

/** The modules that are off in [modules] and that the ones of the project need, with the ones those need. */
export function neededModules(ofTheProject: Map<string, string[]>, modules: Record<string, boolean>, ofTenshi: () => Map<string, string[]>): string[] {
    const needed = new Set<string>();
    const pending = [...ofTheProject.values()].flat();
    let known: Map<string, string[]> | null = null;
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
        if (modules[name] !== false || needed.has(name)) continue;
        needed.add(name);
        known ??= ofTenshi();
        pending.push(...known.get(name) ?? []);
    }
    return [...needed].sort();
}

/** The modules of the project (src/modules), with what each one needs. */
export const projectModules = (): Map<string, string[]> => dependenciesIn(path.join(ROOT, 'src/modules'));

/** What the modules of the project need and the sample has off: without it the application does not start. */
export const modulesTheProjectNeeds = (): string[] =>
    neededModules(projectModules(), readSampleConfig().MODULES, () => dependenciesIn(path.join(ROOT, 'tenshi/builtin')));

/** Points the configuration to the sample one, and forgets the variables of the project. The keys of a payment sandbox stay when [keepPayments]. */
export function useSampleConfig(keepPayments = false): void {
    for (const name of Object.keys(process.env)) {
        if (!/^TENSHI_/i.test(name) || TEST_VARIABLES.test(name)) continue;
        if (keepPayments && /^TENSHI_PAYMENTS_/.test(name)) continue;
        delete process.env[name];
    }
    process.env.TENSHI_CONFIG = SAMPLE_CONFIG_FILE;
    for (const name of modulesTheProjectNeeds()) process.env[`TENSHI__MODULES__${name}`] = 'true';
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
    // The modules are the ones the project turned on
    for (const name of modulesTheProjectNeeds()) delete process.env[`TENSHI__MODULES__${name}`];
    for (const [variable, dotted] of Object.entries(KEYS)) {
        const value = dotted.split('.').reduce((current: any, key) => current?.[key], sample);
        if (typeof value === 'string' && value !== '') process.env[variable] = value;
    }
}

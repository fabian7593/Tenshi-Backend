import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    ENVIRONMENT_NAME, CORE_DEFAULTS, activeEnvironment, environmentConfigFile, normalizeConfig, resolveConfigPath,
} from '@TenshiJS/config/ConfigManager';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { ConfigCheckResult, checkConfig, jsonErrorWhere, checkPasses, envVariableFor, formatCheckResult } from '@TenshiJS/config/ConfigCheck';
import { runConfigCommand } from '@TenshiJS/config/ConfigCommand';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';
import { buildConfig, defaultAnswers, environmentConfig } from '../../automation/Init';
import { loadModuleCatalog } from '../../automation/ModuleCatalog';
import { modulesTheProjectNeeds, readSampleConfig } from '../support/testConfig';

/*
    The configuration of an environment (TENSHI_ENV -> tenshi-config.<environment>.json), the defaults every core section
    has when a small configuration leaves it out, and npm run tenshi config check: what it finds, that it exits with
    a failure, and that it never prints a value. The secrets used here are made up for the test.
*/

const TEMPLATE = readSampleConfig();
// These checks run without the variables of the tests, where the modules that the ones of a project need are on
for (const name of modulesTheProjectNeeds()) TEMPLATE.MODULES[name] = true;
const SECRET = 'Made-up-secret-value-for-the-tests-0123456789';

let dir: string;
const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const copyOfTemplate = () => JSON.parse(JSON.stringify(TEMPLATE));

/** Strong, different secrets in the environment: what a pipeline has. */
function productionEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
        NODE_ENV: 'production',
        TENSHI_SECRET_API_KEY: `${SECRET}-api`, TENSHI_JWT_MAIN_SECRET: `${SECRET}-main`, TENSHI_JWT_REFRESH_SECRET: `${SECRET}-refresh`,
        TENSHI_JWT_FORGOT_SECRET: `${SECRET}-forgot`, TENSHI_JWT_REGISTER_SECRET: `${SECRET}-register`,
        TENSHI_SUPER_ADMIN_PASSWORD: `${SECRET}-owner`, TENSHI_DB_PASSWORD: `${SECRET}-db`,
        TENSHI__SERVER__IS_DEBUGGING: 'false',
        ...extra,
    } as NodeJS.ProcessEnv;
}

const check = (options: Parameters<typeof checkConfig>[0] = {}) => checkConfig({ searchDirs: [dir], loadDotEnv: false, env: {} as NodeJS.ProcessEnv, ...options });
const everything = (result: ConfigCheckResult) => JSON.stringify(result) + formatCheckResult(result).join('\n');

let productionConfig: any;
beforeAll(async () => {
    loadAppModules();
    // What the installer writes for production: small, with no secrets, with debugging off
    productionConfig = environmentConfig(buildConfig(TEMPLATE, defaultAnswers(), await loadModuleCatalog()), 'prod');
});
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-env-'));
    write('tenshi-config.json', TEMPLATE);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('TENSHI_ENV picks the file of the environment', () => {
    it('is tenshi-config.<environment>.json, and the older order stays', () => {
        write('tenshi-config.staging.json', {});
        write('tenshi-config.prod.json', {});
        expect(resolveConfigPath(null, { TENSHI_ENV: 'staging' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.staging.json'));
        expect(resolveConfigPath(null, { TENSHI_ENV: ' Staging ' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.staging.json'));
        // Without TENSHI_ENV: as before
        expect(resolveConfigPath(null, {} as any, [dir])).toBe(path.join(dir, 'tenshi-config.json'));
        expect(resolveConfigPath(null, { TENSHI_ENV: '  ' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.json'));
        expect(resolveConfigPath(null, { NODE_ENV: 'production' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.prod.json'));
        // TENSHI_ENV is stronger than NODE_ENV, TENSHI_CONFIG and the explicit path are stronger than TENSHI_ENV
        expect(resolveConfigPath(null, { NODE_ENV: 'production', TENSHI_ENV: 'staging' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.staging.json'));
        expect(resolveConfigPath(null, { TENSHI_ENV: 'staging', TENSHI_CONFIG: path.join(dir, 'x.json') } as any, [dir])).toBe(path.join(dir, 'x.json'));
        expect(resolveConfigPath(path.join(dir, 'y.json'), { TENSHI_ENV: 'staging' } as any, [dir])).toBe(path.join(dir, 'y.json'));
    });

    it('a file that does not exist is named in the error, and a name that is not a plain word is refused', () => {
        expect(resolveConfigPath(null, { TENSHI_ENV: 'qa' } as any, [dir])).toBe(path.join(dir, 'tenshi-config.qa.json'));
        expect(() => resolveConfigPath(null, { TENSHI_ENV: '../secrets' } as any, [dir])).toThrow('TENSHI_ENV must be a lower case word');
        expect(() => activeEnvironment({ TENSHI_ENV: 'a b' } as any)).toThrow('lower case word');
        expect(activeEnvironment({} as any)).toBeNull();
        expect(activeEnvironment({ TENSHI_ENV: 'Prod' } as any)).toBe('prod');
        expect(ENVIRONMENT_NAME.test('qa-2')).toBe(true);
        expect(ENVIRONMENT_NAME.test('2qa')).toBe(false);
        expect(environmentConfigFile('prod')).toBe('tenshi-config.prod.json');
    });
});

describe('a small configuration: every core section has defaults', () => {
    it('an empty file gives every section of the template', () => {
        const empty = normalizeConfig({}) as any;
        expect(Object.keys(TEMPLATE).filter(section => !section.startsWith('//') && !(section in empty))).toEqual([]);
        expect(empty.SERVER).toMatchObject({ PORT: 3000, IS_DEBUGGING: false, VALIDATE_API_KEY: true, SECRET_API_KEY: '' });
        expect(empty.DB).toMatchObject({ TYPE: 'mariadb', HOST: 'localhost', PORT: 3306, NAME: 'tenshi' });
        expect(empty.COMPANY.BACKEND_HOST).toBe('http://localhost:3000/');
        expect(empty.URL_FILES.REGEX_JSON).toBe('/tenshi/data/json/regex.json');
        expect(empty.LOG.LOG_FILE).toBe(true);
        expect(empty.JWT.MAIN_TOKEN).toEqual({ EXPIRE: '30000s', SECRET_KEY: '' });
        expect(empty.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toEqual(expect.arrayContaining(['/auth/login', '/auth/register', '/forgot_password']));
        expect(empty.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).toContain('/active_user/:registerToken');
    });

    it('what the file has is never changed, and the defaults are not shared between calls', () => {
        const config = normalizeConfig({ SERVER: { PORT: 8080 }, DB: { NAME: 'mine' }, JWT: { MAIN_TOKEN: { EXPIRE: '1h', SECRET_KEY: 'k' } }, HTTP_REQUEST: { REQUEST_WITHOUT_JWT: ['/only'] } }) as any;
        expect(config.SERVER.PORT).toBe(8080);
        expect(config.DB).toMatchObject({ NAME: 'mine', HOST: 'localhost' });
        expect(config.JWT.MAIN_TOKEN).toEqual({ EXPIRE: '1h', SECRET_KEY: 'k' });
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toContain('/only');
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT).not.toContain('/auth/login');
        config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY.push('/changed');
        expect(normalizeConfig({}).HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).not.toContain('/changed');
        expect(Object.isFrozen(CORE_DEFAULTS)).toBe(true);
        expect((normalizeConfig({ DB: 'not an object' }) as any).DB.HOST).toBe('localhost');
    });
});

describe('npm run tenshi config check', () => {
    it('says what is wrong with the files: missing, not JSON (without quoting it), not an object, a name that is not valid', () => {
        const missing = check({ environment: 'staging' });
        expect(missing.problems).toEqual(['the configuration file tenshi-config.staging.json does not exist (TENSHI_ENV=staging reads tenshi-config.staging.json)']);
        expect(missing.file).toBe('tenshi-config.staging.json');
        expect(checkPasses(missing)).toBe(false);

        write('tenshi-config.staging.json', `{\n  "DB": { "PASSWORD": "${SECRET}" ,, }\n}`);
        const broken = check({ environment: 'staging' });
        expect(broken.problems).toHaveLength(1);
        expect(broken.problems[0]).toMatch(/^tenshi-config\.staging\.json is not valid JSON/);
        expect(everything(broken)).not.toContain(SECRET);

        write('tenshi-config.staging.json', '[1, 2]');
        expect(check({ environment: 'staging' }).problems).toEqual(['tenshi-config.staging.json must hold one JSON object']);
        expect(check({ environment: '../x' }).problems).toEqual(['the environment must be a lower case word such as local, dev, staging or prod']);
        expect(check({ env: { TENSHI_ENV: 'a b' } as any }).problems).toEqual([expect.stringContaining('TENSHI_ENV must be')]);
        // TENSHI_CONFIG is read as it is
        write('custom.json', '{ nope');
        expect(check({ env: { TENSHI_CONFIG: path.join(dir, 'custom.json') } as any }).problems[0]).toContain('custom.json is not valid JSON');
        expect(check({ env: { TENSHI_CONFIG: path.join(dir, 'gone.json') } as any }).problems).toEqual(['the configuration file gone.json does not exist']);
    });

    it('the tracked configuration passes without problems and without unknown keys', () => {
        const result = check();
        expect(result.problems).toEqual([]);
        expect(result.warnings.filter(warning => /not a key|not a section|was removed/.test(warning))).toEqual([]);
        expect(result.environment).toBeNull();
        expect(result.file).toBe('tenshi-config.json');
        expect(result.production).toBe(false);
        expect(result.notes.join(' ')).toContain('the production start guard was not applied');
        expect(checkPasses(result)).toBe(true);
    });

    it('finds unknown sections and keys, wrong shapes, removed keys and a module that is not true or false', () => {
        const config = copyOfTemplate();
        config.TYPO_SECTION = {};
        config['a section!'] = 1;
        config._comment = 'allowed';
        config.SERVER.PROT = 3000;
        config.SERVER['a key!'] = 1;
        config.LOG = 'not an object';
        config.UDC = { TYPES: [] };
        config.AI.ENABLED = true;
        config.MODULES.queue = 'yes';
        config.MODULES['bad name!'] = 'x';
        config.HTTP_REQUEST.REQUEST_WITHOUT_JWT = 'not a list';
        write('tenshi-config.dev.json', config);
        const result = check({ environment: 'dev' });
        expect(result.problems).toEqual(expect.arrayContaining([
            'TYPO_SECTION is not a section of the configuration (a typo? see docs CONFIGURATION)', 'the file has a section with a name that is not a plain word',
            'LOG must be an object', 'MODULES.queue must be true or false', 'MODULES has a value that is not true or false',
        ]));
        expect(result.warnings).toEqual(expect.arrayContaining([
            'SERVER.PROT is not a key the framework reads (a typo?)', 'SERVER has a key with a name that is not a plain word',
            'AI.ENABLED was removed: use MODULES.ai',
        ]));
        expect(result.problems.join(' ')).not.toContain('_comment');
        // A list where the framework has one is a problem too
        write('tenshi-config.dev.json', { ...copyOfTemplate(), JOBS: [] });
        expect(check({ environment: 'dev' }).problems).toContain('JOBS must be an object');
        expect(checkConfig({ environment: 'dev', searchDirs: [dir], loadDotEnv: false, env: {} as any, production: false }).file).toBe('tenshi-config.dev.json');
    });

    it('a secret written in a file that is committed is a warning with the name of the variable, never the value', () => {
        const config = copyOfTemplate();
        config.DB.PASSWORD = SECRET;
        write('tenshi-config.staging.json', config);
        const result = check({ environment: 'staging' });
        expect(result.warnings).toContain('DB.PASSWORD has a value in tenshi-config.staging.json: it works, but the recommended place is .env or the variable TENSHI_DB_PASSWORD; if you keep it in this file, make sure .gitignore has tenshi-config.staging.json');
        expect(result.warnings.some(warning => warning.startsWith('JWT.MAIN_TOKEN.SECRET_KEY has a value'))).toBe(true);
        expect(everything(result)).not.toContain(SECRET);
        // The tracked development file and the local one may have them
        expect(check().warnings.some(warning => warning.includes('has a value in'))).toBe(false);
        write('tenshi-config.local.json', config);
        expect(check({ environment: 'local' }).warnings.some(warning => warning.includes('has a value in'))).toBe(false);
    });

    it('reads the .env next to the file and the TENSHI_* variables, and says how many, never which values', () => {
        write('tenshi-config.dev.json', copyOfTemplate());
        fs.writeFileSync(path.join(dir, '.env'), `TENSHI_JWT_MAIN_SECRET=${SECRET}\nTENSHI_UPLOADS_SIGNING_SECRET=${SECRET}-2\n`);
        const withDotEnv = checkConfig({ environment: 'dev', searchDirs: [dir], env: { TENSHI_PORT: '4000' } as any });
        expect(withDotEnv.notes).toEqual(expect.arrayContaining(['2 variable(s) were read from .env', '3 value(s) come from environment variables']));
        expect(everything(withDotEnv)).not.toContain(SECRET);
        const bad = check({ environment: 'dev', env: { TENSHI_PORT: 'not-a-number' } as any });
        expect(bad.problems).toEqual(['the environment variables cannot be applied: Environment variable TENSHI_PORT must be a number']);
    });

    it('applies the production start guard to prod, and names the variable that fills each secret', () => {
        write('tenshi-config.prod.json', copyOfTemplate());
        // A tracked configuration with development secrets, and nothing in the environment
        const dev = check({ environment: 'prod' });
        expect(dev.production).toBe(true);
        expect(dev.problems).toEqual(expect.arrayContaining([
            expect.stringContaining('JWT.MAIN_TOKEN.SECRET_KEY is a development-only value (variable TENSHI_JWT_MAIN_SECRET)'),
            expect.stringContaining('SERVER.SECRET_API_KEY is a development-only value (variable TENSHI_SECRET_API_KEY)'),
            expect.stringContaining('SERVER.IS_DEBUGGING is true'),
        ]));
        expect(dev.notes.join(' ')).not.toContain('start guard was not applied');

        // What the installer writes, and the secrets of the pipeline in the environment: it passes
        write('tenshi-config.prod.json', productionConfig);
        const ready = check({ environment: 'prod', env: productionEnv() });
        expect(ready.problems).toEqual([]);
        expect(everything(ready)).not.toContain(SECRET);
        expect(formatCheckResult(ready)[0]).toBe('Tenshi config check: environment prod, file tenshi-config.prod.json, production rules');
        expect(formatCheckResult(ready).pop()).toMatch(/^OK: \d+ warning\(s\), no problems\.$/);

        // The guard also runs with --production or NODE_ENV=production, and a file that is not named prod
        write('tenshi-config.staging.json', copyOfTemplate());
        expect(check({ environment: 'staging', production: true, env: productionEnv() }).production).toBe(true);
        expect(check({ environment: 'staging', env: productionEnv() }).production).toBe(true);
        expect(check({ environment: 'staging', env: {} as any }).production).toBe(false);
        // The tracked development file is never a production configuration
        expect(check({ production: true, env: productionEnv({ NODE_ENV: 'development' }) }).problems.join(' ')).toContain('the configuration file is the development one');
    });

    it('outside production it only warns about the secrets that are empty, with the variable that fills them', () => {
        const config = copyOfTemplate();
        config.JWT.MAIN_TOKEN.SECRET_KEY = '';
        config.SERVER.SECRET_API_KEY = '';
        write('tenshi-config.dev.json', config);
        const result = check({ environment: 'dev' });
        expect(result.problems).toEqual([]);
        expect(result.warnings).toEqual(expect.arrayContaining([
            'JWT.MAIN_TOKEN.SECRET_KEY is empty (variable TENSHI_JWT_MAIN_SECRET)', 'SERVER.SECRET_API_KEY is empty (variable TENSHI_SECRET_API_KEY)',
        ]));
        expect(result.warnings.some(warning => warning.startsWith('DB.PASSWORD'))).toBe(false);
        // The same secrets in the environment: nothing is missing
        const filled = check({ environment: 'dev', env: { TENSHI_JWT_MAIN_SECRET: SECRET, TENSHI_SECRET_API_KEY: SECRET } as any });
        expect(filled.warnings.filter(warning => /is empty/.test(warning))).toEqual([]);
    });

    it('says what a module that is on still needs: another module, a provider, a key', () => {
        const config = copyOfTemplate();
        config.MODULES = { billing: false, payments: true, webhooks: true, oauth: true, ai: true, queue: true };
        config.PAYMENTS = { PROVIDERS: {} };
        config.OAUTH = { PROVIDERS: {} };
        config.WEBHOOKS = {};
        config.AI = { PROVIDER: 'openai' };
        write('tenshi-config.dev.json', config);
        const result = check({ environment: 'dev' });
        expect(result.problems).toEqual(expect.arrayContaining([expect.stringContaining('the module "payments" needs "billing"')]));
        expect(result.warnings).toEqual(expect.arrayContaining([
            'MODULES.payments is on but no provider of PAYMENTS.PROVIDERS is enabled (add the section and ENABLED: true)',
            'AI.PROVIDERS.OPENAI.API_KEY is empty (variable TENSHI_AI_OPENAI_API_KEY)',
            'WEBHOOKS.ENCRYPTION_KEY is empty (variable TENSHI_WEBHOOKS_ENCRYPTION_KEY)',
            'MODULES.oauth is on but no provider of OAUTH.PROVIDERS is enabled',
        ]));

        // A provider that is on without its keys, a provider with its key in the environment, and a local or fake AI that needs none
        config.PAYMENTS = { PROVIDERS: { STRIPE: { ENABLED: true } } };
        config.AI = { PROVIDER: 'ollama' };
        write('tenshi-config.dev.json', config);
        const stripe = check({ environment: 'dev' });
        expect(stripe.warnings).toEqual(expect.arrayContaining([expect.stringContaining('PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY is empty (set TENSHI_PAYMENTS_STRIPE_SECRET_KEY)')]));
        expect(stripe.warnings.some(warning => warning.startsWith('AI.PROVIDERS'))).toBe(false);
        config.AI = { PROVIDER: 'anthropic', PROVIDERS: { ANTHROPIC: { API_KEY: SECRET } } };
        write('tenshi-config.dev.json', config);
        expect(check({ environment: 'dev' }).warnings.some(warning => warning.startsWith('AI.PROVIDERS'))).toBe(false);
    });

    it('without the modules loaded it says so instead of guessing', () => {
        let result: ConfigCheckResult | null = null;
        jest.isolateModules(() => {
            const fresh = require('@TenshiJS/config/ConfigCheck');
            result = fresh.checkConfig({ searchDirs: [dir], loadDotEnv: false, env: {} });
        });
        expect((result as unknown as ConfigCheckResult).notes).toContain('the modules of the application are not loaded: dependencies between modules were not checked');
    });

    it('formats the result: problems, warnings, notes and the verdict; --strict makes the warnings fail', () => {
        const result: ConfigCheckResult = { environment: null, file: null, production: false, problems: [], warnings: ['w'], notes: ['n'] };
        expect(formatCheckResult(result)).toEqual(['Tenshi config check: default environment, file (none)', '  warning  w', '  note     n', 'OK: 1 warning(s), no problems.']);
        expect(checkPasses(result)).toBe(true);
        expect(checkPasses(result, true)).toBe(false);
        expect(formatCheckResult(result, true)).toEqual(['Tenshi config check: default environment, file (none)', '  PROBLEM  w', '  note     n', 'FAILED: 1 problem(s).']);
        expect(formatCheckResult({ ...result, problems: ['p'] })).toContain('FAILED: 1 problem(s), 1 warning(s).');
    });

    it('says where a JSON error is without quoting the file', () => {
        expect(jsonErrorWhere(new Error('Expected a value in JSON at position 25 (line 2 column 5)'))).toBe(' near line 2, column 5');
        expect(jsonErrorWhere(new Error('Unexpected token } in JSON at position 12'))).toBe(' near character 12');
        expect(jsonErrorWhere(new Error('Unexpected end'))).toBe('');
        expect(jsonErrorWhere('not an error')).toBe('');
    });

    it('envVariableFor gives the variable of a key, for the providers too, and null for a key it cannot name', () => {
        expect(envVariableFor('DB.PASSWORD')).toBe('TENSHI_DB_PASSWORD');
        expect(envVariableFor('AI.PROVIDERS.OPENAI.API_KEY')).toBe('TENSHI_AI_OPENAI_API_KEY');
        expect(envVariableFor('OAUTH.PROVIDERS.GOOGLE.CLIENT_SECRET')).toBe('TENSHI_OAUTH_GOOGLE_CLIENT_SECRET');
        expect(envVariableFor('PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY')).toBe('TENSHI_PAYMENTS_STRIPE_SECRET_KEY');
        expect(envVariableFor('SERVER.RATE_LIMIT.MAX_REQUESTS')).toBe('TENSHI__SERVER__RATE_LIMIT__MAX_REQUESTS');
        expect(envVariableFor('SCOPED_API_KEYS[0].KEY')).toBeNull();
    });
});

describe('the command: exit code and what it prints', () => {
    const lines: string[] = [];
    const log = (line: string) => { lines.push(line); };
    beforeEach(() => { lines.length = 0; });

    it('exits 0 when the check passes and 1 when it fails, in text or in JSON, and prints no value', () => {
        write('tenshi-config.prod.json', productionConfig);
        const env = { ...productionEnv(), TENSHI_ENV: undefined } as NodeJS.ProcessEnv;
        const cwd = process.cwd();
        process.chdir(dir);
        try {
            expect(runConfigCommand(['check', '--env=prod'], env, log)).toBe(0);
            expect(lines[0]).toContain('environment prod');
            expect(lines.join('\n')).not.toContain(SECRET);
            lines.length = 0;
            expect(runConfigCommand(['check', '--env=prod', '--json'], env, log)).toBe(0);
            expect(JSON.parse(lines.join('\n'))).toMatchObject({ environment: 'prod', passed: true, problems: [] });
            expect(lines.join('\n')).not.toContain(SECRET);
            lines.length = 0;
            // The tracked development secrets in production: it fails
            write('tenshi-config.prod.json', copyOfTemplate());
            expect(runConfigCommand(['check', '--env=prod'], { NODE_ENV: 'production' } as any, log)).toBe(1);
            expect(lines.join('\n')).toContain('FAILED');
            // The options npm keeps for itself, a warning with --strict, an environment that does not exist
            lines.length = 0;
            expect(runConfigCommand(['check'], { ...env, npm_config_env: 'prod', npm_config_json: 'true', npm_config_strict: 'true' } as any, log)).toBe(1);
            // (the file of this test has the development secrets written in it: warnings, and --strict fails on them)
            expect(JSON.parse(lines.join('\n'))).toMatchObject({ environment: 'prod', passed: false });
            expect(runConfigCommand(['check', '--env=nope'], {} as any, log)).toBe(1);
            expect(runConfigCommand(['check', '--env=prod', '--production', '--strict'], {} as any, log)).toBe(1);
        } finally {
            process.chdir(cwd);
        }
    });

    it('refuses what it does not know', () => {
        expect(runConfigCommand([], {} as any, log)).toBe(1);
        expect(runConfigCommand(['clean'], {} as any, log)).toBe(1);
        expect(lines[0]).toContain('Usage: npm run tenshi config check');
        expect(runConfigCommand(['check', `--password=${SECRET}`, '--env=x'], {} as any, log)).toBe(1);
        expect(lines.join('\n')).toContain('1 option(s) are not options of config check');
        expect(lines.join('\n')).not.toContain(SECRET);
    });
});

describe('config check and the super administrator', () => {
    it('names an email or a password of SUPER_ADMIN that the rules refuse, also outside production, and never prints them', () => {
        const config = copyOfTemplate();
        config.SUPER_ADMIN.USER_EMAIL = 'admin-without-domain';
        config.SUPER_ADMIN.PASSWORD = 'madeupweakvalue';
        write('tenshi-config.json', config);
        const result = check();
        expect(result.problems).toEqual(expect.arrayContaining([
            expect.stringContaining('SUPER_ADMIN.USER_EMAIL is not a valid email'),
            expect.stringContaining('SUPER_ADMIN.PASSWORD does not follow the password policy'),
        ]));
        expect(checkPasses(result)).toBe(false);
        expect(everything(result)).not.toContain('madeupweakvalue');
        expect(everything(result)).not.toContain('admin-without-domain');
        // The tracked development values follow the rules
        write('tenshi-config.json', TEMPLATE);
        expect(check().problems.filter(problem => problem.includes('SUPER_ADMIN'))).toEqual([]);
    });
});

describe('config check and the password policy', () => {
    const withPolicy = (policy: unknown, extra: Record<string, unknown> = {}) => {
        const config = copyOfTemplate();
        config.AUTH.PASSWORD_POLICY = policy;
        Object.assign(config, extra);
        write('tenshi-config.json', config);
        return check();
    };

    it('accepts the policy of the template and says nothing about it', () => {
        const result = check();
        expect([...result.problems, ...result.warnings].filter(line => line.includes('PASSWORD_POLICY'))).toEqual([]);
    });

    it('names a value outside the limits, a wrong type and a MIN_LENGTH bigger than MAX_LENGTH, without printing the values', () => {
        const result = withPolicy({ MIN_LENGTH: 3, MAX_LENGTH: 5000, REQUIRE_DIGIT: 'yes-please', BLOCK_PERSONAL_INFO: 1, BLOCKLIST_FILE: 42 });
        expect(result.problems).toEqual(expect.arrayContaining([
            'AUTH.PASSWORD_POLICY.MIN_LENGTH must be a whole number from 8 to 64',
            'AUTH.PASSWORD_POLICY.MAX_LENGTH must be a whole number from 64 to 1024',
            'AUTH.PASSWORD_POLICY.REQUIRE_DIGIT must be true or false',
            'AUTH.PASSWORD_POLICY.BLOCK_PERSONAL_INFO must be true or false',
            'AUTH.PASSWORD_POLICY.BLOCKLIST_FILE must be the path of a text file, or null',
        ]));
        expect(everything(result)).not.toContain('yes-please');
        expect(withPolicy({ MIN_LENGTH: 40, MAX_LENGTH: 64.5 }).problems).toContain('AUTH.PASSWORD_POLICY.MAX_LENGTH must be a whole number from 64 to 1024');
        expect(withPolicy({ MIN_LENGTH: 64, MAX_LENGTH: 64, BLOCKLIST_FILE: null }).problems.filter(line => line.startsWith('AUTH.PASSWORD_POLICY'))).toEqual([]);
        expect(withPolicy('not an object').problems).toContain('AUTH.PASSWORD_POLICY must be an object');
        expect(withPolicy({ BLOCKLIST_FILE: '   ' }).problems).toContain('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE must be the path of a text file, or null');
    });

    it('fails when the file of forbidden passwords does not exist, and passes when it does', () => {
        const missing = withPolicy({ BLOCKLIST_FILE: path.join(dir, 'no-such-list.txt') });
        expect(missing.problems).toContain('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE does not exist');
        expect(everything(missing)).not.toContain('no-such-list');
        fs.writeFileSync(path.join(dir, 'list.txt'), 'password\n');
        expect(withPolicy({ BLOCKLIST_FILE: path.join(dir, 'list.txt') }).problems.filter(line => line.includes('BLOCKLIST'))).toEqual([]);
    });

    it('warns in production when MIN_LENGTH is below 12, and not outside it', () => {
        const low = 'AUTH.PASSWORD_POLICY.MIN_LENGTH is below 12';
        const config = copyOfTemplate();
        write('tenshi-config.json', config);
        expect(check().warnings.some(line => line.startsWith(low))).toBe(false);
        expect(check({ production: true }).warnings.some(line => line.startsWith(low))).toBe(true);
        config.AUTH.PASSWORD_POLICY.MIN_LENGTH = 12;
        write('tenshi-config.json', config);
        expect(check({ production: true }).warnings.some(line => line.startsWith(low))).toBe(false);
    });

    it('refuses to start in production with a list that cannot be read (the startup guard)', () => {
        const config = normalizeConfig(JSON.parse(JSON.stringify(TEMPLATE)));
        config.AUTH.PASSWORD_POLICY.BLOCKLIST_FILE = path.join(dir, 'no-such-list.txt');
        expect(findProductionConfigProblems(config, null)).toContain('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE does not exist');
    });

    it('tells a project with its own PASSWORD_REQUIRED_REGEX that the place is AUTH.PASSWORD_POLICY', () => {
        const regexFile = path.join(dir, 'regex.json');
        write('regex.json', { PASSWORD_REQUIRED_REGEX: { message: 'mine', regex: '^.{20,}$' } });
        const config = copyOfTemplate();
        config.URL_FILES.REGEX_JSON = regexFile;
        write('tenshi-config.json', config);
        expect(check().warnings).toEqual(expect.arrayContaining([expect.stringContaining('custom_rule')]));
        // The regex Tenshi 2.0 brought is not a change of the project
        write('regex.json', { PASSWORD_REQUIRED_REGEX: { message: 'old', regex: '^(?=.*\\d)(?=.*[!@#$%^&*/])(?=.*[a-z])(?=.*[A-Z]).{8,}$' } });
        expect(check().warnings.filter(line => line.includes('custom_rule'))).toEqual([]);
    });
});
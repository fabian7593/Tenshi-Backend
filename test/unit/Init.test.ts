import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import {
    InitAnswers, InitError, INIT_HELP, PLACEHOLDER, SECRET_CONFIG_PATHS, SETUP_SCRIPT, askAnswers, buildConfig, buildEnvEntries, defaultAnswers, shapeSwitches, finalModules, formatEnv,
    mergeAnswers, mergeEnv, parseInitArgs, randomKey, readAnswersFile, runInit, validateAnswers, webOrigin,
} from '../../automation/Init';
import { ModuleInfo, loadModuleCatalog } from '../../automation/ModuleCatalog';
import { createPrompter } from '../../automation/Prompter';
import { parseEnvText } from '../../tenshi/config/EnvFile';
import { checkConfig } from '../../tenshi/config/ConfigCheck';
import { SAMPLE_CONFIG_FILE } from '../support/testConfig';

/*
    The installer (automation/Init.ts): the options and the answers file, the secrets that no option takes, the files it
    writes in a temporary folder, the dependencies of the modules, and the questions with simulated input (the hidden
    prompt included). The SECRET values used here are made up for the test.
*/

const info = (name: string, extra: Partial<ModuleInfo> = {}): ModuleInfo => ({ name, description: `The ${name} module`, core: false, dependsOn: [], enabledByDefault: false, ...extra });
const CATALOG: ModuleInfo[] = [
    info('config', { core: true, enabledByDefault: true }), info('auth', { core: true, enabledByDefault: true }),
    info('queue', { enabledByDefault: true }), info('webhooks', { dependsOn: ['queue'] }), info('billing'), info('payments', { dependsOn: ['billing', 'queue'] }),
    info('ai'), info('credits', { dependsOn: ['ai'] }), info('embeddings', { dependsOn: ['ai'] }), info('uploads'), info('mcp'), info('organizations'),
];
const SECRET = 'Zq9-made-up-secret-for-tests';
const ADMIN_SECRET = 'Admin-made-up-secret-for-tests';

const TEMPLATE = {
    COMPANY: { NAME: 'Tenshi' },
    SERVER: { SECRET_API_KEY: 'dev-only-key' },
    SUPER_ADMIN: { USER_EMAIL: 'admin@example.com', PASSWORD: 'DevOnly#x' },
    DB: { TYPE: 'mariadb', PORT: 3306, HOST: 'localhost', USER: 'root', PASSWORD: '', NAME: 'tenshi' },
    JWT: { MAIN_TOKEN: { SECRET_KEY: 'dev-only-1' }, REFRESH_TOKEN: { SECRET_KEY: 'dev-only-2' }, FORGOT_PASS_TOKEN: { SECRET_KEY: 'dev-only-3' }, REGISTER_TOKEN: { SECRET_KEY: 'dev-only-4' } },
    TWO_FACTOR: { ENCRYPTION_KEY: 'dev-only-5' },
    PAYMENTS: { DEFAULT_PROVIDER: 'fake', PROVIDERS: { FAKE: { ENABLED: true, WEBHOOK_SECRET: 'dev-only-6' }, STRIPE: { ENABLED: false } } },
    MODULES: { queue: true },
};

let root: string;
let counter: number;
const setups: Array<{ root: string; yes: boolean }> = [];

function io(overrides: Partial<Parameters<typeof runInit>[1]> = {}, lines: string[] = []) {
    return {
        root, log: (line: string) => lines.push(line), env: {} as NodeJS.ProcessEnv, catalog: async () => CATALOG, prompter: null,
        runSetup: (dir: string, yes: boolean) => { setups.push({ root: dir, yes }); return 0; },
        random: () => `random-${++counter}`, now: () => new Date(2026, 10, 29, 10, 30, 5),
        ...overrides,
    };
}

const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const config = () => JSON.parse(read('tenshi-config.json'));
const env = () => parseEnvText(read('.env'));
const files = () => fs.readdirSync(root).sort();

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-init-'));
    fs.writeFileSync(path.join(root, 'tenshi-config.json'), `${JSON.stringify(TEMPLATE, null, 4)}\n`);
    setups.length = 0;
    counter = 0;
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the setup it runs', () => {
    it('runs the real setup script of the project, the same one npm run setup runs', () => {
        const projectRoot = path.join(__dirname, '..', '..');
        expect(fs.existsSync(path.join(projectRoot, SETUP_SCRIPT))).toBe(true);
        const scripts = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).scripts;
        expect(scripts.setup).toContain(SETUP_SCRIPT.split(path.sep).join('/'));
    });
});

describe('the options', () => {
    it('reads the options and the switches', () => {
        expect(parseInitArgs(['--yes', '--force', '--no-setup', '--dry-run', '--db-host=db.example.com', '--modules=a,b', '--answers=x.json'], {}))
            .toEqual({ yes: true, force: true, noSetup: true, dryRun: true, help: false, answersFile: 'x.json', preset: { 'db-host': 'db.example.com', modules: 'a,b' } });
        expect(parseInitArgs(['--help'], {}).help).toBe(true);
        expect(parseInitArgs([], { npm_config_yes: 'true', npm_config_force: 'true' })).toMatchObject({ yes: true, force: true });
    });

    it('refuses every option that would carry a secret, and says how to give it', () => {
        for (const flag of ['--db-password=abc', '--password=abc', '--super-admin-password=abc', '--api-key=abc', '--jwt-secret=abc', '--token=abc', '--stripe-secret-key=x', '--DB-PASSWORD=x', '--private-key=x', '--credentials=x']) {
            const error = (() => { try { parseInitArgs([flag, '--yes'], {}); } catch (caught) { return caught as InitError; } })();
            expect(error).toBeInstanceOf(InitError);
            expect(error!.message).toContain('is refused');
            expect(error!.message).toContain('hidden prompt');
            expect(error!.message).toContain('TENSHI_DB_PASSWORD');
            expect(error!.message).not.toContain('abc');
        }
    });

    it('reads the options that npm keeps for itself (npm_config_*), never the cache folder of npm, and refuses a secret that came that way', () => {
        const flags = parseInitArgs(['--db-name=cli'], { npm_config_yes: 'true', npm_config_dry_run: 'true', npm_config_no_setup: 'true', npm_config_db_host: 'envhost', npm_config_db_name: 'ignored', npm_config_answers: 'a.json', npm_config_cache: '/some/npm-cache', npm_config_modules: 'true', npm_config_tenancy: '', npm_config_registry: 'https://registry.example.com/' });
        expect(flags).toMatchObject({ yes: true, dryRun: true, noSetup: true, force: false, answersFile: 'a.json', preset: { 'db-host': 'envhost', 'db-name': 'cli' } });
        expect(() => parseInitArgs([], { npm_config_db_password: 'abc' })).toThrow('--db-password is refused');
        expect(() => parseInitArgs([], { npm_config_super_admin_password: '' })).not.toThrow();
        expect(() => parseInitArgs([], { 'npm_config_//registry.example.com/:_authtoken': 'abc' })).not.toThrow();
    });

    it('refuses unknown options, words that are not options and values that are missing, all together', () => {
        const run = () => parseInitArgs(['--nope=1', 'word', '--db-host', '--yes=maybe', '--db-port='], {});
        expect(run).toThrow(InitError);
        try { run(); } catch (error) {
            expect((error as InitError).problems).toEqual([
                expect.stringContaining('--nope is not an option of init'), '"word" is not an option (write them as --name=value)',
                '--db-host needs a value (--db-host=...)', '--yes takes no value', '--db-port needs a value (--db-port=...)',
            ]);
        }
        expect(() => parseInitArgs(['--help=true'], {})).not.toThrow();
    });
});

describe('the answers file', () => {
    const write = (content: unknown) => {
        const file = path.join(root, 'answers.json');
        fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
        return file;
    };

    it('reads the example of the repository', () => {
        const example = readAnswersFile(path.resolve(__dirname, '../../automation/specs/init-answers.example.json'));
        expect(example).toMatchObject({ name: 'my-project', modules: ['billing', 'payments', 'notification'], superAdminEmail: 'admin@example.com' });
        expect(validateAnswers(mergeAnswers(defaultAnswers(), example, {}), [...CATALOG, info('notification')])).toEqual([]);
    });

    it('refuses a file that cannot be read, is not JSON, is not an object, has a secret or has unknown keys', () => {
        expect(() => readAnswersFile(path.join(root, 'none.json'))).toThrow('cannot be read');
        expect(() => readAnswersFile(write('{ nope'))).toThrow('is not valid JSON');
        expect(() => readAnswersFile(write('[1]'))).toThrow('must be a JSON object');
        expect(() => readAnswersFile(write('null'))).toThrow('must be a JSON object');
        expect(() => readAnswersFile(write({ db: { host: 'x', password: 'abc' } }))).toThrow('the key "db.password", which looks like a secret');
        expect(() => readAnswersFile(write({ ai: { apiKey: 'abc' } }))).toThrow('"ai.apiKey"');
        expect(() => readAnswersFile(write({ superAdminToken: 'abc' }))).toThrow('"superAdminToken"');
        expect(() => readAnswersFile(write({ name: 'x', colour: 'red' }))).toThrow('keys init does not know: colour');
        expect(readAnswersFile(write({ '$schema': 'x', name: 'ok' }))).toEqual({ '$schema': 'x', name: 'ok' });
    });

    it('the options win over the file, the file over the defaults', () => {
        const answers = mergeAnswers(defaultAnswers(), { name: 'from-file', db: { host: 'filehost', port: 3307 } as any, ai: { provider: 'openai' } as any, modules: ['uploads'] }, {
            'db-host': 'flaghost', 'db-type': 'mysql', 'db-name': 'n', 'db-user': 'u', 'modules': 'queue, mcp', 'tenancy': 'multi', 'payments': 'fake,manual',
            'ai-provider': 'anthropic', 'credits': 'yes', 'credits-pause': '80', 'embeddings': 'ai', 'cache-driver': 'redis', 'file-storage': 's3', 'email-provider': 'smtp',
            'super-admin-email': 'root@example.com', 'description': 'D', 'db-port': '3308', 'name': 'flag-name', 'port': '3372', 'web-url': 'http://localhost:3371/', 'timezone': 'America/Bogota',
        });
        expect(answers).toEqual({
            preset: 'custom', environments: [],
            name: 'flag-name', description: 'D', port: 3372, webUrl: 'http://localhost:3371/', timeZone: 'America/Bogota', db: { type: 'mysql', host: 'flaghost', port: 3308, name: 'n', user: 'u' }, modules: ['queue', 'mcp'], tenancy: 'multi', shape: 'team', customRoles: false, directAdd: false, supportAccess: 'read', trialPaymentMethod: 'end', paypalRenewal: 'manual',
            payments: ['fake', 'manual'], ai: { provider: 'anthropic', model: 'claude-haiku-4-5', credits: true, pausePercent: 80, embeddings: 'ai' },
            cache: 'redis', files: 's3', email: 'smtp', superAdminEmail: 'root@example.com',
        });
        // A model given with the provider is kept; "credits=false" and an unknown provider do not invent a model
        expect(mergeAnswers(defaultAnswers(), {}, { 'ai-provider': 'openai', 'ai-model': 'my-model', 'credits': 'false' }).ai).toMatchObject({ provider: 'openai', model: 'my-model', credits: false });
        expect(mergeAnswers(defaultAnswers(), {}, { 'ai-provider': 'other' }).ai.model).toBe(defaultAnswers().ai.model);
        expect(mergeAnswers(defaultAnswers(), { name: 'only' }, {}).db).toEqual(defaultAnswers().db);
    });
});

describe('validateAnswers and the modules', () => {
    it('accepts the defaults and says what is wrong with each answer', () => {
        expect(validateAnswers(defaultAnswers(), CATALOG)).toEqual([]);
        const bad: any = {
            preset: 'custom', environments: [],
            name: ' ', description: 5, port: 70000, webUrl: 'http://localhost:3001/app', timeZone: 'Costa Rica', db: { type: 'oracle', host: 'bad host', port: 70000, name: 'a-b', user: 'x y' }, modules: ['nope', 'config', 3], tenancy: 'many',
            payments: ['paypal', 'cash'], ai: { provider: 'x', model: 'a b', credits: 'yes', pausePercent: 0, embeddings: 'cloud' }, cache: 'disk', files: 'ftp', email: 'pigeon', superAdminEmail: 'nobody',
        };
        expect(validateAnswers(bad, CATALOG)).toEqual([
            'name must be a text of 1 to 100 characters', 'description must be a text of up to 300 characters',
            'port must be a whole number from 1 to 65535', 'webUrl must be the address of the web, like http://localhost:3001 (http or https, no path)', 'timeZone must be the name of a time zone, like America/Costa_Rica or UTC', 'db.type must be one of mariadb, mysql, postgres, mssql',
            'db.host must be a host name or an address (letters, digits, . - : only)', 'db.port must be a whole number from 1 to 65535',
            'db.name must be 1 to 64 letters, digits, _ or $', 'db.user must be 1 to 80 letters, digits or _ . @ -', 'modules must be a list of module names', 'tenancy must be "single" or "multi"',
            expect.stringContaining('shape must be one of'), 'customRoles must be true or false', 'directAdd must be true or false',
            'supportAccess must be "off", "read" or "write"', 'trialPaymentMethod must be "end" or "start"', 'paypalRenewal must be "manual" or "automatic"', expect.stringContaining('payments must be a list with'), expect.stringContaining('ai.provider must be one of'), 'ai.model must be a model name without spaces',
            'ai.credits must be true or false', 'ai.pausePercent must be a whole number from 1 to 100', 'ai.embeddings must be "local" or "ai"', 'cache must be "memory" or "redis"',
            'files must be "local" or "s3"', expect.stringContaining('email must be one of'), expect.stringContaining('superAdminEmail must be an email address'),
        ]);
        expect(validateAnswers({ ...defaultAnswers(), modules: ['nope', 'config'] }, CATALOG)).toEqual([
            expect.stringContaining('there is no module "nope" (optional modules: queue, webhooks'), 'the module "config" is core: it is always on, do not list it',
        ]);
        expect(validateAnswers({ ...defaultAnswers(), name: 'x'.repeat(101), description: 'x'.repeat(301), ai: { ...defaultAnswers().ai, model: '' }, db: undefined } as any, CATALOG).length).toBeGreaterThan(3);
    });

    it('the email of the administrator follows EMAIL_REGEX (the same rule as the setup), not a rule of its own', () => {
        // The old check of the wizard accepted these; the login would refuse them
        for (const email of ['a..b@example.com', '.ana@example.com', 'ana@example..com']) {
            expect(validateAnswers({ ...defaultAnswers(), superAdminEmail: email }, CATALOG)).toEqual([expect.stringContaining('superAdminEmail must be an email address')]);
        }
        expect(validateAnswers({ ...defaultAnswers(), superAdminEmail: 'ana.b+x@example.com' }, CATALOG)).toEqual([]);
    });

    it('the shape sets the tenancy and its switches; they must agree; custom roles need multi', () => {
        const merged = (preset: Record<string, string>, file: object = {}) => mergeAnswers(defaultAnswers(), file, preset);
        expect(merged({ shape: 'agency' })).toMatchObject({ shape: 'agency', tenancy: 'multi' });
        expect(merged({ tenancy: 'multi' })).toMatchObject({ shape: 'team', tenancy: 'multi' });
        expect(merged({ 'custom-roles': 'true', shape: 'team-solo' })).toMatchObject({ shape: 'team-solo', customRoles: true });
        expect(validateAnswers({ ...defaultAnswers(), shape: 'team' }, CATALOG)).toEqual(['the shape "team" needs tenancy "multi"']);
        expect(validateAnswers({ ...defaultAnswers(), customRoles: true }, CATALOG)).toEqual([expect.stringContaining('customRoles needs tenancy "multi"')]);
        expect(validateAnswers({ ...defaultAnswers(), directAdd: true }, CATALOG)).toEqual([expect.stringContaining('directAdd needs tenancy "multi"')]);
        expect(merged({ 'direct-add': 'true', shape: 'team' })).toMatchObject({ shape: 'team', directAdd: true });
        // Every switch of the shape is a flag the command line takes
        expect(parseInitArgs(['--custom-roles=true', '--direct-add=true', '--support-access=off'], {}).preset)
            .toEqual({ 'custom-roles': 'true', 'direct-add': 'true', 'support-access': 'off' });
        // The support access of the company console: read unless said, one of off, read, write
        expect(defaultAnswers().supportAccess).toBe('read');
        expect(merged({ 'support-access': 'write', shape: 'team' })).toMatchObject({ supportAccess: 'write' });
        expect(validateAnswers({ ...defaultAnswers(), supportAccess: 'root' as any }, CATALOG)).toEqual([expect.stringContaining('supportAccess must be')]);
        // When the card of a free trial is asked (billing): end unless said, one of end, start
        expect(defaultAnswers().trialPaymentMethod).toBe('end');
        expect(merged({ 'trial-payment-method': 'start' })).toMatchObject({ trialPaymentMethod: 'start' });
        expect(validateAnswers({ ...defaultAnswers(), trialPaymentMethod: 'later' as any }, CATALOG)).toEqual([expect.stringContaining('trialPaymentMethod must be')]);
        // How a recurring plan renews with PayPal: manual unless said, one of manual, automatic
        expect(defaultAnswers().paypalRenewal).toBe('manual');
        expect(merged({ 'paypal-renewal': 'automatic' })).toMatchObject({ paypalRenewal: 'automatic' });
        expect(validateAnswers({ ...defaultAnswers(), paypalRenewal: 'daily' as any }, CATALOG)).toEqual([expect.stringContaining('paypalRenewal must be')]);
        expect(shapeSwitches('personal')).toEqual({ SIGNUP_CREATES_ORGANIZATION: false, SEATS: true, SUB_ACCOUNTS: false });
        expect(shapeSwitches('agency')).toEqual({ SIGNUP_CREATES_ORGANIZATION: true, SEATS: true, SUB_ACCOUNTS: true });
    });

    it.each(['personal', 'team', 'team-solo', 'agency'])('the shape "%s", written on the configuration of the repository, has nothing that stops the server', async (shape) => {
        fs.copyFileSync(SAMPLE_CONFIG_FILE, path.join(root, 'tenshi-config.json'));
        const given = { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: 'Made#up#Key4812' } as any;
        expect(await runInit(['--yes', '--force', '--no-setup', `--shape=${shape}`, '--modules=billing,payments', '--payments=stripe'], io({ env: given, catalog: loadModuleCatalog }))).toBe(0);
        const written = config();
        expect([written.TENANCY.MODE, written.TENANCY.SUB_ACCOUNTS, written.MODULES.organizations]).toEqual([shape === 'personal' ? 'single' : 'multi', shape === 'agency', shape !== 'personal']);
        // The same check the start makes: the modules and what they need, the tenancy and its switches
        const result = checkConfig({ env: {} as NodeJS.ProcessEnv, searchDirs: [root] });
        expect(result.file).toBe('tenshi-config.json');
        expect(result.problems).toEqual([]);
    });

    it('tenancy "multi" turns on organizations (and what it needs); single, a shortcut that has it and a catalog without it are handled', () => {
        const multi = { ...defaultAnswers(), tenancy: 'multi' as const, shape: 'team' as const };
        expect(finalModules(multi, CATALOG)).toEqual({ modules: ['organizations'], added: [{ name: 'organizations', because: 'tenancy "multi"' }] });
        // What organizations needs comes with it, and says who asked
        const needy = CATALOG.map(item => item.name === 'organizations' ? { ...item, dependsOn: ['billing'] } : item);
        expect(finalModules(multi, needy)).toEqual({
            modules: ['billing', 'organizations'], added: [{ name: 'organizations', because: 'tenancy "multi"' }, { name: 'billing', because: 'organizations' }],
        });
        // The SaaS shortcut already has it: nothing is said
        const saas = finalModules({ ...multi, preset: 'saas' }, CATALOG);
        expect(saas.modules).toContain('organizations');
        expect(saas.added.map(item => item.name)).not.toContain('organizations');
        // A listed module counts as chosen
        expect(finalModules({ ...multi, modules: ['organizations'] }, CATALOG).added).toEqual([]);
        // Single does not turn it on
        expect(finalModules({ ...defaultAnswers(), modules: [] }, CATALOG).modules).toEqual([]);
        // Without the module in the project the answers are refused with a clear text
        const withoutIt = CATALOG.filter(item => item.name !== 'organizations');
        expect(validateAnswers(multi, withoutIt)).toEqual([expect.stringContaining('tenancy "multi" needs the module "organizations"')]);
        expect(validateAnswers(multi, CATALOG)).toEqual([]);
    });

    it('turns on what a module needs, and says which module asked for it', () => {
        expect(finalModules({ ...defaultAnswers(), modules: ['webhooks'] }, CATALOG)).toEqual({ modules: ['queue', 'webhooks'], added: [{ name: 'queue', because: 'webhooks' }] });
        expect(finalModules({ ...defaultAnswers(), modules: ['payments', 'queue'] }, CATALOG)).toEqual({
            modules: ['billing', 'queue', 'payments'], added: [{ name: 'billing', because: 'payments' }],
        });
        // The payment providers and the credits ask for their modules too
        const withProviders = finalModules({ ...defaultAnswers(), payments: ['fake'], ai: { ...defaultAnswers().ai, credits: true } }, CATALOG);
        expect(withProviders.modules).toEqual(expect.arrayContaining(['payments', 'billing', 'queue', 'credits', 'ai']));
        expect(withProviders.added).toEqual(expect.arrayContaining([{ name: 'ai', because: 'credits' }]));
        // A catalog without those modules does not invent them
        expect(finalModules({ ...defaultAnswers(), payments: ['fake'], ai: { ...defaultAnswers().ai, credits: true } }, CATALOG.filter(item => !['payments', 'credits'].includes(item.name))).modules).toEqual([]);
        // A module that does not exist is for validateAnswers to report; here it is left out
        expect(finalModules({ ...defaultAnswers(), modules: ['ghost'] }, CATALOG).modules).toEqual([]);
    });
});

describe('the files', () => {
    const answers: InitAnswers = {
        ...defaultAnswers(), name: 'Shop', db: { type: 'mysql', host: 'db.example.com', port: 3307, name: 'shop_db', user: 'shop' },
        modules: ['payments', 'embeddings'], payments: ['stripe', 'manual', 'paypal', 'tilopay', 'fake'], tenancy: 'multi',
        ai: { provider: 'openai', model: 'gpt-x', credits: true, pausePercent: 75, embeddings: 'ai' }, cache: 'redis', files: 's3', email: 'smtp', superAdminEmail: 'boss@example.com',
    };

    it('another port or another web changes every address that names it, and the logo of Tenshi never stays', () => {
        const template = {
            ...TEMPLATE,
            COMPANY: { NAME: 'Tenshi', LOGO: 'https://raw.githubusercontent.com/fabian7593/Tenshi-Backend/main/logo.png', BACKEND_HOST: 'http://localhost:3000/', FRONT_END_HOST: 'http://localhost:3001/', LOGIN_URL: 'http://localhost:3001/' },
            SERVER: { ...TEMPLATE.SERVER, PORT: 3000, CORS: { ALLOWED_ORIGINS: ['http://localhost:3001', 'https://admin.example.com'] } },
            PAYMENTS: { ...TEMPLATE.PAYMENTS, RETURN_URL: 'http://localhost:3001/billing/return', CANCEL_URL: 'http://localhost:3001/billing/plans?canceled=1' },
        };
        const moved = buildConfig(template, { ...answers, port: 3372, webUrl: 'http://localhost:3371' }, CATALOG);
        expect(moved.SERVER).toMatchObject({ PORT: 3372, CORS: { ALLOWED_ORIGINS: ['http://localhost:3371', 'https://admin.example.com'] } });
        expect(moved.COMPANY).toMatchObject({ LOGO: '', BACKEND_HOST: 'http://localhost:3372/', FRONT_END_HOST: 'http://localhost:3371/', LOGIN_URL: 'http://localhost:3371/' });
        expect(moved.PAYMENTS).toMatchObject({ RETURN_URL: 'http://localhost:3371/billing/return', CANCEL_URL: 'http://localhost:3371/billing/plans?canceled=1' });
        expect(JSON.stringify(moved)).not.toMatch(/localhost:300[01]/);
        // Not asked: the addresses of the file stay, and so does a logo of the project
        const own = { ...template, COMPANY: { ...template.COMPANY, LOGO: 'https://shop.example.com/logo.png' } };
        expect(buildConfig(own, answers, CATALOG)).toMatchObject({ SERVER: { PORT: 3000 }, COMPANY: { LOGO: 'https://shop.example.com/logo.png', FRONT_END_HOST: 'http://localhost:3001/' } });
        for (const address of ['localhost:3001', 'ftp://a.com', 'http://a.com/app', 'http://user@a.com', 'http://a.com/?x=1', 5, null]) expect(webOrigin(address)).toBeNull();
        expect(webOrigin('https://app.example.com/')).toBe('https://app.example.com');
    });

    it('the time zone is the clock of every date, also in a project without billing', () => {
        const withoutBilling = { ...answers, modules: [], payments: [], timeZone: 'America/Costa_Rica' };
        expect(buildConfig(TEMPLATE, withoutBilling, CATALOG).PLANS).toEqual({ TIMEZONE: 'America/Costa_Rica' });
        expect(buildConfig(TEMPLATE, { ...withoutBilling, timeZone: null }, CATALOG).PLANS).toBeUndefined();
        expect(buildConfig(TEMPLATE, { ...withoutBilling, modules: ['billing'] }, CATALOG).PLANS).toMatchObject({ TIMEZONE: 'America/Costa_Rica' });
    });

    it('buildConfig writes the answers, one switch per optional module, and no secret', () => {
        const built = buildConfig(TEMPLATE, answers, CATALOG);
        expect(built).toMatchObject({
            COMPANY: { NAME: 'Shop' }, DB: { TYPE: 'mysql', HOST: 'db.example.com', PORT: 3307, NAME: 'shop_db', USER: 'shop', PASSWORD: '' },
            SUPER_ADMIN: { USER_EMAIL: 'boss@example.com', PASSWORD: '' }, TENANCY: { MODE: 'multi' },
            AI: { PROVIDER: 'openai', MODEL: 'gpt-x', CREDITS: { PAUSE_AT_PERCENT: 75 } }, EMBEDDINGS: { PROVIDER: 'ai' },
            CACHE: { DRIVER: 'redis' }, FILE_STORAGE: { PROVIDER: 's3' }, EMAIL: { PROVIDER: 'smtp' },
            PAYMENTS: { DEFAULT_PROVIDER: 'fake', PROVIDERS: { FAKE: { ENABLED: true, WEBHOOK_SECRET: '' }, STRIPE: { ENABLED: true }, MANUAL: { ENABLED: true }, PAYPAL: { ENABLED: true }, TILOPAY: { ENABLED: true } } },
        });
        // Only what is on is written, and a module that is on by default and was not chosen (false); webhooks, uploads and mcp are off by default
        expect(built.MODULES).toEqual({ queue: true, billing: true, payments: true, ai: true, credits: true, embeddings: true, organizations: true });
        for (const secret of SECRET_CONFIG_PATHS) {
            const value = secret.split('.').reduce((current: any, key) => current?.[key], built);
            expect(value === undefined || value === '').toBe(true);
        }
        // The template is not changed, and keys it did not have are not invented for the secrets
        expect(TEMPLATE.SERVER.SECRET_API_KEY).toBe('dev-only-key');
        expect(built.MCP).toBeUndefined();
        // A project without the module ai or the credits keeps its AI section as it was; no payments: PAYMENTS untouched; the first provider is the default
        const small = buildConfig(TEMPLATE, { ...defaultAnswers(), modules: [], payments: [] }, CATALOG);
        expect(small.AI).toBeUndefined();
        expect(small.EMBEDDINGS).toBeUndefined();
        // No payments module: the section is not written at all (the framework has its defaults); the core stays
        expect(small.PAYMENTS).toBeUndefined();
        expect(small).toMatchObject({ COMPANY: { NAME: 'my-project' }, DB: { NAME: 'tenshi' }, JWT: expect.any(Object), TWO_FACTOR: expect.any(Object) });
        expect(buildConfig(TEMPLATE, { ...answers, payments: ['manual', 'stripe'] }, CATALOG).PAYMENTS.DEFAULT_PROVIDER).toBe('manual');
        expect(buildConfig(TEMPLATE, { ...answers, payments: [], modules: ['payments'] }, CATALOG).PAYMENTS.DEFAULT_PROVIDER).toBe('fake');
        // Without the credits nobody answers when to pause them: what the section says stays
        expect(buildConfig(TEMPLATE, { ...answers, ai: { ...answers.ai, credits: false } }, CATALOG).AI.CREDITS.PAUSE_AT_PERCENT).not.toBe(75);
        expect(buildConfig({}, answers, CATALOG).DB).toMatchObject({ HOST: 'db.example.com' });
        expect(buildConfig({ DB: 'x' }, answers, CATALOG).DB).toMatchObject({ HOST: 'db.example.com' });
    });

    it('buildEnvEntries makes random keys, and CHANGE_ME where a provider needs a key nobody typed', () => {
        let count = 0;
        const entries = buildEnvEntries(answers, { dbPassword: '', superAdminPassword: ADMIN_SECRET }, CATALOG, () => `r${++count}`);
        const byName = Object.fromEntries(entries.map(entry => [entry.name, entry]));
        expect(byName.TENSHI_DB_PASSWORD).toMatchObject({ value: PLACEHOLDER, provided: false });
        expect(byName.TENSHI_SUPER_ADMIN_PASSWORD).toMatchObject({ value: ADMIN_SECRET, provided: true });
        expect(byName.TENSHI_JWT_MAIN_SECRET.value).toMatch(/^r\d+$/);
        expect(new Set(['TENSHI_SECRET_API_KEY', 'TENSHI_JWT_MAIN_SECRET', 'TENSHI_JWT_REFRESH_SECRET', 'TENSHI_JWT_FORGOT_SECRET', 'TENSHI_JWT_REGISTER_SECRET'].map(name => byName[name].value)).size).toBe(5);
        for (const name of [
            'TENSHI_PAYMENTS_STRIPE_SECRET_KEY', 'TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET', 'TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET', 'TENSHI_PAYMENTS_TILOPAY_API_KEY',
            'TENSHI_AI_OPENAI_API_KEY', 'TENSHI_EMAIL_AUTH_USER', 'TENSHI_EMAIL_AUTH_PASSWORD', 'TENSHI_AWS_BUCKET_NAME', 'TENSHI_AWS_SECRET_ACCESS_KEY', 'TENSHI_REDIS_URL',
        ]) {
            expect(byName[name]).toMatchObject({ value: PLACEHOLDER, provided: false });
        }
        expect(byName.TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET.value).toMatch(/^r\d+$/);
        expect(byName.TENSHI_UPLOADS_SIGNING_SECRET).toBeUndefined();
        expect(byName.TENSHI_MCP_ENCRYPTION_KEY).toBeUndefined();
        const simple = buildEnvEntries({ ...defaultAnswers(), modules: ['mcp', 'uploads', 'webhooks'], ai: { ...defaultAnswers().ai }, email: 'resend' }, { dbPassword: SECRET, superAdminPassword: '' }, CATALOG, () => 'k');
        expect(simple.map(entry => entry.name)).toEqual(expect.arrayContaining(['TENSHI_MCP_ENCRYPTION_KEY', 'TENSHI_UPLOADS_SIGNING_SECRET', 'TENSHI_WEBHOOKS_ENCRYPTION_KEY', 'TENSHI_EMAIL_RESEND_API_KEY']));
        expect(simple.find(entry => entry.name === 'TENSHI_DB_PASSWORD')).toMatchObject({ value: SECRET, provided: true });
        // ollama and the log email need no key
        expect(buildEnvEntries(defaultAnswers(), { dbPassword: '', superAdminPassword: '' }, CATALOG, randomKey).filter(entry => entry.value === PLACEHOLDER).map(entry => entry.name))
            .toEqual(['TENSHI_DB_PASSWORD', 'TENSHI_SUPER_ADMIN_PASSWORD']);
        expect(randomKey()).toMatch(/^[0-9a-f]{64}$/);
    });

    it('formatEnv and mergeEnv: a new file, a file that has some variables, and --force replacing what is provided', () => {
        const entries = buildEnvEntries(defaultAnswers(), { dbPassword: 'with space "q"', superAdminPassword: '' }, CATALOG, () => 'key');
        const text = formatEnv(entries);
        expect(text.startsWith('# Written by npm run tenshi init')).toBe(true);
        expect(parseEnvText(text).TENSHI_DB_PASSWORD).toBe('with space "q"');
        expect(parseEnvText(text).TENSHI_JWT_MAIN_SECRET).toBe('key');

        const existing = '# mine\nTENSHI_DB_PASSWORD=old\nCUSTOM=1\n';
        const kept = mergeEnv(existing, entries, false);
        expect(kept.skipped).toEqual(['TENSHI_DB_PASSWORD']);
        expect(kept.replaced).toEqual([]);
        expect(kept.text.startsWith('# mine\nTENSHI_DB_PASSWORD=old\nCUSTOM=1\n')).toBe(true);
        expect(kept.added).toContain('TENSHI_JWT_MAIN_SECRET');
        expect(parseEnvText(kept.text).CUSTOM).toBe('1');
        const replaced = mergeEnv(existing, entries, true);
        expect(replaced.replaced).toEqual(['TENSHI_DB_PASSWORD']);
        expect(parseEnvText(replaced.text).TENSHI_DB_PASSWORD).toBe('with space "q"');
        expect(replaced.text).not.toContain('=old');
        // The same password again is not a change; a file with no end of line and an empty file are fine
        expect(mergeEnv(`TENSHI_DB_PASSWORD=${SECRET}`, buildEnvEntries(defaultAnswers(), { dbPassword: SECRET, superAdminPassword: '' }, CATALOG, () => 'k'), true).replaced).toEqual([]);
        expect(mergeEnv('', entries, false).added).toHaveLength(entries.length);
        expect(mergeEnv('A=1', [], false).text).toBe('A=1\n');
    });
});

describe('runInit without questions', () => {
    const args = ['--yes', '--force', '--db-host=db.example.com', '--db-name=shop_db', '--modules=webhooks,payments', '--payments=fake', '--tenancy=multi', '--super-admin-email=boss@example.com'];

    it('writes the config and the .env, turns on the modules that are needed, runs setup, and prints no secret', async () => {
        const lines: string[] = [];
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'tenshijs', version: '1.1.0', description: 'old' }));
        const code = await runInit(args, io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }, lines));
        expect(code).toBe(0);
        expect(config()).toMatchObject({ DB: { HOST: 'db.example.com', NAME: 'shop_db', PASSWORD: '' }, TENANCY: { MODE: 'multi' }, SUPER_ADMIN: { USER_EMAIL: 'boss@example.com', PASSWORD: '' } });
        expect(config().MODULES).toEqual({ queue: true, webhooks: true, billing: true, payments: true, organizations: true });
        expect(read('tenshi-config.json')).not.toContain(SECRET);
        expect(env()).toMatchObject({ TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET });
        expect(env().TENSHI_JWT_MAIN_SECRET).toBe('random-2');
        expect(setups).toEqual([{ root, yes: true }]);
        const out = lines.join('\n');
        expect(out).not.toContain(SECRET);
        expect(out).not.toContain(ADMIN_SECRET);
        expect(out).toContain('billing was turned on because payments needs it');
        expect(out).toContain('organizations was turned on because tenancy "multi" needs it');
        expect(out).toContain('queue');
        expect(out).toContain('Next steps');
        expect(out).not.toContain('Open .env');
        expect(JSON.parse(read('package.json'))).toMatchObject({ name: 'my-project', description: 'A project made with Tenshi' });
        expect(files()).toEqual(['.env', 'package.json', 'tenshi-config.json', 'tenshi-config.json.bak-20261129103005']);
        expect(read('tenshi-config.json.bak-20261129103005')).toContain('dev-only-key');
    });

    it('is idempotent: the same answers again change nothing, with or without --force', async () => {
        await runInit(args, io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }));
        const [configBefore, envBefore] = [read('tenshi-config.json'), read('.env')];
        const filesBefore = files();
        const lines: string[] = [];
        expect(await runInit(args.filter(arg => arg !== '--force'), io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }, lines))).toBe(0);
        expect(read('tenshi-config.json')).toBe(configBefore);
        expect(read('.env')).toBe(envBefore);
        expect(files()).toEqual(filesBefore);
        expect(lines.join('\n')).toContain('already as these answers say');
        expect(lines.join('\n')).toContain('.env already has every variable');
        await runInit(args, io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }));
        expect(files()).toEqual(filesBefore);
    });

    it('does not replace a config that is different without --force, and with --force it keeps a backup', async () => {
        const before = read('tenshi-config.json');
        const lines: string[] = [];
        await expect(runInit(args.filter(arg => arg !== '--force'), io({}, lines))).rejects.toThrow('already exists and is different');
        expect(read('tenshi-config.json')).toBe(before);
        expect(files()).toEqual(['tenshi-config.json']);
        expect(setups).toEqual([]);
        await runInit(args, io());
        expect(read('tenshi-config.json.bak-20261129103005')).toBe(before);
        expect(read('tenshi-config.json')).not.toBe(before);
    });

    it('does not run setup while a password still says CHANGE_ME, and says what to write', async () => {
        const lines: string[] = [];
        expect(await runInit(args, io({}, lines))).toBe(0);
        expect(env()).toMatchObject({ TENSHI_DB_PASSWORD: PLACEHOLDER, TENSHI_SUPER_ADMIN_PASSWORD: PLACEHOLDER });
        expect(setups).toEqual([]);
        const out = lines.join('\n');
        expect(out).toContain('Setup was not run: TENSHI_DB_PASSWORD and TENSHI_SUPER_ADMIN_PASSWORD still say CHANGE_ME');
        expect(out).toContain('Open .env and write the values that say CHANGE_ME');
        expect(out).toContain('npm run setup           creates the database');
    });

    it('--no-setup, a failing setup and --dry-run', async () => {
        const quiet: string[] = [];
        await runInit([...args, '--no-setup'], io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }, quiet));
        expect(setups).toEqual([]);
        expect(quiet.join('\n')).toContain('Setup was not run (--no-setup)');

        const failing: string[] = [];
        const code = await runInit(args, io({ env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any, runSetup: () => 3 }, failing));
        expect(code).toBe(3);
        expect(failing.join('\n')).toContain('Setup failed');
        expect(failing.join('\n')).not.toContain('Next steps');

        fs.rmSync(path.join(root, '.env'));
        const before = files();
        const dry: string[] = [];
        expect(await runInit([...args, '--dry-run'], io({}, dry))).toBe(0);
        expect(files()).toEqual(before);
        expect(dry.join('\n')).toContain('Dry run: tenshi-config.json would stay as it is, .env would be created. Nothing was written.');
        const dryAgain: string[] = [];
        await runInit([...args, '--dry-run'], io({}, dryAgain));
        expect(files()).toEqual(before);
        fs.writeFileSync(path.join(root, '.env'), 'ONLY=1\n');
        const dryOld: string[] = [];
        await runInit([...args, '--dry-run'], io({}, dryOld));
        expect(dryOld.join('\n')).toContain('.env would get new variables');
        expect(read('.env')).toBe('ONLY=1\n');
    });

    it('adds the variables an .env lacks, leaves the ones it has and says which provided value it did not replace', async () => {
        await runInit(args, io());
        fs.writeFileSync(path.join(root, '.env'), `# mine\nTENSHI_DB_PASSWORD=${SECRET}\nOTHER=1\n`);
        const lines: string[] = [];
        await runInit(args.filter(arg => arg !== '--force'), io({ env: { TENSHI_DB_PASSWORD: 'another-made-up-one' } as any }, lines));
        expect(env().TENSHI_DB_PASSWORD).toBe(SECRET);
        expect(env().OTHER).toBe('1');
        expect(env().TENSHI_JWT_MAIN_SECRET).toBeDefined();
        expect(lines.join('\n')).toContain('Left as they are in .env (use --force to replace them): TENSHI_DB_PASSWORD');
        expect(read('.env').startsWith('# mine\n')).toBe(true);
        expect(files().filter(name => name.startsWith('.env.bak'))).toEqual([]);
        // --force replaces what is provided and keeps a backup of the file
        await runInit(args, io({ env: { TENSHI_DB_PASSWORD: 'another-made-up-one' } as any }, lines));
        expect(env().TENSHI_DB_PASSWORD).toBe('another-made-up-one');
        expect(files().filter(name => name.startsWith('.env.bak'))).toHaveLength(1);
        expect(lines.join('\n')).toContain('TENSHI_DB_PASSWORD replaced (a backup was kept)');
    });

    it('reads the answers file, the options win, and package.json that is not the framework is left alone', async () => {
        fs.writeFileSync(path.join(root, 'answers.json'), JSON.stringify({ name: 'From File', db: { name: 'file_db', host: 'file.example.com' }, modules: ['uploads'], email: 'log' }));
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mine', description: 'mine' }));
        await runInit(['--yes', '--force', `--answers=${path.join(root, 'answers.json')}`, '--db-name=flag_db', '--no-setup'], io());
        expect(config()).toMatchObject({ COMPANY: { NAME: 'From File' }, DB: { HOST: 'file.example.com', NAME: 'flag_db' } });
        expect(config().MODULES.uploads).toBe(true);
        expect(JSON.parse(read('package.json'))).toEqual({ name: 'mine', description: 'mine' });
        expect(env().TENSHI_UPLOADS_SIGNING_SECRET).toBeDefined();
    });

    it('refuses wrong answers, a folder with no config, a secret option and a missing terminal', async () => {
        await expect(runInit(['--yes', '--tenancy=many', '--db-port=abc'], io())).rejects.toThrow('2 problems');
        await expect(runInit(['--yes', '--tenancy=many'], io())).rejects.toThrow('tenancy must be');
        await expect(runInit(['--yes', '--db-password=x'], io())).rejects.toThrow('is refused');
        await expect(runInit([], io())).rejects.toThrow('There is no terminal to ask the questions in');
        fs.rmSync(path.join(root, 'tenshi-config.json'));
        await expect(runInit(['--yes'], io())).rejects.toThrow('does not exist: run init in the folder of a Tenshi project');
        const lines: string[] = [];
        expect(await runInit(['--help'], io({}, lines))).toBe(0);
        expect(lines).toEqual([INIT_HELP]);
        expect(INIT_HELP).toContain('NO OPTION TAKES A SECRET');
    });

    it('weird names make a valid package name', async () => {
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'tenshijs' }));
        await runInit(['--yes', '--force', '--no-setup', '--name=  ***  '], io());
        expect(JSON.parse(read('package.json')).name).toBe('my-project');
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'tenshijs' }));
        await runInit(['--yes', '--force', '--no-setup', '--name=My Shop & Co.'], io());
        expect(JSON.parse(read('package.json')).name).toBe('my-shop-co');
    });
});

describe('runInit with questions (simulated input)', () => {
    /** A prompter that reads [lines] and writes to [output]. */
    function prompterFor(lines: string[]) {
        const input = new PassThrough();
        const output = new PassThrough();
        let written = '';
        output.on('data', chunk => { written += chunk.toString(); });
        const prompter = createPrompter(input, output);
        input.write(`${lines.join('\n')}\n`);
        input.end();
        return { prompter, text: () => written };
    }

    it('asks step by step, hides the passwords, and writes what was answered', async () => {
        const { prompter, text } = prompterFor([
            '',                                            // the shortcut: choose one by one (custom)
            'Shop', 'An online shop', 'America/Costa_Rica', // identity and the clock of the dates
            '2', 'db.example.com', '3307', 'shop_db', 'shop', SECRET,   // database + hidden password
            'webhooks, payments, ai',                      // modules (webhooks needs queue, payments needs billing)
            '2', 'y', 'n', '2',                            // the shape: team (tenancy multi), custom roles, no direct add, support access write
            '',                                            // billing: when the card of a trial is asked (end, the default)
            'fake, 2',                                    // payment providers
            '', '', 'y', '85',                             // ai: provider (ollama), model, credits, pause
            '2', '2', '2',                                 // cache redis, files s3, email smtp
            'local, prod',                                 // environments
            'boss@example.com', ADMIN_SECRET,              // administrator
            'y',                                           // replace the config
        ]);
        const logs: string[] = [];
        const code = await runInit([], io({ prompter }, logs));
        prompter.close();
        expect(code).toBe(0);
        expect(config()).toMatchObject({
            COMPANY: { NAME: 'Shop' }, DB: { TYPE: 'mysql', HOST: 'db.example.com', PORT: 3307, NAME: 'shop_db', USER: 'shop' },
            TENANCY: { MODE: 'multi', SIGNUP_CREATES_ORGANIZATION: true, SEATS: true, SUB_ACCOUNTS: false, ORG_CUSTOM_ROLES: true, SUPPORT_ACCESS: 'write' },
            AI: { PROVIDER: 'ollama', CREDITS: { PAUSE_AT_PERCENT: 85 } }, CACHE: { DRIVER: 'redis' }, FILE_STORAGE: { PROVIDER: 's3' }, EMAIL: { PROVIDER: 'smtp' },
            PAYMENTS: { PROVIDERS: { FAKE: { ENABLED: true }, MANUAL: { ENABLED: true }, STRIPE: { ENABLED: false } } },
        });
        expect(config().MODULES).toMatchObject({ queue: true, webhooks: true, billing: true, payments: true, ai: true, credits: true });
        expect(env()).toMatchObject({ TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET });
        // What the person saw: the recommendations and the dependencies, never the passwords
        const shown = `${text()}\n${logs.join('\n')}`;
        expect(shown).toContain('With no reason to choose another one, take MariaDB');
        expect(shown).toContain('queue is turned on too: webhooks needs it.');
        expect(shown).toContain('billing is turned on too: payments needs it.');
        expect(shown).toContain('(hidden)');
        expect(shown).not.toContain(SECRET);
        expect(shown).not.toContain(ADMIN_SECRET);
        expect(setups).toHaveLength(1);
    });

    it('takes the secrets from the environment without asking, keeps the defaults on Enter and leaves the config alone on "no"', async () => {
        const before = read('tenshi-config.json');
        const { prompter, text } = prompterFor([...Array(16).fill(''), 'n']);
        await expect(runInit([], io({ prompter, env: { TENSHI_DB_PASSWORD: SECRET, TENSHI_SUPER_ADMIN_PASSWORD: ADMIN_SECRET } as any }))).rejects.toThrow('already exists and is different');
        prompter.close();
        expect(read('tenshi-config.json')).toBe(before);
        expect(text()).not.toContain('Database password');
        expect(text()).not.toContain('Password of the super administrator');
        expect(text()).not.toContain(SECRET);
    });

    it('askAnswers asks about embeddings and the model only when the modules are on, and the model of the provider is the default', async () => {
        const { prompter, text } = prompterFor([
            ...Array(10).fill(''), 'ai, embeddings', '', '2', 'gpt-4o-mini', 'n', '2', '', '', '', '', 'a@example.com', '',
        ]);
        const asked = await askAnswers(prompter, { ...defaultAnswers(), ai: { ...defaultAnswers().ai, provider: 'ollama' } }, CATALOG, {});
        prompter.close();
        expect(asked.answers.ai).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini', credits: false, embeddings: 'ai' });
        expect(text()).toContain('SENDS every text to your AI provider');
        expect(asked.secrets).toEqual({ dbPassword: '', superAdminPassword: '' });
        // A project without AI is not asked about it
        const quiet = prompterFor([...Array(10).fill(''), 'none', '', '', '', '', '', 'a@example.com', '']);
        const plain = await askAnswers(quiet.prompter, defaultAnswers(), CATALOG, {});
        quiet.prompter.close();
        expect(plain.answers.modules).toEqual([]);
        expect(quiet.text()).not.toContain('AI provider');
        expect(quiet.text()).not.toContain('Payment providers');
    });
});

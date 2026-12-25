import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { normalizeConfig } from '@TenshiJS/config/ConfigManager';
import {
    ENVIRONMENT_CHOICES, InitAnswers, PRESETS, PRESET_NAMES, askAnswers, buildConfig, buildEnvEntries, defaultAnswers, effectivePayments, environmentConfig,
    finalModules, mergeAnswers, parseInitArgs, presetModules, runInit, validateAnswers, INIT_HELP, PLACEHOLDER,
} from '../../automation/Init';
import { loadModuleCatalog, ModuleInfo } from '../../automation/ModuleCatalog';
import { createPrompter } from '../../automation/Prompter';
import { COMMANDS, HELP } from '../../automation/Tenshi';

/*
    The shortcuts of the installer (Basic, SaaS, SaaS with AI, one by one), the small configuration it writes (the core and what
    was chosen, the rest with the defaults of the framework), the OpenAPI document that is never public, and the files of the
    environments. It runs against the real modules and the real tenshi-config.json of the repository, in a temporary folder.
*/

const ROOT = path.resolve(__dirname, '../..');
const TEMPLATE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));
const SECTIONS_OF_OPTIONAL_MODULES = ['AI', 'EMBEDDINGS', 'MATCHER', 'VECTOR', 'OAUTH', 'WEBHOOKS', 'MCP', 'PREFERENCES', 'PLANS', 'PAYMENTS', 'CREDITS', 'UPLOADS', 'OPENAPI', 'UDC', 'QUEUE'];

let catalog: ModuleInfo[];
let root: string;
const lines: string[] = [];
const log = (line: string) => { lines.push(line); };
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const answersFor = (preset: InitAnswers['preset'], extra: Partial<InitAnswers> = {}): InitAnswers => ({ ...defaultAnswers(), preset, ...extra });
const io = (overrides: Record<string, unknown> = {}) => ({
    root, log, env: {} as NodeJS.ProcessEnv, catalog: async () => catalog, prompter: null, runSetup: () => 0, random: () => 'random-key',
    now: () => new Date(2026, 10, 30, 9, 0, 0), ...overrides,
});

beforeAll(async () => {
    loadAppModules();
    catalog = await loadModuleCatalog();
});
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-presets-'));
    fs.writeFileSync(path.join(root, 'tenshi-config.json'), `${JSON.stringify(TEMPLATE, null, 4)}\n`);
    lines.length = 0;
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the shortcuts', () => {
    it('Basic, SaaS and SaaS with AI turn on what the brief says, and Choose one by one turns on nothing', () => {
        expect(PRESET_NAMES).toEqual(['basic', 'saas', 'saas-ai', 'custom']);
        expect(presetModules('basic')).toEqual(['email', 'notification', 'preferences', 'openapi']);
        expect(presetModules('saas')).toEqual(['email', 'notification', 'preferences', 'openapi', 'billing', 'payments', 'organizations']);
        expect(presetModules('saas-ai')).toEqual(expect.arrayContaining(['billing', 'payments', 'organizations', 'ai', 'credits', 'prompts', 'rag', 'uploads']));
        expect(presetModules('custom')).toEqual([]);
        expect(presetModules('nothing' as any)).toEqual([]);
        // Every module of a shortcut exists, and each shortcut says what it brings
        const names = new Set(catalog.map(info => info.name));
        for (const name of PRESET_NAMES) {
            expect(PRESETS[name].modules.filter(module => !names.has(module))).toEqual([]);
            expect(PRESETS[name].text.length).toBeGreaterThan(20);
        }
    });

    it('what each shortcut needs is turned on too, and the core is never listed', () => {
        const basic = finalModules(answersFor('basic'), catalog);
        expect(basic.modules).toEqual(['email', 'notification', 'preferences', 'openapi']);
        expect(basic.added).toEqual([]);
        const saas = finalModules(answersFor('saas'), catalog);
        expect(saas.modules).toEqual(expect.arrayContaining(['billing', 'queue', 'payments', 'organizations']));
        expect(saas.added).toEqual([{ name: 'queue', because: 'payments' }]);
        const saasAi = finalModules(answersFor('saas-ai'), catalog);
        expect(saasAi.modules).toEqual(expect.arrayContaining(['ai', 'credits', 'prompts', 'rag']));
        // The modules the person lists are added to the shortcut
        expect(finalModules(answersFor('basic', { modules: ['webhooks'] }), catalog).modules).toEqual(expect.arrayContaining(['email', 'webhooks', 'queue']));
        // Payments: a shortcut with payments starts with the fake provider (no account needed)
        expect(effectivePayments(answersFor('saas'))).toEqual(['fake']);
        expect(effectivePayments(answersFor('saas', { payments: ['stripe'] }))).toEqual(['stripe']);
        expect(effectivePayments(answersFor('basic'))).toEqual([]);
        expect(effectivePayments(answersFor('custom'))).toEqual([]);
    });

    it('2.2: the AI knows what the product does, when it has no companies to say it, and the emails link to its web', () => {
        const single = buildConfig(TEMPLATE, answersFor('saas-ai', { description: 'Study cards with AI', webUrl: 'http://localhost:4001' }), catalog);
        expect(single.AI.RULES.DEFAULTS.BUSINESS).toBe('Study cards with AI');
        expect(single.COMPANY.LANDING_PAGE).toBe('http://localhost:4001/');
        // The description nobody wrote says nothing of the business; with companies, each one writes its own
        expect(buildConfig(TEMPLATE, answersFor('saas-ai'), catalog).AI.RULES?.DEFAULTS?.BUSINESS ?? '').toBe('');
        const multi = buildConfig(TEMPLATE, answersFor('saas-ai', { description: 'Study cards with AI', tenancy: 'multi' }), catalog);
        expect(multi.AI.RULES?.DEFAULTS?.BUSINESS ?? '').toBe('');
        // The link to a site that is already there stays
        const own = { ...TEMPLATE, COMPANY: { ...TEMPLATE.COMPANY, LANDING_PAGE: 'https://www.my-site.test/start' } };
        expect(buildConfig(own, answersFor('basic', { webUrl: 'http://localhost:4001' }), catalog).COMPANY.LANDING_PAGE).toBe('https://www.my-site.test/start');
    });

    it('--preset and --environments are options, and the answers are validated', () => {
        expect(parseInitArgs(['--yes', '--preset=saas', '--environments=local,prod'], {}).preset).toEqual({ preset: 'saas', environments: 'local,prod' });
        const answers = mergeAnswers(defaultAnswers(), {}, { preset: 'saas-ai', environments: 'dev, staging' });
        expect(answers).toMatchObject({ preset: 'saas-ai', environments: ['dev', 'staging'] });
        expect(validateAnswers(answers, catalog)).toEqual([]);
        expect(validateAnswers({ ...answers, preset: 'huge' as any }, catalog)).toEqual(['preset must be one of basic, saas, saas-ai, custom']);
        const badEnvironments = 'environments must be a list of different lower case words (local, dev, staging, prod...)';
        expect(validateAnswers({ ...answers, environments: ['Prod'] }, catalog)).toEqual([badEnvironments]);
        expect(validateAnswers({ ...answers, environments: ['a', 'a'] }, catalog)).toEqual([badEnvironments]);
        expect(validateAnswers({ ...answers, environments: '../x' as any }, catalog)).toEqual([badEnvironments]);
        expect(INIT_HELP).toContain('--preset=basic|saas|saas-ai|custom');
        expect(INIT_HELP).toContain('--environments=');
        expect(ENVIRONMENT_CHOICES.map(choice => choice.name)).toEqual(['local', 'dev', 'staging', 'prod']);
    });
});

describe('the small configuration', () => {
    it('Basic: the core and five modules; every section of the others is left out and the framework fills it', () => {
        const built = buildConfig(TEMPLATE, answersFor('basic'), catalog);
        for (const section of SECTIONS_OF_OPTIONAL_MODULES.filter(section => section !== 'OPENAPI' && section !== 'PREFERENCES')) expect(built[section]).toBeUndefined();
        expect(built.CACHE).toBeUndefined();
        expect(built.FILE_STORAGE).toBeUndefined();
        expect(Object.keys(built)).toEqual(expect.arrayContaining(['COMPANY', 'SERVER', 'SUPER_ADMIN', 'DB', 'HTTP_REQUEST', 'JWT', 'EMAIL', 'TWO_FACTOR', 'AUDIT', 'ROLES', 'SESSIONS', 'TENANCY', 'PRIVACY', 'MODULES']));
        expect(JSON.stringify(built).length).toBeLessThan(JSON.stringify(TEMPLATE).length * 0.6);
        // MODULES has what is on, and a false for what is on by default and was not chosen (organizations, cache, document...)
        expect(built.MODULES).toMatchObject({ email: true, notification: true, openapi: true, organizations: false, billing: false, cache: false, document: false, queue: false, uploads: false });
        expect(built.MODULES.payments).toBeUndefined();
        expect(built.MODULES.ai).toBeUndefined();
        // The OpenAPI document: protected in production, and there is no way to make it public
        expect(built.OPENAPI.PRODUCTION).toBe('protected');
        expect(normalizeConfig({ OPENAPI: { PRODUCTION: 'public' } }).OPENAPI.PRODUCTION).toBe('off');
        // The file is valid: the defaults fill what it leaves out, and the modules agree with each other
        const config = normalizeConfig(JSON.parse(JSON.stringify(built)));
        expect(config.PAYMENTS.PROVIDERS).toBeDefined();
        expect(config.AI.PROVIDER).toBeDefined();
        expect(moduleRegistry.problems(config)).toEqual([]);
        expect(moduleRegistry.warnings(config)).toEqual([]);
    });

    it('SaaS: billing, payments with the fake provider, organizations, and single or multi is still a question', () => {
        const single = buildConfig(TEMPLATE, answersFor('saas'), catalog);
        expect(single.MODULES).toMatchObject({ email: true, billing: true, payments: true, organizations: true, queue: true });
        expect(single.MODULES.ai).toBeUndefined();
        expect(single.PAYMENTS.PROVIDERS.FAKE.ENABLED).toBe(true);
        expect(single.PAYMENTS.DEFAULT_PROVIDER).toBe('fake');
        expect(single.PLANS).toBeDefined();
        expect(single.AI).toBeUndefined();
        expect(single.TENANCY.MODE).toBe('single');
        expect(buildConfig(TEMPLATE, answersFor('saas', { tenancy: 'multi' }), catalog).TENANCY.MODE).toBe('multi');
        expect(moduleRegistry.problems(normalizeConfig(JSON.parse(JSON.stringify(single))))).toEqual([]);
    });

    it('SaaS with AI: ai, credits, prompts and rag, with their sections', () => {
        const built = buildConfig(TEMPLATE, answersFor('saas-ai'), catalog);
        expect(built.MODULES).toMatchObject({ ai: true, credits: true, prompts: true, rag: true, billing: true, payments: true });
        expect(built.MODULES.embeddings).toBeUndefined();
        expect(built.AI).toMatchObject({ PROVIDER: 'ollama' });
        expect(built.CREDITS).toBeDefined();
        expect(built.EMBEDDINGS).toBeUndefined();
        expect(moduleRegistry.problems(normalizeConfig(JSON.parse(JSON.stringify(built))))).toEqual([]);
    });

    it('a project that chose redis or s3 keeps those sections even without the module', () => {
        const built = buildConfig(TEMPLATE, answersFor('basic', { cache: 'redis', files: 's3' }), catalog);
        expect(built.CACHE.DRIVER).toBe('redis');
        expect(built.FILE_STORAGE.PROVIDER).toBe('s3');
        const withModules = buildConfig(TEMPLATE, answersFor('custom', { modules: ['cache', 'document'] }), catalog);
        expect(withModules.CACHE.DRIVER).toBe('memory');
        expect(withModules.FILE_STORAGE.PROVIDER).toBe('local');
    });

    it('the keys of the providers a shortcut needs are in the .env, not in the file', () => {
        const entries = buildEnvEntries(answersFor('saas'), { dbPassword: '', superAdminPassword: '' }, catalog, () => 'k');
        expect(entries.map(entry => entry.name)).toContain('TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET');
        expect(entries.filter(entry => entry.value === PLACEHOLDER).map(entry => entry.name)).toEqual(['TENSHI_DB_PASSWORD', 'TENSHI_SUPER_ADMIN_PASSWORD']);
        expect(JSON.stringify(buildConfig(TEMPLATE, answersFor('saas'), catalog))).not.toMatch(/dev-only|DevOnly/);
    });
});

describe('the configuration of each environment', () => {
    it('local and dev debug and are the development setup; staging and prod never debug and never synchronize', () => {
        const base = buildConfig(TEMPLATE, answersFor('basic'), catalog);
        base.DB.SYNCHRONIZE = true;
        expect(environmentConfig(base, 'local').SERVER.IS_DEBUGGING).toBe(true);
        expect(environmentConfig(base, 'dev')).toMatchObject({ SERVER: { IS_DEBUGGING: true }, DB: { SYNCHRONIZE: true } });
        expect(environmentConfig(base, 'staging')).toMatchObject({ SERVER: { IS_DEBUGGING: false }, DB: { SYNCHRONIZE: false } });
        const prod = environmentConfig(base, 'prod');
        expect(prod).toMatchObject({ SERVER: { IS_DEBUGGING: false }, DB: { SYNCHRONIZE: false }, OPENAPI: { PRODUCTION: 'protected' } });
        expect(base.SERVER.IS_DEBUGGING).toBe(TEMPLATE.SERVER.IS_DEBUGGING);
        expect(JSON.stringify(prod)).not.toMatch(/dev-only|DevOnly/);
    });

    it('runInit writes one file per environment, never replaces a different one without --force, and prints the next step', async () => {
        const args = ['--yes', '--preset=saas', '--environments=local,prod', '--no-setup', '--db-name=app_db'];
        expect(await runInit([...args, '--force'], io())).toBe(0);
        expect(fs.readdirSync(root).sort()).toEqual(['.env', 'tenshi-config.json', 'tenshi-config.json.bak-20261130090000', 'tenshi-config.local.json', 'tenshi-config.prod.json']);
        const prod = JSON.parse(read('tenshi-config.prod.json'));
        expect(prod).toMatchObject({ DB: { NAME: 'app_db' }, SERVER: { IS_DEBUGGING: false }, MODULES: { payments: true, organizations: true } });
        expect(JSON.parse(read('tenshi-config.local.json')).SERVER.IS_DEBUGGING).toBe(true);
        const out = lines.join('\n');
        expect(out).toContain('Environments: local, prod');
        expect(out).toContain('Wrote tenshi-config.local.json (no secrets; it is not committed).');
        expect(out).toContain('Wrote tenshi-config.prod.json (no secrets; commit it).');
        expect(out).toContain('TENSHI_ENV=prod picks tenshi-config.<environment>.json');
        expect(out).toContain('npm run tenshi config check -- --env=<environment>');

        // The same answers again: nothing changes. Other answers: the environment files stay, --force replaces them with a backup
        const before = fs.readdirSync(root).sort();
        lines.length = 0;
        expect(await runInit(args, io())).toBe(0);
        expect(fs.readdirSync(root).sort()).toEqual(before);
        fs.writeFileSync(path.join(root, 'tenshi-config.prod.json'), '{ "mine": true }\n');
        await runInit(args, io());
        expect(read('tenshi-config.prod.json')).toBe('{ "mine": true }\n');
        expect(lines.join('\n')).toContain('tenshi-config.prod.json exists and is different: left as it is (--force replaces it and keeps a backup).');
        await runInit([...args, '--force'], io());
        expect(JSON.parse(read('tenshi-config.prod.json')).DB.NAME).toBe('app_db');
        expect(fs.readdirSync(root).some(name => name.startsWith('tenshi-config.prod.json.bak-'))).toBe(true);
    });

    it('--dry-run says which environment files it would write and writes nothing', async () => {
        expect(await runInit(['--yes', '--force', '--preset=basic', '--environments=staging', '--dry-run'], io())).toBe(0);
        expect(fs.readdirSync(root)).toEqual(['tenshi-config.json']);
        expect(lines.join('\n')).toContain('tenshi-config.staging.json would be written.');
    });

    it('a preset through runInit: Basic turns on only what it says and prints no secret', async () => {
        const secret = 'Made-up-secret-for-this-test';
        expect(await runInit(['--yes', '--force', '--preset=basic', '--no-setup'], io({ env: { TENSHI_DB_PASSWORD: secret, TENSHI_SUPER_ADMIN_PASSWORD: `${secret}-2` } }))).toBe(0);
        const config = JSON.parse(read('tenshi-config.json'));
        expect(config.MODULES).toMatchObject({ email: true, notification: true, openapi: true });
        expect(lines.join('\n')).toContain('Modules:   email, notification, preferences, openapi');
        expect(lines.join('\n')).not.toContain(secret);
        expect(read('tenshi-config.json')).not.toContain(secret);
    });
});

describe('the questions', () => {
    function prompterFor(answers: string[]) {
        const input = new PassThrough();
        const output = new PassThrough();
        let written = '';
        output.on('data', chunk => { written += chunk.toString(); });
        const prompter = createPrompter(input, output);
        input.write(`${answers.join('\n')}\n`);
        input.end();
        return { prompter, text: () => written };
    }

    it('the first question is the shortcut, each choice says what it brings, and a shortcut skips the list of modules', async () => {
        // preset SaaS (2), name, description, time zone, database (6 answers + password), shape team (tenancy multi), custom roles, adding
        // without an invitation, support access, the card of a trial (billing is on), payments (Enter keeps fake), infrastructure, environments, administrator
        const { prompter, text } = prompterFor([
            '2', '', '', '', '', '', '', '', '', '', '2', '', '', '', '', '', '', '', '', 'dev, staging', 'a@example.com', '',
        ]);
        const asked = await askAnswers(prompter, defaultAnswers(), catalog, {});
        prompter.close();
        const shown = text();
        expect(shown.indexOf('What kind of project is it?')).toBeLessThan(shown.indexOf('Name of the project'));
        for (const name of PRESET_NAMES) expect(shown).toContain(PRESETS[name].label);
        expect(shown).toContain('the core (login, users, roles, audit, privacy), plus email, notifications, the preferences of each person and the OpenAPI document');
        expect(shown).toContain('Modules of "SaaS"');
        expect(shown).not.toContain('Which modules do you want?');
        expect(shown).toContain('queue is turned on too: payments needs it.');
        expect(shown).toContain('Which environments do you want files for?');
        expect(asked.answers).toMatchObject({ preset: 'saas', tenancy: 'multi', payments: ['fake'], environments: ['dev', 'staging'] });
    });

    it('choosing one by one keeps the list of modules, and Enter on the environments is local and prod', async () => {
        const { prompter, text } = prompterFor(['4', ...Array(9).fill(''), 'none', ...Array(5).fill(''), 'a@example.com', '']);
        const asked = await askAnswers(prompter, defaultAnswers(), catalog, {});
        prompter.close();
        expect(text()).toContain('Which modules do you want?');
        expect(asked.answers.modules).toEqual([]);
        expect(asked.answers.environments).toEqual(['local', 'prod']);
    });
});

describe('the command help', () => {
    it('lists config check and map', () => {
        expect(COMMANDS.map(command => command.usage)).toEqual(expect.arrayContaining([expect.stringContaining('config check'), expect.stringContaining('map [--check]')]));
        expect(HELP).toContain('config check [--env=<name>]');
    });
});

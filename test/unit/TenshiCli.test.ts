import fs from 'fs';
import os from 'os';
import path from 'path';
import { COMMANDS, CliIO, HELP, run } from '../../automation/Tenshi';
import { ModuleInfo, dependentsOf, isEnabled, loadModuleCatalog, switchModule, turnOnNeeded, withDependencies } from '../../automation/ModuleCatalog';
import { ENV_FILE_NAME, formatEnvLine, loadEnvFile, parseEnvText } from '../../tenshi/config/EnvFile';
import ConfigManager, { applyEnvOverrides } from '../../tenshi/config/ConfigManager';

/*
    The entry point of the framework (automation/Tenshi.ts): the help, what it delegates to the scripts of package.json,
    turning modules on and off, the catalog of the real application, and the .env file that the installer writes and
    ConfigManager reads. The skills are checked in Skills.test.ts.
*/

const info = (name: string, extra: Partial<ModuleInfo> = {}): ModuleInfo => ({ name, description: name, core: false, dependsOn: [], enabledByDefault: false, ...extra });
const CATALOG: ModuleInfo[] = [
    info('auth', { core: true, enabledByDefault: true }), info('queue', { enabledByDefault: true }), info('webhooks', { dependsOn: ['queue'] }),
    info('billing'), info('payments', { dependsOn: ['billing', 'queue'] }), info('ai'),
];

let root: string;
const calls: string[] = [];

function cli(overrides: Partial<CliIO> = {}) {
    const out: string[] = [];
    const io: CliIO = {
        root, log: line => out.push(line), env: {}, catalog: async () => CATALOG, configFile: () => path.join(root, 'tenshi-config.json'), prompter: () => null,
        npmRun: (_root, script, args) => { calls.push(`${script} ${args.join(' ')}`.trim()); return 0; },
        setup: () => 0, contract: () => true, tests: () => true, ...overrides,
    };
    return { io, out };
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-cli-'));
    fs.writeFileSync(path.join(root, 'tenshi-config.json'), `${JSON.stringify({ NAME: 'x', MODULES: { queue: true, webhooks: false } }, null, 4)}\n`);
    calls.length = 0;
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('npm run tenshi -- --help', () => {
    it('lists every command', async () => {
        for (const argv of [[], ['help'], ['--help'], ['-h']]) {
            const { io, out } = cli();
            expect(await run(argv, io)).toBe(0);
            expect(out).toEqual([HELP]);
        }
        for (const word of ['init', 'generate module', 'generate -- --spec', 'generate entity', 'generate endpoint', '--dry-run', 'module status', 'module enable', 'module disable', 'module purge',
            'migrate run', 'contract', 'roles:import', 'tenancy status', 'embeddings:download']) {
            expect(HELP).toContain(word);
        }
        expect(COMMANDS.every(command => command.text.length > 10)).toBe(true);
    });

    it('says when a command does not exist', async () => {
        const { io, out } = cli();
        expect(await run(['build'], io)).toBe(1);
        expect(out[0]).toContain('"build" is not a command of tenshi');
    });
});

describe('what it delegates to the scripts of package.json', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));

    it('runs the script of each command with the arguments after it', async () => {
        const { io } = cli();
        expect(await run(['module', 'status'], io)).toBe(0);
        expect(await run(['module', 'purge', 'queue', '--confirm=delete queue'], io)).toBe(0);
        expect(await run(['migrate', 'status'], io)).toBe(0);
        expect(await run(['migrate', 'run'], io)).toBe(0);
        expect(await run(['tenancy', 'to-multi'], io)).toBe(0);
        expect(await run(['contract', '--check'], io)).toBe(0);
        expect(await run(['roles:import', 'roles.json'], io)).toBe(0);
        expect(await run(['embeddings:download'], io)).toBe(0);
        expect(await run(['rag', 'rebuild-fulltext'], io)).toBe(0);
        expect(await run(['email', 'preview', '--out=./preview'], io)).toBe(0);
        expect(calls).toEqual([
            'module:status', 'module:purge queue --confirm=delete queue', 'migration:status', 'migration:run', 'tenancy:to-multi', 'contract --check', 'roles:import roles.json', 'embeddings:download', 'rag:rebuild-fulltext',
            'email:preview --out=./preview',
        ]);
        // Every script it calls exists
        for (const call of calls) expect(packageJson.scripts[call.split(' ')[0]]).toBeDefined();
        for (const sub of ['run', 'revert', 'status', 'generate', 'create']) expect(packageJson.scripts[`migration:${sub}`]).toBeDefined();
        for (const sub of ['status', 'to-multi', 'to-single']) expect(packageJson.scripts[`tenancy:${sub}`]).toBeDefined();
        expect(packageJson.scripts.tenshi).toContain('automation/Tenshi.ts');
    });

    it('passes the exit code of the script and refuses what the script does not have', async () => {
        const { io, out } = cli({ npmRun: () => 4 });
        expect(await run(['contract'], io)).toBe(4);
        expect(await run(['migrate', 'drop'], io)).toBe(1);
        expect(await run(['migrate'], io)).toBe(1);
        expect(await run(['tenancy', 'sideways'], io)).toBe(1);
        expect(out).toEqual([
            'Usage: npm run tenshi migrate run | revert | status | generate | create', 'Usage: npm run tenshi migrate run | revert | status | generate | create',
            'Usage: npm run tenshi tenancy status | to-multi | to-single',
        ]);
        const bad = cli();
        expect(await run(['module'], bad.io)).toBe(1);
        expect(await run(['module', 'enable'], bad.io)).toBe(1);
        expect(await run(['module', 'enable', '--x'], bad.io)).toBe(1);
        expect(bad.out).toHaveLength(3);
        expect(bad.out[0]).toContain('Usage: npm run tenshi module status | enable <name>');
    });
});

describe('module enable and disable', () => {
    const modules = () => JSON.parse(fs.readFileSync(path.join(root, 'tenshi-config.json'), 'utf8')).MODULES;

    it('turns a module on with what it needs, and tells to restart', async () => {
        const { io, out } = cli();
        expect(await run(['module', 'enable', 'payments'], io)).toBe(0);
        expect(modules()).toEqual({ queue: true, webhooks: false, billing: true, payments: true });
        expect(out.join('\n')).toContain('billing is turned on too: payments needs it');
        expect(out.join('\n')).toContain('Turned on: billing, payments');
        expect(out.join('\n')).toContain('Restart the app');
        expect(fs.readFileSync(path.join(root, 'tenshi-config.json'), 'utf8').endsWith('}\n')).toBe(true);
        const again = cli();
        expect(await run(['module', 'enable', 'payments'], again.io)).toBe(0);
        expect(again.out).toEqual(['payments is already on']);
    });

    it('says which environments still have it off: each one has its own configuration file', async () => {
        const write = (file: string, modules: object) => fs.writeFileSync(path.join(root, file), JSON.stringify({ MODULES: modules }));
        write('tenshi-config.staging.json', { webhooks: false });
        write('tenshi-config.prod.json', { webhooks: true });
        write('tenshi-config.json.bak-1', { webhooks: false });
        const { io, out } = cli();
        expect(await run(['module', 'enable', 'webhooks'], io)).toBe(0);
        expect(out.join('\n')).toContain('It is still off in tenshi-config.staging.json: turn it on there too');
        const again = cli();
        write('tenshi-config.staging.json', { webhooks: true });
        expect(await run(['module', 'enable', 'webhooks'], again.io)).toBe(0);
        expect(again.out.join('\n')).not.toContain('still off');
    });

    it('a module a new table needs is turned on in every environment, and only where it was off', () => {
        const modulesOf = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).MODULES;
        fs.writeFileSync(path.join(root, 'tenshi-config.staging.json'), JSON.stringify({ MODULES: { webhooks: true } }));
        fs.writeFileSync(path.join(root, 'tenshi-config.prod.json'), JSON.stringify({ MODULES: { queue: true } }));
        const main = path.join(root, 'tenshi-config.json');
        expect(turnOnNeeded(main, 'webhooks', CATALOG, true)).toEqual([
            'would turn on the module webhooks in tenshi-config.json: the new table needs it', 'would turn on the module webhooks in tenshi-config.prod.json: the new table needs it',
        ]);
        expect(modulesOf('tenshi-config.json').webhooks).toBe(false);
        expect(turnOnNeeded(main, 'webhooks', CATALOG, false)).toHaveLength(2);
        expect(['tenshi-config.json', 'tenshi-config.prod.json', 'tenshi-config.staging.json'].map(file => modulesOf(file).webhooks)).toEqual([true, true, true]);
        expect(turnOnNeeded(main, 'webhooks', CATALOG, false)).toEqual([]);
        // A module that is on by default and that the file does not name is on already
        expect(turnOnNeeded(main, 'queue', CATALOG, false)).toEqual([]);
        expect(turnOnNeeded(path.join(root, 'nowhere', 'tenshi-config.json'), 'webhooks', CATALOG, false)).toEqual([]);
    });

    it('turns a module off, unless another one that is on needs it or it is core, and keeps its data', async () => {
        await run(['module', 'enable', 'webhooks'], cli().io);
        expect(modules().webhooks).toBe(true);
        const refused = cli();
        expect(await run(['module', 'disable', 'queue'], refused.io)).toBe(1);
        expect(refused.out[0]).toBe('Cannot turn off "queue": webhooks needs it (turn that one off first)');
        const done = cli();
        expect(await run(['module', 'disable', 'webhooks'], done.io)).toBe(0);
        expect(modules().webhooks).toBe(false);
        expect(done.out.join('\n')).toContain('its data stays');
        expect(done.out.join('\n')).toContain('module:purge -- webhooks');
        const off = cli();
        expect(await run(['module', 'disable', 'webhooks'], off.io)).toBe(0);
        expect(off.out).toEqual(['webhooks is already off']);
        const core = cli();
        expect(await run(['module', 'disable', 'auth'], core.io)).toBe(1);
        expect(core.out[0]).toBe('The module "auth" is core: it is always on');
        const unknown = cli();
        expect(await run(['module', 'enable', 'ghost'], unknown.io)).toBe(1);
        expect(unknown.out[0]).toContain('There is no module "ghost"');
        // Another one that is on needs it
        await run(['module', 'enable', 'payments'], cli().io);
        const two = cli();
        await run(['module', 'disable', 'queue'], two.io);
        expect(two.out[0]).toBe('Cannot turn off "queue": payments needs it (turn that one off first)');
    });

    it('works out dependencies and what is on by default', () => {
        expect(withDependencies(['payments'], CATALOG)).toEqual({ modules: ['billing', 'queue', 'payments'], added: [{ name: 'billing', because: 'payments' }, { name: 'queue', because: 'payments' }] });
        expect(withDependencies(['auth', 'queue'], CATALOG).modules).toEqual(['queue']);
        expect(dependentsOf('queue', ['webhooks', 'payments', 'ai'], CATALOG)).toEqual(['webhooks', 'payments']);
        expect(isEnabled('auth', {}, CATALOG)).toBe(true);
        expect(isEnabled('queue', {}, CATALOG)).toBe(true);
        expect(isEnabled('queue', { QUEUE: false }, CATALOG)).toBe(false);
        expect(isEnabled('ai', { ai: true }, CATALOG)).toBe(true);
        expect(isEnabled('ai', {}, CATALOG)).toBe(false);
        expect(isEnabled('ghost', {}, CATALOG)).toBe(false);
    });

    it('a config without MODULES gets it', () => {
        fs.writeFileSync(path.join(root, 'tenshi-config.json'), '{ "A": 1 }');
        expect(switchModule(path.join(root, 'tenshi-config.json'), 'ai', true, CATALOG).changed).toBe(true);
        expect(JSON.parse(fs.readFileSync(path.join(root, 'tenshi-config.json'), 'utf8'))).toEqual({ A: 1, MODULES: { ai: true } });
    });
});

describe('the catalog of the application', () => {
    it('is read from src/appModules.ts: the core modules and the ones that need another', async () => {
        const catalog = await loadModuleCatalog();
        const byName = Object.fromEntries(catalog.map(item => [item.name, item]));
        expect(byName.auth.core).toBe(true);
        expect(byName.payments).toMatchObject({ core: false, dependsOn: expect.arrayContaining(['billing']) });
        expect(byName.webhooks.dependsOn).toEqual(['queue']);
        expect(catalog.every(item => item.description !== '')).toBe(true);
        expect(withDependencies(['payments'], catalog).modules).toEqual(expect.arrayContaining(['billing', 'queue', 'payments']));
    });
});

describe('the .env file', () => {
    it('is read as KEY=VALUE lines, with comments, export, and quotes', () => {
        expect(parseEnvText('# c\n\nA=1\nexport B = two words \nC="quoted # not a comment"\nD=\'single\'\nbad line\n1X=no\nE=\nF="x\n')).toEqual({ A: '1', B: 'two words', C: 'quoted # not a comment', D: 'single', E: '', F: '"x' });
        expect(parseEnvText('A=1\r\nB=2\r\n')).toEqual({ A: '1', B: '2' });
    });

    it('formats a value so it is read back, with quotes only when it needs them', () => {
        expect(formatEnvLine('A', 'plain')).toBe('A=plain');
        expect(formatEnvLine('A', 'two words')).toBe('A="two words"');
        expect(formatEnvLine('A', 'say "hi"')).toBe('A=\'say "hi"\'');
        expect(formatEnvLine('A', 'has # hash')).toBe('A="has # hash"');
        for (const value of ['plain', 'two words', 'say "hi"', 'has # hash', "it's", '']) {
            expect(parseEnvText(formatEnvLine('K', value)).K).toBe(value);
        }
    });

    it('loadEnvFile sets what the environment does not have, and says only the names', () => {
        fs.writeFileSync(path.join(root, ENV_FILE_NAME), 'TENSHI_A=from-file\nTENSHI_B=from-file\n');
        const env: NodeJS.ProcessEnv = { TENSHI_B: 'from-process' };
        expect(loadEnvFile(root, env)).toEqual(['TENSHI_A']);
        expect(env).toEqual({ TENSHI_A: 'from-file', TENSHI_B: 'from-process' });
        expect(loadEnvFile(path.join(root, 'nothing'), {})).toEqual([]);
        fs.mkdirSync(path.join(root, 'folder', ENV_FILE_NAME), { recursive: true });
        expect(loadEnvFile(path.join(root, 'folder'), {})).toEqual([]);
    });

    it('loadEnvFile skips an empty line, so the value of the configuration file is used', () => {
        fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
        fs.writeFileSync(path.join(root, 'empty', ENV_FILE_NAME), 'TENSHI_DB_PASSWORD=\nTENSHI_SECRET_API_KEY="  "\nTENSHI_A=set\n');
        const env: NodeJS.ProcessEnv = {};
        expect(loadEnvFile(path.join(root, 'empty'), env)).toEqual(['TENSHI_A']);
        expect(env).toEqual({ TENSHI_A: 'set' });
        const config: any = { DB: { PASSWORD: 'from-config-file' }, SERVER: { SECRET_API_KEY: 'key-from-config-file' } };
        applyEnvOverrides(config, env);
        expect(config.DB.PASSWORD).toBe('from-config-file');
        expect(config.SERVER.SECRET_API_KEY).toBe('key-from-config-file');
    });

    it('ConfigManager applies the .env next to the config file, but never while the tests run', () => {
        const dir = path.join(root, 'project');
        fs.mkdirSync(dir);
        const template = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tenshi-config.json'), 'utf8'));
        fs.writeFileSync(path.join(dir, 'tenshi-config.json'), JSON.stringify(template));
        fs.writeFileSync(path.join(dir, ENV_FILE_NAME), 'TENSHI_PORT=4567\n');
        const saved = { node: process.env.NODE_ENV, port: process.env.TENSHI_PORT };
        delete process.env.TENSHI_PORT;
        try {
            ConfigManager.resetInstance();
            expect(ConfigManager.getInstance(path.join(dir, 'tenshi-config.json')).getConfig().SERVER.PORT).toBe(template.SERVER.PORT);
            expect(process.env.TENSHI_PORT).toBeUndefined();
            process.env.NODE_ENV = 'development';
            ConfigManager.resetInstance();
            expect(ConfigManager.getInstance(path.join(dir, 'tenshi-config.json')).getConfig().SERVER.PORT).toBe(4567);
            expect(ConfigManager.getInstance().getAppliedOverrides()).toContain('TENSHI_PORT');
        } finally {
            process.env.NODE_ENV = saved.node;
            if (saved.port === undefined) delete process.env.TENSHI_PORT; else process.env.TENSHI_PORT = saved.port;
            ConfigManager.resetInstance();
        }
    });
});

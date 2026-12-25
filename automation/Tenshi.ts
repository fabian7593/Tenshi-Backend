import path from 'path';
import { spawnSync } from 'child_process';
import { Writable } from 'stream';
import { resolveConfigPath } from '../tenshi/config/ConfigManager';
import { InitError, runInit, runSetupProcess } from './Init';
import { Command, USAGE as GENERATE_USAGE, parseCommand, runContract, runGenerateCommand, runTests } from './GenerateCommand';
import { ModuleInfo, loadModuleCatalog, switchModule, turnOnNeeded } from './ModuleCatalog';
import { createPrompter } from './Prompter';
import { SpecError } from './Spec';
import { createApiKey, listApiKeys, revokeApiKey } from './ApiKeys';

/*
    The command of the framework: npm run tenshi <command>

        npm run tenshi -- --help              lists every command

    One entry point for what a project does at the start and while it grows:

        init                the installer: questions (or --yes and options), tenshi-config.json, .env, setup
        generate            modules, tables and endpoints, from flags or from a spec (JSON)
        module              status, enable, disable, purge
        migrate             run, revert, status, generate, create
        contract            OpenAPI, Postman and the TypeScript client
        roles:import        the roles and permissions of a 1.x project
        tenancy             status, to-multi, to-single
        embeddings:download the local embedding model
        rag                 rebuild-fulltext: repairs the FULLTEXT index of the RAG
        doctor              reads the database and says what is damaged, with the command that repairs it
        config              check (the configuration of an environment, for CI/CD: names only), set and get (keys that are not secrets)
        plans               apply, export: plans, prices, coupons, packs of credits and prices per action, from a file
        email preview       every email with sample data, light and dark, in a folder with an index.html
        payments            stripe-domain: registers a domain at Stripe for Apple Pay and Google Pay
        apikey              create, list, revoke: one API key for the web and one for each mobile app
        map                 .tenshi/map.md: the project in a few lines for an LLM

    The commands that already existed as scripts of package.json are run from here (nothing is written twice): module,
    migrate, contract, config, plans, roles:import, tenancy and embeddings:download call them. npm keeps the flags it knows: write
    them after "--" (npm run tenshi generate module Order -- --tenant). payments stripe-domain calls its script too.
*/

/** The commands, with what each one does (the text of --help and what the tests of the skills check). */
export const COMMANDS: ReadonlyArray<{ usage: string; text: string }> = [
    { usage: 'init [--yes] [options]', text: 'Install the project: questions, tenshi-config.json, .env, setup (init --help lists the options)' },
    { usage: 'generate module <Name> [--tenant] [--folder=<f>] [--fields=<fields>]', text: 'Write a module of one table (entity, migration, DTO, service, controller, routes, defineModule, tests)' },
    { usage: 'generate -- --spec <file.json>', text: 'Write a module of several tables, relations (1-N, N-N), extra endpoints and permissions from a spec' },
    { usage: 'generate entity <module> <Name> [--fields=<fields>] [--belongs-to=<Table>] [--many-to-many=<Table>]', text: 'Add a table to a module that exists' },
    { usage: 'generate endpoint <module> <Table> <name> [--method=POST] [--body=<fields>] [--response=<fields>]', text: 'Add a route with a TODO to a module that exists' },
    { usage: 'generate ... --dry-run', text: 'Show the files it would write and write nothing (also --no-contract, --no-tests)' },
    { usage: 'module status', text: 'The modules: on or off, installed, with data' },
    { usage: 'module enable <name>', text: 'Turn a module on (and the modules it needs) in tenshi-config.json' },
    { usage: 'module disable <name>', text: 'Turn a module off (refused while another module needs it); its data stays' },
    { usage: 'module purge <name> [--confirm="delete <name>"]', text: 'Delete the data of a module that is off (a backup is written first)' },
    { usage: 'migrate run | revert | status | generate | create', text: 'The migrations of the database' },
    { usage: 'contract [--check]', text: 'Regenerate openapi.json, the Postman collection and the TypeScript client (--check only compares)' },
    { usage: 'roles:import', text: 'Import the roles of a 1.x project (UPGRADING)' },
    { usage: 'tenancy status | to-multi | to-single', text: 'The tenancy mode of the data' },
    { usage: 'embeddings:download', text: 'Download the local embedding model (about 240 MB)' },
    { usage: 'config check [--env=<name>] [--production] [--strict] [--json]', text: 'Check the configuration of an environment (CI/CD): shape, known keys, start guard, modules, secrets in the environment. It prints names, never values, and exits with 1 when something fails' },
    { usage: 'config set [--env=<name>] KEY=value [KEY=value...] [--dry-run]', text: 'Write keys that are not secrets in tenshi-config.<env>.json (TENANCY.SEATS=false), with the checks of the start, the value before and after, and a copy of the old file' },
    { usage: 'config get [--env=<name>] KEY [KEY...]', text: 'Show the value of a key or of a whole group (TENANCY), without its secrets' },
    { usage: 'plans apply --file=<plans.json> [--dry-run]', text: 'Create and update the plans, prices, limits, coupons, packs of credits and credit prices per action of a file. Twice gives the same; a plan is never deleted (automation/specs/plans.example.json)' },
    { usage: 'plans export [--file=<plans.json>]', text: 'Write that file from the database, to edit it and apply it' },
    { usage: 'payments stripe-domain <host>', text: 'Register a domain at Stripe (POST /v1/payment_method_domains) so Apple Pay and Google Pay show there: the domain of the web, or of a company (a verified custom domain is registered by itself). Stripe must be on; no database' },
    { usage: 'email preview [--out=<folder>] [--lang=en,es]', text: 'Write every email with sample data, in every language, light and dark, with an index.html (default folder ./.tenshi/email-preview). No database, no network' },
    { usage: 'apikey create --name=<name> [--id=<id>] | list | revoke <id>', text: 'The API keys of SERVER.API_KEYS: create prints the key ONCE on your terminal and saves only its hash; revoke turns one off without touching the others' },
    { usage: 'map [--check]', text: 'Write .tenshi/map.md and .tenshi/map.json: the modules, routes with their permission, events, tables and tests (an LLM reads it instead of the code). --check only compares' },
    { usage: 'rag rebuild-fulltext', text: 'Rebuild the FULLTEXT index of the RAG (after an abrupt shutdown of MariaDB), without losing rows. It works with the module ai off' },
    { usage: 'doctor', text: 'Read the database and say what is damaged (today: the FULLTEXT index of the RAG) with the exact command that repairs it. It only reads; it exits with 1 on a problem' },
];

export const HELP = [
    'Tenshi: npm run tenshi <command> [options]   (flags go after "--": npm run tenshi init -- --yes)',
    '',
    ...COMMANDS.map(command => `  ${command.usage}\n      ${command.text}`),
    '',
    'Every command has its own help: npm run tenshi init -- --help, npm run tenshi generate -- --help.',
    'Secrets never go in an argument: the passwords are typed at a hidden prompt or written in .env.',
].join('\n');

/** The subcommands that are the scripts of package.json: "migrate run" is the script migration:run. */
const DELEGATED: Record<string, { script: (sub: string) => string; subs: string[] }> = {
    migrate: { script: sub => `migration:${sub}`, subs: ['run', 'revert', 'status', 'generate', 'create'] },
    tenancy: { script: sub => `tenancy:${sub}`, subs: ['status', 'to-multi', 'to-single'] },
    rag: { script: sub => `rag:${sub}`, subs: ['rebuild-fulltext'] },
    config: { script: sub => `config:${sub}`, subs: ['check', 'set', 'get'] },
    plans: { script: sub => `plans:${sub}`, subs: ['apply', 'export'] },
    email: { script: sub => `email:${sub}`, subs: ['preview'] },
    payments: { script: sub => `payments:${sub}`, subs: ['stripe-domain'] },
};

/** What the CLI needs from the outside (a test gives its own). */
export interface CliIO {
    root: string;
    log: (line: string) => void;
    env: NodeJS.ProcessEnv;
    catalog: () => Promise<ModuleInfo[]>;
    /** The path of tenshi-config.json (module enable / disable edit it) */
    configFile: () => string;
    /** The questions of init: null without a terminal */
    prompter: () => ReturnType<typeof createPrompter> | null;
    /** Runs the script [script] of package.json with [args]; returns the exit code */
    npmRun: (root: string, script: string, args: string[]) => number;
    setup: (root: string, yes: boolean) => number;
    contract: (root: string) => boolean;
    tests: (root: string, files: string[]) => boolean;
}

/** Runs the script of package.json with npm (the npm that is running this one, when there is one). */
export function npmRun(root: string, script: string, args: string[]): number {
    const tail = args.length > 0 ? ['--', ...args] : [];
    const npmCli = process.env.npm_execpath;
    const result = npmCli && /\.c?js$/.test(npmCli)
        ? spawnSync(process.execPath, [npmCli, 'run', script, ...tail], { cwd: root, stdio: 'inherit' })
        : spawnSync('npm', ['run', script, ...tail], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    return result.status ?? 1;
}

/** Runs the command in [argv] (what follows "npm run tenshi"). Returns the exit code. */
export async function run(argv: string[], io: CliIO): Promise<number> {
    const [command, ...rest] = argv;
    const wantsHelp = rest.includes('--help');
    if (command === undefined || ['help', '--help', '-h'].includes(command)) {
        io.log(HELP);
        return 0;
    }
    try {
        switch (command) {
            case 'init': {
                const prompter = wantsHelp ? null : io.prompter();
                try {
                    return await runInit(rest, {
                        root: io.root, log: io.log, env: io.env, catalog: io.catalog, prompter,
                        runSetup: io.setup,
                    });
                } finally {
                    prompter?.close();
                }
            }
            case 'generate': {
                if (wantsHelp) {
                    io.log(GENERATE_USAGE);
                    return 0;
                }
                const parsed: Command = parseCommand(argv, io.env);
                return await runGenerateCommand(parsed, {
                    root: io.root, log: io.log, contract: io.contract, tests: io.tests,
                    turnOn: async (name, dryRun) => turnOnNeeded(io.configFile(), name, await io.catalog(), dryRun),
                });
            }
            case 'module': {
                const [sub, name] = rest;
                if (sub === 'status' || sub === 'purge') return io.npmRun(io.root, `module:${sub}`, rest.slice(1));
                if ((sub === 'enable' || sub === 'disable') && name && !name.startsWith('--')) {
                    const result = switchModule(io.configFile(), name, sub === 'enable', await io.catalog());
                    result.lines.forEach(io.log);
                    return 0;
                }
                io.log('Usage: npm run tenshi module status | enable <name> | disable <name> | purge <name>');
                return 1;
            }
            case 'apikey': {
                const [sub, value] = rest;
                const option = (name: string) => rest.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
                if (sub === 'create') {
                    const made = createApiKey(io.configFile(), { name: option('name'), id: option('id') });
                    io.log(`API key "${made.id}" created. Copy it now: it is not shown again and only its hash is saved.`);
                    io.log(`  ${made.key}`);
                    io.log('Send it as the x-api-key header of that client (one key for the web, one for each mobile app).');
                    return 0;
                }
                if (sub === 'list') {
                    const keys = listApiKeys(io.configFile());
                    io.log(keys.length === 0 ? 'There are no keys in SERVER.API_KEYS.' : keys.map(key => `  ${key.id}  ${key.name}  ${key.enabled ? 'on' : 'off'}`).join('\n'));
                    return 0;
                }
                if (sub === 'revoke' && value && !value.startsWith('--')) {
                    io.log(revokeApiKey(io.configFile(), value) ? `The key "${value}" is off. The other keys are not touched.` : `The key "${value}" was off already.`);
                    return 0;
                }
                io.log('Usage: npm run tenshi apikey create -- --name=<name> [--id=<id>] | list | revoke <id>');
                return 1;
            }
            case 'contract':
                return io.npmRun(io.root, 'contract', rest);
            case 'map':
                return io.npmRun(io.root, 'map', rest);
            case 'roles:import':
            case 'embeddings:download':
            case 'doctor':
                return io.npmRun(io.root, command, rest);
            default: {
                const delegated = DELEGATED[command];
                if (delegated) {
                    if (!delegated.subs.includes(rest[0])) {
                        io.log(`Usage: npm run tenshi ${command} ${delegated.subs.join(' | ')}`);
                        return 1;
                    }
                    return io.npmRun(io.root, delegated.script(rest[0]), rest.slice(1));
                }
                io.log(`"${command}" is not a command of tenshi. npm run tenshi -- --help lists them.`);
                return 1;
            }
        }
    } catch (error) {
        if (error instanceof InitError || error instanceof SpecError) io.log(error.message);
        else io.log(error instanceof Error ? error.message : String(error));
        return 1;
    }
}

/** The questions of init in a terminal; null when the input is not one (a pipe, CI). */
function terminalPrompter(): ReturnType<typeof createPrompter> | null {
    if (!process.stdin.isTTY) return null;
    return createPrompter(process.stdin, process.stdout as Writable);
}

if (require.main === module) {
    const root = path.resolve(__dirname, '..');
    run(process.argv.slice(2), {
        root,
        log: line => console.log(line),
        env: process.env,
        catalog: loadModuleCatalog,
        configFile: () => resolveConfigPath(),
        prompter: terminalPrompter,
        npmRun,
        setup: runSetupProcess,
        contract: runContract,
        tests: runTests,
    }).then(code => process.exit(code), error => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}

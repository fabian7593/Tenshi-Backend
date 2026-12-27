import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { ENV_FILE_NAME, formatEnvLine, parseEnvText } from '../tenshi/config/EnvFile';
import { Choice, Prompter } from './Prompter';
import { ENVIRONMENT_NAME, ENV_PLACEHOLDER, environmentConfigFile, isTimeZone } from '../tenshi/config/ConfigManager';
import { backupFile } from '../tenshi/config/ConfigFile';
import { SECRET_NAME, secretKeyIn } from '../tenshi/config/SecretNames';
import { emailProblem } from '../tenshi/helpers/CredentialRules';
import { ModuleInfo, withDependencies } from './ModuleCatalog';
import { readSampleConfig } from './SampleConfig';

/*
    npm run tenshi init: the installer. It asks, step by step, what a project needs to start, and writes

        tenshi-config.json   what is technical: database, modules, tenancy, providers (no secrets)
        .env                 the secrets (TENSHI_* variables): what you typed, random keys for the encryption and the
                             tokens, and CHANGE_ME where a key of a provider is still missing. It is never committed.

    and, for the environments you choose, tenshi-config.<environment>.json (local, dev, staging, prod: same shape, no secrets;
    TENSHI_ENV picks one). The first question is a shortcut (a preset): Basic, SaaS, SaaS with AI, or choose one by one. The
    config it writes is small: the core and what you chose; what is not there uses the defaults of the framework.

    then it runs npm run setup (migrations and seeds) and prints the next steps.

    Without questions (CI, a script, an LLM):

        npm run tenshi init -- --yes --db-host=localhost --db-name=mydb --modules=billing,payments --tenancy=single
        npm run tenshi init -- --answers=answers.json

    NO FLAG TAKES A SECRET. --db-password and the like are refused: the password is typed at the hidden prompt, or it is
    in the environment (TENSHI_DB_PASSWORD, TENSHI_SUPER_ADMIN_PASSWORD), or the person writes it in the .env.
    The command never replaces a file that exists without --force (then it keeps a backup), and running it again with
    the same answers changes nothing.
*/

export class InitError extends Error {
    constructor(public readonly problems: string[]) {
        super(problems.length === 1 ? problems[0] : `${problems.length} problems:\n${problems.map(problem => `  - ${problem}`).join('\n')}`);
        this.name = 'InitError';
    }
}

/** What the installer decides. None of it is a secret. */
export interface InitAnswers {
    /** The shortcut: which modules start on (custom = the modules list says) */
    preset: PresetName;
    name: string;
    description: string;
    /** The port of the server and its own address (SERVER.PORT, COMPANY.BACKEND_HOST); null leaves the ones of the file (3000) */
    port: number | null;
    /** The address of the web: links of the emails, return of the payments, CORS; null leaves the ones of the file (http://localhost:3001) */
    webUrl: string | null;
    /** The clock of the dates people read, in the web, the emails and the reports (PLANS.TIMEZONE, an IANA name); null leaves the one of the file (UTC) */
    timeZone: string | null;
    db: { type: DbType; host: string; port: number; name: string; user: string };
    /** The optional modules that are on (what they need is added) */
    modules: string[];
    tenancy: 'single' | 'multi';
    /**
     * What kind of SaaS it is (a preset of switches, see docs): personal = single; team = multi with a company per customer;
     * team-solo = team sold also to one person (the plan sets members = 1); agency = team + client workspaces under it (SUB_ACCOUNTS).
     */
    shape: SaasShape;
    /** Multi only: each company may edit the role templates and create its own roles (TENANCY.ORG_CUSTOM_ROLES) */
    customRoles: boolean;
    /** Multi only: a company adds an existing account without an invitation (TENANCY.MEMBERS_DIRECT_ADD; only where the company owns the accounts) */
    directAdd: boolean;
    /** Multi only: what the platform super admin may do on a support visit inside a company (TENANCY.SUPPORT_ACCESS): off, read (default) or write */
    supportAccess: 'off' | 'read' | 'write';
    /** Only with billing: when the payment method of a free trial is asked (PLANS.TRIAL_PAYMENT_METHOD): end (default) or start */
    trialPaymentMethod: 'end' | 'start';
    /** Only with payments and PayPal on: how a recurring plan renews with PayPal (PAYMENTS.PROVIDERS.PAYPAL.RENEWAL): manual (default) or automatic */
    paypalRenewal: 'manual' | 'automatic';
    /** The payment providers that are on (only when the module payments is) */
    payments: string[];
    ai: { provider: string; model: string; credits: boolean; pausePercent: number; embeddings: 'local' | 'ai' };
    cache: 'memory' | 'redis';
    files: 'local' | 's3';
    email: 'smtp' | 'resend' | 'log';
    superAdminEmail: string;
    /** The environments that get their own tenshi-config.<environment>.json */
    environments: string[];
}

/** The secrets of a run: typed at the prompt or read from the environment; never an argument, never in an answers file. */
export interface InitSecrets {
    dbPassword: string;
    superAdminPassword: string;
}

export const DB_TYPES = ['mariadb', 'mysql', 'postgres', 'mssql'] as const;
export type DbType = typeof DB_TYPES[number];

/** The port each engine listens on when nobody changed it, and the user its installer creates. */
export const DB_DEFAULTS: Readonly<Record<DbType, { port: number; user: string }>> = Object.freeze({
    mariadb: { port: 3306, user: 'root' }, mysql: { port: 3306, user: 'root' }, postgres: { port: 5432, user: 'postgres' }, mssql: { port: 1433, user: 'sa' },
});

/** Another engine brings its own port and user, only where nobody said one. */
function followEngine(db: InitAnswers['db'], said: { port: boolean; user: boolean }): void {
    const defaults = DB_DEFAULTS[db.type];
    if (defaults === undefined) return;   // validateAnswers says which ones exist
    if (!said.port) db.port = defaults.port;
    if (!said.user) db.user = defaults.user;
}

/** The shapes of a SaaS (spec 110): each one is a preset of the switches of TENANCY. */
export const SAAS_SHAPES = ['personal', 'team', 'team-solo', 'agency'] as const;
export type SaasShape = typeof SAAS_SHAPES[number];

/** The switches of TENANCY a shape sets (the ones the shape does not name keep the default). MODE is written apart. */
export function shapeSwitches(shape: SaasShape): { SIGNUP_CREATES_ORGANIZATION: boolean; SEATS: boolean; SUB_ACCOUNTS: boolean } {
    return { SIGNUP_CREATES_ORGANIZATION: shape !== 'personal', SEATS: true, SUB_ACCOUNTS: shape === 'agency' };
}

/** The shortcuts of the first question. Each one is a list of optional modules (what they need is turned on too). */
export const PRESET_NAMES = ['basic', 'saas', 'saas-ai', 'custom'] as const;
export type PresetName = typeof PRESET_NAMES[number];

export const PRESETS: Readonly<Record<PresetName, { label: string; modules: readonly string[]; text: string }>> = Object.freeze({
    basic: {
        label: 'Basic', modules: ['email', 'notification', 'preferences', 'openapi'],
        text: 'the core (login, users, roles, audit, privacy), plus email, notifications, the preferences of each person and the OpenAPI document',
    },
    saas: {
        label: 'SaaS', modules: ['email', 'notification', 'preferences', 'openapi', 'billing', 'payments', 'organizations'],
        text: 'Basic, plus billing (plans, subscriptions), payments and organizations (single or multi-tenant: you choose next)',
    },
    'saas-ai': {
        label: 'SaaS with AI', modules: ['email', 'notification', 'preferences', 'openapi', 'billing', 'payments', 'organizations', 'ai', 'credits', 'prompts', 'rag', 'uploads'],
        text: 'SaaS, plus ai, credits (usage per user), prompts, rag (answers from your documents) and uploads (their PDF and Word files)',
    },
    custom: { label: 'Choose one by one', modules: [], text: 'every module is a question: you decide each one' },
});

/** The environments the installer offers (any other name that is a lower case word also works with --environments). */
export const ENVIRONMENT_CHOICES: ReadonlyArray<{ name: string; hint: string }> = Object.freeze([
    { name: 'local', hint: 'your machine; the file is not committed' },
    { name: 'dev', hint: 'a shared development server' },
    { name: 'staging', hint: 'a copy of production to try a release' },
    { name: 'prod', hint: 'production: debugging off, the OpenAPI document protected' },
]);
export const PAYMENT_PROVIDERS = ['fake', 'manual', 'stripe', 'paypal', 'tilopay'] as const;
export const AI_PROVIDERS = ['ollama', 'openai', 'anthropic', 'gemini'] as const;
/** The model each provider starts with (change AI.MODEL of tenshi-config.json for another). */
export const AI_DEFAULT_MODELS: Record<string, string> = {
    ollama: 'qwen2.5:7b-instruct', openai: 'gpt-4o-mini', anthropic: 'claude-haiku-4-5', gemini: 'gemini-2.0-flash',
};
export const EMAIL_PROVIDERS = ['smtp', 'resend', 'log', 'outbox'] as const;
export const PLACEHOLDER = ENV_PLACEHOLDER;

/** The answers when nobody says otherwise: the smallest project that runs. */
export function defaultAnswers(): InitAnswers {
    return {
        preset: 'custom', environments: [],
        name: 'my-project', description: 'A project made with Tenshi', port: null, webUrl: null, timeZone: null,
        db: { type: 'mariadb', host: 'localhost', port: 3306, name: 'tenshi', user: 'root' },
        modules: [], tenancy: 'single', shape: 'personal', customRoles: false, directAdd: false, supportAccess: 'read', trialPaymentMethod: 'end', paypalRenewal: 'manual', payments: [],
        ai: { provider: 'ollama', model: AI_DEFAULT_MODELS.ollama, credits: false, pausePercent: 90, embeddings: 'local' },
        cache: 'memory', files: 'local', email: 'log', superAdminEmail: 'admin@example.com',
    };
}

//*************************************** */
//   The flags and the answers file
//*************************************** */

export interface InitFlags {
    yes: boolean;
    force: boolean;
    noSetup: boolean;
    dryRun: boolean;
    help: boolean;
    answersFile: string | null;
    preset: Record<string, string>;
}

/** The flags that carry a value, and the flags that do not. */
const VALUE_FLAGS = [
    'name', 'description', 'port', 'web-url', 'timezone', 'db-type', 'db-host', 'db-port', 'db-name', 'db-user', 'modules', 'tenancy', 'shape', 'custom-roles', 'direct-add', 'support-access', 'trial-payment-method', 'paypal-renewal', 'payments',
    'ai-provider', 'ai-model', 'credits', 'credits-pause', 'embeddings', 'cache-driver', 'file-storage', 'email-provider', 'super-admin-email', 'answers',
    'preset', 'environments',
];
const SWITCH_FLAGS = ['yes', 'force', 'no-setup', 'dry-run', 'help'];

export const SECRET_HELP = 'A secret never goes in an argument or in an answers file (they end up in the shell history, the process list and git). ' +
    'Type it at the hidden prompt, or put it in the environment (TENSHI_DB_PASSWORD, TENSHI_SUPER_ADMIN_PASSWORD), or write it in the .env file yourself.';

/** The flags of [args] (what follows "npm run tenshi init"). Throws InitError for a flag that takes a secret or does not exist. */
export function parseInitArgs(args: string[], env: NodeJS.ProcessEnv = process.env): InitFlags {
    const flags: InitFlags = { yes: false, force: false, noSetup: false, dryRun: false, help: false, answersFile: null, preset: {} };
    const problems: string[] = [];
    for (const arg of args) {
        const match = /^--([a-z0-9-]+)(?:=(.*))?$/i.exec(arg);
        if (!match) {
            problems.push(`"${arg}" is not an option (write them as --name=value)`);
            continue;
        }
        const [, rawName, value] = match;
        const name = rawName.toLowerCase();
        if (SECRET_NAME.test(name)) {
            problems.push(`--${name} is refused. ${SECRET_HELP}`);
        } else if (SWITCH_FLAGS.includes(name)) {
            if (value !== undefined && value !== 'true') problems.push(`--${name} takes no value`);
            else if (name === 'yes') flags.yes = true;
            else if (name === 'force') flags.force = true;
            else if (name === 'no-setup') flags.noSetup = true;
            else if (name === 'dry-run') flags.dryRun = true;
            else flags.help = true;
        } else if (VALUE_FLAGS.includes(name)) {
            if (value === undefined || value === '') problems.push(`--${name} needs a value (--${name}=...)`);
            else if (name === 'answers') flags.answersFile = value;
            else flags.preset[name] = value;
        } else {
            problems.push(`--${name} is not an option of init (options: ${[...VALUE_FLAGS, ...SWITCH_FLAGS].map(item => `--${item}`).join(', ')})`);
        }
    }
    // npm keeps the flags it knows for itself, and PowerShell drops the first "--": they arrive as npm_config_<flag>
    const fromNpm = (name: string) => env[`npm_config_${name.replace(/-/g, '_')}`];
    for (const name of SWITCH_FLAGS) {
        if (fromNpm(name) === 'true') {
            if (name === 'yes') flags.yes = true;
            else if (name === 'force') flags.force = true;
            else if (name === 'no-setup') flags.noSetup = true;
            else if (name === 'dry-run') flags.dryRun = true;
        }
    }
    for (const name of VALUE_FLAGS) {
        const value = fromNpm(name);
        if (value !== undefined && value !== '' && value !== 'true') {
            if (name === 'answers') flags.answersFile ??= value;
            else flags.preset[name] ??= value;
        }
    }
    // A secret that came as an npm flag is in the environment of every process: it is refused too (registry tokens have a "/" or ":")
    for (const [name, value] of Object.entries(env)) {
        if (name.startsWith('npm_config_') && !/[/:]/.test(name) && SECRET_NAME.test(name.slice('npm_config_'.length).replace(/_/g, '-')) && value) {
            problems.push(`--${name.slice('npm_config_'.length).replace(/_/g, '-')} is refused. ${SECRET_HELP}`);
        }
    }
    if (problems.length > 0) throw new InitError(problems);
    return flags;
}

/** Reads an answers file: a JSON object with the shape of InitAnswers (every key is optional). It cannot hold a secret. */
export function readAnswersFile(file: string): Partial<InitAnswers> {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        throw new InitError([`The answers file ${file} cannot be read`]);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new InitError([`The answers file ${file} is not valid JSON (${(error as Error).message})`]);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new InitError([`The answers file ${file} must be a JSON object`]);
    }
    const secretKey = secretKeyIn(parsed);
    if (secretKey !== null) {
        throw new InitError([`The answers file has the key "${secretKey}", which looks like a secret. ${SECRET_HELP}`]);
    }
    const allowed = Object.keys(defaultAnswers());
    const unknown = Object.keys(parsed as object).filter(key => key !== '$schema' && !allowed.includes(key));
    if (unknown.length > 0) {
        throw new InitError([`The answers file has keys init does not know: ${unknown.join(', ')} (keys: ${allowed.join(', ')})`]);
    }
    return parsed as Partial<InitAnswers>;
}

const csv = (value: string): string[] => value.split(',').map(item => item.trim()).filter(Boolean);

/** [base] with the answers of the file and then the flags on top (the flags win). */
export function mergeAnswers(base: InitAnswers, file: Partial<InitAnswers>, preset: Record<string, string>): InitAnswers {
    const answers: InitAnswers = {
        ...base, ...file,
        db: { ...base.db, ...(file.db ?? {}) },
        ai: { ...base.ai, ...(file.ai ?? {}) },
    };
    const set = (name: string, apply: (value: string) => void) => { if (preset[name] !== undefined) apply(preset[name]); };
    set('name', value => { answers.name = value; });
    set('description', value => { answers.description = value; });
    set('port', value => { answers.port = Number(value); });
    set('web-url', value => { answers.webUrl = value; });
    set('timezone', value => { answers.timeZone = value; });
    set('db-type', value => { answers.db.type = value as InitAnswers['db']['type']; });
    set('db-host', value => { answers.db.host = value; });
    set('db-port', value => { answers.db.port = Number(value); });
    set('db-name', value => { answers.db.name = value; });
    set('db-user', value => { answers.db.user = value; });
    if (preset['db-type'] !== undefined || file.db?.type !== undefined) {
        followEngine(answers.db, {
            port: preset['db-port'] !== undefined || file.db?.port !== undefined,
            user: preset['db-user'] !== undefined || file.db?.user !== undefined,
        });
    }
    set('preset', value => { answers.preset = value as PresetName; });
    set('environments', value => { answers.environments = csv(value); });
    set('modules', value => { answers.modules = csv(value); });
    set('tenancy', value => { answers.tenancy = value as InitAnswers['tenancy']; });
    set('shape', value => { answers.shape = value as SaasShape; });
    set('custom-roles', value => { answers.customRoles = /^(1|true|yes|on)$/i.test(value); });
    set('direct-add', value => { answers.directAdd = /^(1|true|yes|on)$/i.test(value); });
    set('support-access', value => { answers.supportAccess = value as InitAnswers['supportAccess']; });
    set('trial-payment-method', value => { answers.trialPaymentMethod = value as InitAnswers['trialPaymentMethod']; });
    set('paypal-renewal', value => { answers.paypalRenewal = value as InitAnswers['paypalRenewal']; });
    // The shape and the tenancy go together: the one that is not said follows the one that is
    const said = (key: 'tenancy' | 'shape') => file[key] !== undefined || preset[key] !== undefined;
    if (said('shape') && !said('tenancy')) answers.tenancy = answers.shape === 'personal' ? 'single' : 'multi';
    if (!said('shape')) answers.shape = answers.tenancy === 'multi' ? 'team' : 'personal';
    set('payments', value => { answers.payments = csv(value); });
    set('ai-provider', value => { answers.ai.provider = value; answers.ai.model = preset['ai-model'] ?? AI_DEFAULT_MODELS[value] ?? answers.ai.model; });
    set('ai-model', value => { answers.ai.model = value; });
    set('credits', value => { answers.ai.credits = /^(1|true|yes|on)$/i.test(value); });
    set('credits-pause', value => { answers.ai.pausePercent = Number(value); });
    set('embeddings', value => { answers.ai.embeddings = value as InitAnswers['ai']['embeddings']; });
    set('cache-driver', value => { answers.cache = value as InitAnswers['cache']; });
    set('file-storage', value => { answers.files = value as InitAnswers['files']; });
    set('email-provider', value => { answers.email = value as InitAnswers['email']; });
    set('super-admin-email', value => { answers.superAdminEmail = value; });
    return answers;
}

const oneOf = (value: unknown, allowed: readonly string[]) => typeof value === 'string' && allowed.includes(value);

/** The origin of an address of the web (without the final slash), or null when it is not one: another scheme, a path, a user. */
export function webOrigin(address: unknown): string | null {
    if (typeof address !== 'string' || !URL.canParse(address)) return null;
    const url = new URL(address);
    const plain = /^https?:$/.test(url.protocol) && url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '';
    return plain ? url.origin : null;
}

/** The addresses of the server and of the web, in every key that holds one: none is left pointing to the old port. */
function setAddresses(config: any, answers: InitAnswers, payments: boolean): void {
    if (answers.port !== null) {
        setPath(config, 'SERVER.PORT', answers.port);
        setPath(config, 'COMPANY.BACKEND_HOST', `http://localhost:${answers.port}/`);
    }
    const origin = webOrigin(answers.webUrl);
    if (origin === null) return;
    const before = webOrigin(config.COMPANY?.FRONT_END_HOST);
    setPath(config, 'COMPANY.FRONT_END_HOST', `${origin}/`);
    setPath(config, 'COMPANY.LOGIN_URL', `${origin}/`);
    // The link to the site in the emails: the one of the template is an example
    const site = String(config.COMPANY?.LANDING_PAGE ?? '');
    if (site === '' || /^https?:\/\/([\w-]+\.)*example\.com(\/|$)/.test(site)) setPath(config, 'COMPANY.LANDING_PAGE', `${origin}/`);
    if (payments) {
        setPath(config, 'PAYMENTS.RETURN_URL', `${origin}/billing/return`);
        setPath(config, 'PAYMENTS.CANCEL_URL', `${origin}/billing/plans?canceled=1`);
    }
    const allowed: unknown = config.SERVER?.CORS?.ALLOWED_ORIGINS;
    if (Array.isArray(allowed)) setPath(config, 'SERVER.CORS.ALLOWED_ORIGINS', [...new Set([origin, ...allowed.filter(item => item !== before)])]);
}

/** The problems of [answers] (an empty list when they are fine). */
export function validateAnswers(answers: InitAnswers, catalog: ModuleInfo[]): string[] {
    const problems: string[] = [];
    const optional = catalog.filter(info => !info.core).map(info => info.name);
    if (!oneOf(answers.preset, PRESET_NAMES)) problems.push(`preset must be one of ${PRESET_NAMES.join(', ')}`);
    if (!Array.isArray(answers.environments) || answers.environments.some(name => typeof name !== 'string' || !ENVIRONMENT_NAME.test(name)) || new Set(answers.environments).size !== answers.environments.length) {
        problems.push('environments must be a list of different lower case words (local, dev, staging, prod...)');
    }
    if (typeof answers.name !== 'string' || answers.name.trim() === '' || answers.name.length > 100) problems.push('name must be a text of 1 to 100 characters');
    if (typeof answers.description !== 'string' || answers.description.length > 300) problems.push('description must be a text of up to 300 characters');
    if (answers.port !== null && (!Number.isInteger(answers.port) || answers.port < 1 || answers.port > 65535)) problems.push('port must be a whole number from 1 to 65535');
    if (answers.webUrl !== null && webOrigin(answers.webUrl) === null) problems.push('webUrl must be the address of the web, like http://localhost:3001 (http or https, no path)');
    if (answers.timeZone !== null && (typeof answers.timeZone !== 'string' || !isTimeZone(answers.timeZone))) problems.push('timeZone must be the name of a time zone, like America/Costa_Rica or UTC');
    if (!oneOf(answers.db?.type, DB_TYPES)) problems.push(`db.type must be one of ${DB_TYPES.join(', ')}`);
    if (typeof answers.db?.host !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(answers.db.host)) problems.push('db.host must be a host name or an address (letters, digits, . - : only)');
    if (!Number.isInteger(answers.db?.port) || answers.db.port < 1 || answers.db.port > 65535) problems.push('db.port must be a whole number from 1 to 65535');
    if (typeof answers.db?.name !== 'string' || !/^[A-Za-z0-9_$]{1,64}$/.test(answers.db.name)) problems.push('db.name must be 1 to 64 letters, digits, _ or $');
    if (typeof answers.db?.user !== 'string' || !/^[A-Za-z0-9_.@-]{1,80}$/.test(answers.db.user)) problems.push('db.user must be 1 to 80 letters, digits or _ . @ -');
    if (!Array.isArray(answers.modules) || answers.modules.some(name => typeof name !== 'string')) {
        problems.push('modules must be a list of module names');
    } else {
        for (const name of answers.modules) {
            if (!optional.includes(name)) problems.push(catalog.some(info => info.name === name && info.core)
                ? `the module "${name}" is core: it is always on, do not list it`
                : `there is no module "${name}" (optional modules: ${optional.join(', ')})`);
        }
    }
    if (!oneOf(answers.tenancy, ['single', 'multi'])) problems.push('tenancy must be "single" or "multi"');
    if (answers.tenancy === 'multi' && !catalog.some(info => info.name === 'organizations')) {
        problems.push('tenancy "multi" needs the module "organizations" (the companies), and this project does not have it: add the module or use tenancy "single"');
    }
    if (!oneOf(answers.shape, SAAS_SHAPES)) problems.push(`shape must be one of ${SAAS_SHAPES.join(', ')}`);
    else if (oneOf(answers.tenancy, ['single', 'multi']) && (answers.shape === 'personal') !== (answers.tenancy === 'single')) {
        problems.push(`the shape "${answers.shape}" needs tenancy "${answers.shape === 'personal' ? 'single' : 'multi'}"`);
    }
    if (typeof answers.customRoles !== 'boolean') problems.push('customRoles must be true or false');
    else if (answers.customRoles && answers.tenancy !== 'multi') problems.push('customRoles needs tenancy "multi" (the roles belong to each company)');
    if (typeof answers.directAdd !== 'boolean') problems.push('directAdd must be true or false');
    else if (answers.directAdd && answers.tenancy !== 'multi') problems.push('directAdd needs tenancy "multi" (the members belong to each company)');
    if (!oneOf(answers.supportAccess, ['off', 'read', 'write'])) problems.push('supportAccess must be "off", "read" or "write"');
    if (!oneOf(answers.trialPaymentMethod, ['end', 'start'])) problems.push('trialPaymentMethod must be "end" or "start"');
    if (!oneOf(answers.paypalRenewal, ['manual', 'automatic'])) problems.push('paypalRenewal must be "manual" or "automatic"');
    if (!Array.isArray(answers.payments) || answers.payments.some(name => !oneOf(name, PAYMENT_PROVIDERS))) problems.push(`payments must be a list with ${PAYMENT_PROVIDERS.join(', ')}`);
    if (!oneOf(answers.ai?.provider, AI_PROVIDERS)) problems.push(`ai.provider must be one of ${AI_PROVIDERS.join(', ')}`);
    if (typeof answers.ai?.model !== 'string' || answers.ai.model.trim() === '' || /\s/.test(answers.ai.model)) problems.push('ai.model must be a model name without spaces');
    if (typeof answers.ai?.credits !== 'boolean') problems.push('ai.credits must be true or false');
    if (!Number.isInteger(answers.ai?.pausePercent) || answers.ai.pausePercent < 1 || answers.ai.pausePercent > 100) problems.push('ai.pausePercent must be a whole number from 1 to 100');
    if (!oneOf(answers.ai?.embeddings, ['local', 'ai'])) problems.push('ai.embeddings must be "local" or "ai"');
    if (!oneOf(answers.cache, ['memory', 'redis'])) problems.push('cache must be "memory" or "redis"');
    if (!oneOf(answers.files, ['local', 's3'])) problems.push('files must be "local" or "s3"');
    if (!oneOf(answers.email, EMAIL_PROVIDERS)) problems.push(`email must be one of ${EMAIL_PROVIDERS.join(', ')}`);
    {
        // The same rule as the login and the setup (EMAIL_REGEX), so an administrator that is accepted here can be created
        const emailReason = emailProblem(answers.superAdminEmail, null);
        if (emailReason !== null) problems.push(`superAdminEmail must be an email address: ${emailReason}`);
    }
    return problems;
}

/** The payment providers that start on: the ones asked for, and `fake` (no account needed) when a preset turns payments on and nobody chose. */
export function effectivePayments(answers: InitAnswers): string[] {
    return answers.payments.length === 0 && presetModules(answers.preset).includes('payments') ? ['fake'] : answers.payments;
}

/** The optional modules of a shortcut (empty for custom). */
export function presetModules(preset: PresetName): readonly string[] {
    return PRESETS[preset]?.modules ?? [];
}

/**
 * The modules that end up on: the shortcut, the optional ones asked for, what they need, `credits`/`payments` as the other
 * answers say, and `organizations` (with its own dependencies) when the tenancy is `multi`: without it there are no companies.
 */
export function finalModules(answers: InitAnswers, catalog: ModuleInfo[]): { modules: string[]; added: Array<{ name: string; because: string }> } {
    const wanted = new Set([...presetModules(answers.preset), ...answers.modules]);
    if (effectivePayments(answers).length > 0 && catalog.some(info => info.name === 'payments')) wanted.add('payments');
    if (answers.ai.credits && catalog.some(info => info.name === 'credits')) wanted.add('credits');
    const available = (name: string) => catalog.some(info => info.name === name);
    const needsOrganizations = answers.tenancy === 'multi' && available('organizations') && !wanted.has('organizations');
    if (answers.tenancy === 'multi' && available('organizations')) wanted.add('organizations');
    const selection = withDependencies([...wanted].filter(available), catalog);
    return needsOrganizations
        ? { ...selection, added: [{ name: 'organizations', because: 'tenancy "multi"' }, ...selection.added] }
        : selection;
}

//*************************************** */
//   The files
//*************************************** */

/** The keys of tenshi-config.json that hold a secret: they are emptied (the .env has them). */
export const SECRET_CONFIG_PATHS = [
    'SERVER.SECRET_API_KEY', 'JWT.MAIN_TOKEN.SECRET_KEY', 'JWT.REFRESH_TOKEN.SECRET_KEY', 'JWT.FORGOT_PASS_TOKEN.SECRET_KEY',
    'JWT.REGISTER_TOKEN.SECRET_KEY', 'SUPER_ADMIN.PASSWORD', 'DB.PASSWORD', 'TWO_FACTOR.ENCRYPTION_KEY', 'WEBHOOKS.ENCRYPTION_KEY',
    'MCP.ENCRYPTION_KEY', 'UPLOADS.SIGNING_SECRET', 'PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET',
];

function setPath(target: any, dotted: string, value: unknown, onlyIfPresent = false): void {
    const keys = dotted.split('.');
    let current = target;
    for (const key of keys.slice(0, -1)) {
        if (current[key] === undefined || current[key] === null || typeof current[key] !== 'object') {
            if (onlyIfPresent) return;
            current[key] = {};
        }
        current = current[key];
    }
    const last = keys[keys.length - 1];
    if (onlyIfPresent && current[last] === undefined) return;
    current[last] = value;
}

/**
 * The sections of the configuration that belong to one optional module. The small config the installer writes has a
 * section only when its module is on: without it the framework uses its own defaults for that module.
 */
export const MODULE_SECTIONS: Readonly<Record<string, string>> = Object.freeze({
    AI: 'ai', EMBEDDINGS: 'embeddings', MATCHER: 'semantic', VECTOR: 'vector', OAUTH: 'oauth', WEBHOOKS: 'webhooks', MCP: 'mcp',
    PREFERENCES: 'preferences', PLANS: 'billing', PAYMENTS: 'payments', CREDITS: 'credits', UPLOADS: 'uploads', OPENAPI: 'openapi',
    UDC: 'udc', QUEUE: 'queue',
});

/**
 * [base] (the config that exists, or the template) with the answers in it, without secrets and small: the core sections and the
 * ones of the modules that are on. What is left out is not lost: every missing section has its defaults (normalizeConfig).
 *
 * A module that is turned on when [base] no longer has its section (the project left it out before) gets the one of [sample]: the
 * defaults alone have no profiles of the AI, no payment providers and no addresses to return to.
 */
export function buildConfig(base: any, answers: InitAnswers, catalog: ModuleInfo[], sample: any = readSampleConfig()): any {
    const config = JSON.parse(JSON.stringify(base));
    const { modules } = finalModules(answers, catalog);
    const on = (name: string) => modules.includes(name);
    // The sections of the modules that are off are not written
    for (const [section, module] of Object.entries(MODULE_SECTIONS)) {
        if (!on(module)) delete config[section];
        else if (config[section] === undefined && sample[section] !== undefined) config[section] = JSON.parse(JSON.stringify(sample[section]));
    }
    // The cache and the file storage belong to modules, but a project that chose redis or s3 keeps them
    const keepCache = on('cache') || answers.cache !== 'memory';
    const keepFiles = on('document') || on('uploads') || answers.files !== 'local';
    if (!keepCache) delete config.CACHE;
    if (!keepFiles) delete config.FILE_STORAGE;
    else if (config.FILE_STORAGE === undefined && sample.FILE_STORAGE !== undefined) config.FILE_STORAGE = JSON.parse(JSON.stringify(sample.FILE_STORAGE));

    setPath(config, 'COMPANY.NAME', answers.name);
    // The emails of a new project never carry the logo of Tenshi: without one they show the name
    if (String(config.COMPANY.LOGO ?? '').includes('/fabian7593/Tenshi')) setPath(config, 'COMPANY.LOGO', '');
    setAddresses(config, answers, on('payments'));
    // Also without billing: it is the clock of every date the web shows, not only of the periods of a plan
    if (answers.timeZone !== null) setPath(config, 'PLANS.TIMEZONE', answers.timeZone);
    setPath(config, 'DB.TYPE', answers.db.type);
    setPath(config, 'DB.HOST', answers.db.host);
    setPath(config, 'DB.PORT', answers.db.port);
    setPath(config, 'DB.NAME', answers.db.name);
    setPath(config, 'DB.USER', answers.db.user);
    setPath(config, 'SUPER_ADMIN.USER_EMAIL', answers.superAdminEmail);
    setPath(config, 'TENANCY.MODE', answers.tenancy);
    if (answers.tenancy === 'multi') {
        // The shape is a preset of switches; each one can be changed alone later (they are live: no restart)
        for (const [key, value] of Object.entries(shapeSwitches(answers.shape))) setPath(config, `TENANCY.${key}`, value);
        setPath(config, 'TENANCY.ORG_CUSTOM_ROLES', answers.customRoles);
        setPath(config, 'TENANCY.MEMBERS_DIRECT_ADD', answers.directAdd);
        setPath(config, 'TENANCY.SUPPORT_ACCESS', answers.supportAccess);
    }
    // Only what is on is written: a module the file does not name uses its default, so a module that is on by default and was not
    // chosen needs its line with false
    const switches: Record<string, boolean> = {};
    catalog.filter(info => !info.core).forEach(info => {
        if (on(info.name)) switches[info.name] = true;
        else if (info.enabledByDefault) switches[info.name] = false;
    });
    setPath(config, 'MODULES', switches);
    if (on('billing')) setPath(config, 'PLANS.TRIAL_PAYMENT_METHOD', answers.trialPaymentMethod);
    if (on('payments')) {
        const providers = effectivePayments(answers);
        PAYMENT_PROVIDERS.forEach(provider => setPath(config, `PAYMENTS.PROVIDERS.${provider.toUpperCase()}.ENABLED`, providers.includes(provider)));
        const first = providers.includes('fake') ? 'fake' : providers[0];
        if (first !== undefined) setPath(config, 'PAYMENTS.DEFAULT_PROVIDER', first);
        if (providers.includes('paypal')) setPath(config, 'PAYMENTS.PROVIDERS.PAYPAL.RENEWAL', answers.paypalRenewal);
    }
    if (on('ai')) {
        setPath(config, 'AI.PROVIDER', answers.ai.provider);
        setPath(config, 'AI.MODEL', answers.ai.model);
        // Without companies, what the product does is the business the AI keeps to: without this line it has to guess what is a matter
        // of the app (with companies, each one writes its own)
        if (answers.tenancy === 'single' && answers.description !== defaultAnswers().description) setPath(config, 'AI.RULES.DEFAULTS.BUSINESS', answers.description);
        if (on('credits')) setPath(config, 'AI.CREDITS.PAUSE_AT_PERCENT', answers.ai.pausePercent);
    }
    if (on('embeddings')) setPath(config, 'EMBEDDINGS.PROVIDER', answers.ai.embeddings);
    // The OpenAPI document: open in development, and in production only for who has the permission openapi.read. Never public.
    if (on('openapi')) setPath(config, 'OPENAPI.PRODUCTION', 'protected');
    if (keepCache) setPath(config, 'CACHE.DRIVER', answers.cache);
    if (keepFiles) setPath(config, 'FILE_STORAGE.PROVIDER', answers.files);
    setPath(config, 'EMAIL.PROVIDER', answers.email);
    SECRET_CONFIG_PATHS.forEach(secret => setPath(config, secret, '', true));
    return config;
}

/**
 * The configuration of one environment (tenshi-config.<environment>.json): [config] with what changes between environments. The
 * secrets are never in it (the .env or the variables of the server have them). Production and staging run with debugging off
 * and never with synchronize; local and dev are the development setup.
 */
export function environmentConfig(config: any, environment: string): any {
    const copy = JSON.parse(JSON.stringify(config));
    const development = environment === 'local' || environment === 'dev';
    setPath(copy, 'SERVER.IS_DEBUGGING', development);
    if (!development) setPath(copy, 'DB.SYNCHRONIZE', false);
    return copy;
}
/** One variable of the .env: [provided] is true for what the person gave (it replaces an old value with --force). */
export interface EnvEntry {
    name: string;
    value: string;
    comment?: string;
    provided: boolean;
}

/** The variables the project needs, from its answers. [random] gives the keys that nobody types. */
export function buildEnvEntries(answers: InitAnswers, secrets: InitSecrets, catalog: ModuleInfo[], random: () => string): EnvEntry[] {
    const { modules } = finalModules(answers, catalog);
    const on = (name: string) => modules.includes(name);
    const entries: EnvEntry[] = [];
    const add = (name: string, value: string, comment?: string, provided = false) => entries.push({ name, value, comment, provided });
    const key = (name: string, comment?: string) => add(name, random(), comment);
    const missing = (name: string, comment?: string) => add(name, PLACEHOLDER, comment);

    add('TENSHI_DB_PASSWORD', secrets.dbPassword !== '' ? secrets.dbPassword : PLACEHOLDER, 'The password of the database user', secrets.dbPassword !== '');
    add('TENSHI_SUPER_ADMIN_PASSWORD', secrets.superAdminPassword !== '' ? secrets.superAdminPassword : PLACEHOLDER, 'The password of the first administrator', secrets.superAdminPassword !== '');
    key('TENSHI_SECRET_API_KEY', 'Random keys made by npm run tenshi init (the tokens and the encryption of the application)');
    key('TENSHI_JWT_MAIN_SECRET');
    key('TENSHI_JWT_REFRESH_SECRET');
    key('TENSHI_JWT_FORGOT_SECRET');
    key('TENSHI_JWT_REGISTER_SECRET');
    key('TENSHI_TWO_FACTOR_ENCRYPTION_KEY');
    if (on('webhooks')) key('TENSHI_WEBHOOKS_ENCRYPTION_KEY');
    if (on('mcp')) key('TENSHI_MCP_ENCRYPTION_KEY');
    if (on('uploads')) key('TENSHI_UPLOADS_SIGNING_SECRET');
    if (on('payments')) {
        const providers = effectivePayments(answers);
        if (providers.includes('fake')) key('TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET');
        if (providers.includes('stripe')) {
            missing('TENSHI_PAYMENTS_STRIPE_SECRET_KEY', 'Stripe: the keys of your account (the dashboard)');
            missing('TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY');
            missing('TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET');
        }
        if (providers.includes('paypal')) {
            missing('TENSHI_PAYMENTS_PAYPAL_CLIENT_ID', 'PayPal: the credentials of your app');
            missing('TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET');
            missing('TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID');
        }
        if (providers.includes('tilopay')) {
            missing('TENSHI_PAYMENTS_TILOPAY_API_USER', 'Tilopay: the credentials of your account');
            missing('TENSHI_PAYMENTS_TILOPAY_API_PASSWORD');
            missing('TENSHI_PAYMENTS_TILOPAY_API_KEY');
        }
    }
    if (on('ai') && answers.ai.provider !== 'ollama') missing(`TENSHI_AI_${answers.ai.provider.toUpperCase()}_API_KEY`, `The key of ${answers.ai.provider}`);
    if (answers.email === 'smtp') {
        missing('TENSHI_EMAIL_AUTH_USER', 'The account of your SMTP server (EMAIL.HOST and EMAIL.PORT are in tenshi-config.json)');
        missing('TENSHI_EMAIL_AUTH_PASSWORD');
    }
    if (answers.email === 'resend') missing('TENSHI_EMAIL_RESEND_API_KEY', 'The key of Resend');
    if (answers.files === 's3') {
        missing('TENSHI_AWS_BUCKET_NAME', 'The bucket and the keys of S3');
        missing('TENSHI_AWS_ACCESS_KEY');
        missing('TENSHI_AWS_SECRET_ACCESS_KEY');
    }
    if (answers.cache === 'redis') missing('TENSHI_REDIS_URL', 'The URL of Redis (redis://host:6379)');
    return entries;
}

const ENV_HEADER = '# Written by npm run tenshi init. The secrets of this project: never commit this file (.gitignore has it).\n' +
    '# CHANGE_ME marks a value you still have to write. The tokens and the encryption keys are random: keep them as they are.\n';

/** The text of a new .env. */
export function formatEnv(entries: EnvEntry[]): string {
    return `${ENV_HEADER}${entries.map(entry => `${entry.comment ? `\n# ${entry.comment}\n` : ''}${formatEnvLine(entry.name, entry.value)}`).join('\n')}\n`;
}

/** The result of putting [entries] in an .env that exists. */
export interface EnvMerge {
    text: string;
    added: string[];
    replaced: string[];
    /** Provided values that were not written because the file already had the variable (no --force) */
    skipped: string[];
}

/**
 * [entries] in the .env [existing]: a variable that is missing is added at the end; one that is there keeps its value, unless
 * the person provided one now and [replace] is true. Lines and comments of the file stay as they are.
 */
export function mergeEnv(existing: string, entries: EnvEntry[], replace: boolean): EnvMerge {
    const present = parseEnvText(existing);
    let text = existing.endsWith('\n') || existing === '' ? existing : `${existing}\n`;
    const result: EnvMerge = { text, added: [], replaced: [], skipped: [] };
    for (const entry of entries) {
        if (entry.name in present) {
            if (entry.provided && present[entry.name] !== entry.value) {
                if (replace) {
                    text = text.replace(new RegExp(`^(?:export\\s+)?${entry.name}\\s*=.*$`, 'm'), () => formatEnvLine(entry.name, entry.value));
                    result.replaced.push(entry.name);
                } else {
                    result.skipped.push(entry.name);
                }
            }
            continue;
        }
        text += `${entry.comment ? `\n# ${entry.comment}\n` : ''}${formatEnvLine(entry.name, entry.value)}\n`;
        result.added.push(entry.name);
    }
    result.text = text;
    return result;
}

//*************************************** */
//   The questions
//*************************************** */

/**
 * Asks everything, one step at a time, with a recommendation for each answer. [base] has the answers so far (the flags and
 * the file): they are what Enter keeps. Returns the answers and the secrets that were typed.
 */
export async function askAnswers(prompter: Prompter, base: InitAnswers, catalog: ModuleInfo[], env: NodeJS.ProcessEnv): Promise<{ answers: InitAnswers; secrets: InitSecrets }> {
    const answers: InitAnswers = JSON.parse(JSON.stringify(base));
    const say = (text: string) => prompter.say(text);
    const optional = catalog.filter(info => !info.core);

    say('\nTenshi init: a few questions to start the project. Enter keeps the value in brackets.\n');
    say('A shortcut for the modules. Each choice says what it brings; you can turn modules on or off later (npm run tenshi module enable <name>).');
    answers.preset = await prompter.select('What kind of project is it?', PRESET_NAMES.map((name): Choice => ({
        value: name, label: PRESETS[name].label, hint: PRESETS[name].text,
    })), answers.preset) as PresetName;
    answers.name = await prompter.text('Name of the project', answers.name);
    answers.description = await prompter.text('What is it? (one line)', answers.description);
    answers.timeZone = await prompter.text('Time zone of the dates people read (the web, the emails, the reports)', answers.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);

    say('\nDatabase. With no reason to choose another one, take MariaDB: Tenshi is written and tested on it first. If your company or your server already has another engine, take that one.');
    const before = { ...answers.db };
    answers.db.type = await prompter.select('Database engine', [
        { value: 'mariadb', label: 'MariaDB', hint: 'recommended (11.7 or newer)' }, { value: 'mysql', label: 'MySQL', hint: '8 or newer; no vectors' },
        { value: 'postgres', label: 'PostgreSQL', hint: '14 or newer' }, { value: 'mssql', label: 'SQL Server', hint: '2022 or newer' },
    ], answers.db.type) as DbType;
    // The port and the user offered are the ones of the engine, unless the options or the file said others
    followEngine(answers.db, { port: before.port !== DB_DEFAULTS[before.type]?.port, user: before.user !== DB_DEFAULTS[before.type]?.user });
    answers.db.host = await prompter.text('Database host', answers.db.host);
    answers.db.port = Number(await prompter.text('Database port', String(answers.db.port)));
    answers.db.name = await prompter.text('Database name (setup creates it when it is missing)', answers.db.name);
    answers.db.user = await prompter.text('Database user', answers.db.user);
    const dbPassword = env.TENSHI_DB_PASSWORD ?? await prompter.secret('Database password (Enter to write it in .env yourself)');

    if (answers.preset === 'custom') {
        say('\nModules. Each one is a feature you can turn off; the ones another needs are turned on for you.');
        answers.modules = await prompter.multiselect('Which modules do you want?', optional.map((info): Choice => ({
            value: info.name, label: info.name,
            hint: `${info.description}${info.dependsOn.length > 0 ? ` (needs: ${info.dependsOn.join(', ')})` : ''}`,
        })), answers.modules.length > 0 ? answers.modules : optional.filter(info => info.enabledByDefault).map(info => info.name));
    } else {
        say(`\nModules of "${PRESETS[answers.preset].label}": ${PRESETS[answers.preset].text}.`);
    }
    const resolved = finalModules(answers, catalog);
    resolved.added.forEach(item => say(`  ${item.name} is turned on too: ${item.because} needs it.`));

    say('\nWhat kind of SaaS is it? The answer sets the switches of TENANCY; each one can be changed alone later (turning one off keeps the data). ' +
        'The tenancy mode itself changes later with npm run tenancy:to-multi.');
    answers.shape = await prompter.select('What kind of SaaS is it?', [
        { value: 'personal', label: 'personal', hint: 'one account, no companies (notes, personal tools): tenancy single' },
        { value: 'team', label: 'team', hint: 'a company with owner, admins and members (issue trackers, team chat): tenancy multi, seats' },
        { value: 'team-solo', label: 'team, solo plans', hint: 'the same, sold also to one person: a plan with members = 1' },
        { value: 'agency', label: 'agency', hint: 'a company that manages its own clients, each one in its workspace (marketing and support platforms): tenancy multi, seats, sub-accounts' },
    ], answers.shape) as SaasShape;
    answers.tenancy = answers.shape === 'personal' ? 'single' : 'multi';
    // Companies need the module organizations: say it now, not only in the summary at the end
    finalModules(answers, catalog).added.filter(item => item.name === 'organizations' && item.because.startsWith('tenancy')).forEach(item => say(`  ${item.name} is turned on too: ${item.because} needs it.`));
    answers.customRoles = answers.tenancy === 'multi'
        ? await prompter.confirm('May each company edit the role templates and create its own roles (TENANCY.ORG_CUSTOM_ROLES)?', answers.customRoles)
        : false;
    answers.directAdd = answers.tenancy === 'multi'
        ? await prompter.confirm('Does each company own its accounts (an internal tool), so it may add an existing account without an invitation (TENANCY.MEMBERS_DIRECT_ADD)? A public SaaS says no.', answers.directAdd)
        : false;
    if (answers.tenancy === 'multi') {
        answers.supportAccess = await prompter.select('What may your support team do when it enters a company with a reason (TENANCY.SUPPORT_ACCESS)?', [
            { value: 'read', label: 'read', hint: 'it sees what the owner sees and changes nothing (the usual choice for a public SaaS)' },
            { value: 'write', label: 'write', hint: 'it may also fix things like the owner, except hand the company over or close it' },
            { value: 'off', label: 'off', hint: 'nobody enters a company (strict privacy contracts)' },
        ], answers.supportAccess) as InitAnswers['supportAccess'];
    } else {
        answers.supportAccess = 'read';
    }
    if (resolved.modules.includes('billing')) {
        answers.trialPaymentMethod = await prompter.select('When do you ask for the card of a free trial (PLANS.TRIAL_PAYMENT_METHOD)?', [
            { value: 'end', label: 'end', hint: 'the trial starts with no card and the owner adds one before it ends (the usual choice: more people try it)' },
            { value: 'start', label: 'start', hint: 'the card is saved when the trial starts and charged when it ends (fewer trials, more of them pay)' },
        ], answers.trialPaymentMethod) as InitAnswers['trialPaymentMethod'];
    } else {
        answers.trialPaymentMethod = 'end';
    }

    if (resolved.modules.includes('payments')) {
        say('\nPayments. "fake" needs no account (development); "manual" is a bank transfer you confirm. The keys of the others go in .env, never here.');
        answers.payments = await prompter.multiselect('Payment providers', PAYMENT_PROVIDERS.map((provider): Choice => ({ value: provider, label: provider })),
            effectivePayments(answers).length > 0 ? effectivePayments(answers) : ['fake']);
        if (effectivePayments(answers).includes('paypal')) {
            answers.paypalRenewal = await prompter.select('How does a recurring plan renew with PayPal (PAYMENTS.PROVIDERS.PAYPAL.RENEWAL)?', [
                { value: 'manual', label: 'manual', hint: 'the customer pays each period and gets a reminder (the usual choice: no card is stored, fits markets that prefer to pay each time)' },
                { value: 'automatic', label: 'automatic', hint: 'PayPal charges each period by itself with its subscription (less friction; needs a PayPal plan per price)' },
            ], answers.paypalRenewal) as InitAnswers['paypalRenewal'];
        } else {
            answers.paypalRenewal = 'manual';
        }
    }
    if (resolved.modules.includes('ai')) {
        say('\nAI. "ollama" runs on your machine for free; the other providers need a key (it goes in .env).');
        answers.ai.provider = await prompter.select('AI provider', AI_PROVIDERS.map((provider): Choice => ({ value: provider, label: provider, hint: provider === 'ollama' ? 'free, local' : 'needs a key' })), answers.ai.provider);
        answers.ai.model = await prompter.text('AI model', base.ai.provider === answers.ai.provider ? answers.ai.model : AI_DEFAULT_MODELS[answers.ai.provider]);
        answers.ai.credits = await prompter.confirm('Count AI credits per user (the module credits: a user is paused when the credits run out)?', answers.ai.credits);
        if (answers.ai.credits) {
            answers.ai.pausePercent = Number(await prompter.text('Pause the AI when this percent of the credits is used', String(answers.ai.pausePercent)));
        }
    }
    if (resolved.modules.includes('embeddings')) {
        say('\nEmbeddings (search by meaning). "local" is free and private but needs a model of about 240 MB (npm run embeddings:download). ' +
            '"ai" SENDS every text to your AI provider and SPENDS its tokens and credits.');
        answers.ai.embeddings = await prompter.select('Embeddings', [
            { value: 'local', label: 'local', hint: 'recommended: free, private' }, { value: 'ai', label: 'ai', hint: 'costs money per text' },
        ], answers.ai.embeddings) as InitAnswers['ai']['embeddings'];
    }

    say('\nInfrastructure. memory / local / log need nothing else; the others need keys in .env.');
    answers.cache = await prompter.select('Cache', [
        { value: 'memory', label: 'memory', hint: 'recommended for one process' }, { value: 'redis', label: 'redis', hint: 'shared by several processes' },
    ], answers.cache) as InitAnswers['cache'];
    answers.files = await prompter.select('File storage', [
        { value: 'local', label: 'local', hint: 'a folder of the server' }, { value: 's3', label: 's3', hint: 'AWS S3 or compatible' },
    ], answers.files) as InitAnswers['files'];
    answers.email = await prompter.select('Email', [
        { value: 'log', label: 'log', hint: 'writes the emails to the log: good to start' }, { value: 'smtp', label: 'smtp' }, { value: 'resend', label: 'resend' },
    ], answers.email) as InitAnswers['email'];

    say('\nEnvironments. Each one gets its own file, tenshi-config.<environment>.json, with no secrets (TENSHI_ENV picks it; npm run tenshi config check checks it for CI/CD).');
    answers.environments = await prompter.multiselect('Which environments do you want files for?', ENVIRONMENT_CHOICES.map((choice): Choice => ({
        value: choice.name, label: choice.name, hint: choice.hint,
    })), answers.environments.length > 0 ? answers.environments : ['local', 'prod']);

    say('\nThe first administrator.');
    answers.superAdminEmail = await prompter.text('Email of the super administrator', answers.superAdminEmail);
    const superAdminPassword = env.TENSHI_SUPER_ADMIN_PASSWORD ?? await prompter.secret('Password of the super administrator (Enter to write it in .env yourself)');
    return { answers, secrets: { dbPassword, superAdminPassword } };
}

//*************************************** */
//   Running it
//*************************************** */

/** What runInit needs from the outside (a test gives its own). */
export interface InitIO {
    /** The project folder: tenshi-config.json and .env go here */
    root: string;
    log: (line: string) => void;
    env: NodeJS.ProcessEnv;
    catalog: () => Promise<ModuleInfo[]>;
    /** The questions (null: no terminal; init needs --yes then) */
    prompter: Prompter | null;
    /** npm run setup; returns the exit code */
    runSetup: (root: string, yes: boolean) => number;
    /** The random keys */
    random?: () => string;
    now?: () => Date;
}

export const randomKey = (): string => crypto.randomBytes(32).toString('hex');

export const INIT_HELP = [
    'npm run tenshi init: the installer (asks step by step; writes tenshi-config.json and .env; runs npm run setup).',
    '',
    'Without questions:',
    '  npm run tenshi init -- --yes [options]',
    '  npm run tenshi init -- --answers=answers.json [--yes]',
    '',
    'Options (every one is optional):',
    '  --name --description                       identity of the project',
    '  --port=3000 --web-url=http://localhost:3001   where the server and the web run (every address of the file follows them)',
    '  --timezone=America/Costa_Rica              the clock of the dates people read: the web, the emails, the reports (without it, UTC)',
    '  --db-type=mariadb|mysql|postgres|mssql --db-host --db-port --db-name --db-user   (each engine brings its own port and user)',
    '  --modules=a,b,c                            optional modules that are on (their dependencies are turned on too)',
    '  --tenancy=single|multi                     multi also turns on the module organizations (and what it needs); it stops if the project has no such module',
    '  --shape=personal|team|team-solo|agency     what kind of SaaS: sets the tenancy and the switches (team: SIGNUP_CREATES_ORGANIZATION, SEATS);',
    '                                             without it, single is personal and multi is team',
    '  --custom-roles=true|false                  multi only: each company edits role templates and makes its own roles (TENANCY.ORG_CUSTOM_ROLES)',
    '  --support-access=off|read|write            multi only: what the super admin may do on a support visit inside a company (TENANCY.SUPPORT_ACCESS; default read)',
    '  --trial-payment-method=end|start           billing only: when the card of a free trial is asked (PLANS.TRIAL_PAYMENT_METHOD; default end)',
    '  --direct-add=true|false                    multi only: a company adds an existing account without an invitation (TENANCY.MEMBERS_DIRECT_ADD; default false)',
    '  --preset=basic|saas|saas-ai|custom         the shortcut: basic = core + email, notification, preferences, openapi; saas = basic + billing,',
    '                                             payments, organizations; saas-ai = saas + ai, credits, prompts, rag, uploads; custom = --modules decides',
    '  --environments=local,dev,staging,prod      write tenshi-config.<environment>.json for each (no secrets)',
    '  --paypal-renewal=manual|automatic          payments with paypal only: how a recurring plan renews with PayPal (PAYMENTS.PROVIDERS.PAYPAL.RENEWAL; default manual)',
    '  --payments=fake,manual,stripe,paypal,tilopay',
    '  --ai-provider=ollama|openai|anthropic|gemini --ai-model --credits=true|false --credits-pause=90 --embeddings=local|ai',
    '  --cache-driver=memory|redis  --file-storage=local|s3  --email-provider=smtp|resend|log',
    '  --super-admin-email=admin@example.com',
    '  --yes         do not ask: use the options, the answers file and the defaults',
    '  --force       replace tenshi-config.json (a backup is kept) and the values of .env you provide again',
    '  --no-setup    do not run npm run setup at the end',
    '  --dry-run     show what would be written and write nothing',
    '',
    'NO OPTION TAKES A SECRET (--db-password and the like are refused). The passwords are typed at the hidden prompt,',
    'or read from TENSHI_DB_PASSWORD / TENSHI_SUPER_ADMIN_PASSWORD in the environment, or you write them in .env.',
    'The answers file has the shape of the answers (see automation/specs/init-answers.example.json) and never a secret.',
].join('\n');

/**
 * The installer. Returns the exit code. [args] are the options after "init". Never prints a secret.
 */
export async function runInit(args: string[], io: InitIO): Promise<number> {
    const flags = parseInitArgs(args, io.env);
    if (flags.help) {
        io.log(INIT_HELP);
        return 0;
    }
    const catalog = await io.catalog();
    const now = (io.now ?? (() => new Date()))();
    const configFile = path.join(io.root, 'tenshi-config.json');
    const envFile = path.join(io.root, ENV_FILE_NAME);

    let answers = mergeAnswers(defaultAnswers(), flags.answersFile ? readAnswersFile(flags.answersFile) : {}, flags.preset);
    const secrets: InitSecrets = { dbPassword: io.env.TENSHI_DB_PASSWORD ?? '', superAdminPassword: io.env.TENSHI_SUPER_ADMIN_PASSWORD ?? '' };
    // The identity of an existing project is what Enter keeps
    const interactive = !flags.yes;
    if (interactive) {
        if (io.prompter === null) {
            throw new InitError(['There is no terminal to ask the questions in: use --yes with the options (or --answers=file.json), see npm run tenshi init -- --help']);
        }
        const asked = await askAnswers(io.prompter, answers, catalog, io.env);
        answers = asked.answers;
        secrets.dbPassword = asked.secrets.dbPassword;
        secrets.superAdminPassword = asked.secrets.superAdminPassword;
    }
    const problems = validateAnswers(answers, catalog);
    if (problems.length > 0) throw new InitError(problems);

    // What is written
    if (!fs.existsSync(configFile)) throw new InitError([`${configFile} does not exist: run init in the folder of a Tenshi project`]);
    const existingConfigText = fs.readFileSync(configFile, 'utf8');
    const config = buildConfig(JSON.parse(existingConfigText), answers, catalog);
    const configText = `${JSON.stringify(config, null, 4)}\n`;
    const entries = buildEnvEntries(answers, secrets, catalog, io.random ?? randomKey);
    const { modules, added } = finalModules(answers, catalog);

    const configChanged = configText !== existingConfigText;
    let replaceConfig = flags.force;
    if (configChanged && !replaceConfig && interactive && io.prompter !== null) {
        replaceConfig = await io.prompter.confirm('tenshi-config.json exists. Replace it (a backup is kept)?', true);
    }
    if (configChanged && !replaceConfig) {
        throw new InitError([
            'tenshi-config.json already exists and is different from what these answers write: nothing was changed.',
            'Use --force to replace it (a backup tenshi-config.json.bak-<time> is kept), or run init with the answers that match it.',
        ]);
    }

    io.log('');
    io.log(`Project:   ${answers.name} (${answers.db.type} ${answers.db.host}:${answers.db.port}/${answers.db.name}, tenancy ${answers.tenancy}${answers.tenancy === 'multi' ? `, shape ${answers.shape}` : ''})`);
    io.log(`Modules:   ${modules.join(', ') || '(only the core ones)'}`);
    added.forEach(item => io.log(`           ${item.name} was turned on because ${item.because} needs it`));
    if (effectivePayments(answers).length > 0 && modules.includes('payments')) io.log(`Payments:  ${effectivePayments(answers).join(', ')}`);
    if (modules.includes('ai')) io.log(`AI:        ${answers.ai.provider} ${answers.ai.model}${modules.includes('credits') ? `, credits (pause at ${answers.ai.pausePercent}%)` : ''}`);
    if (modules.includes('embeddings')) {
        io.log(`Embeddings: ${answers.ai.embeddings}${answers.ai.embeddings === 'ai' ? ' (WARNING: every text is sent to the AI provider and costs tokens)' : ''}`);
    }
    io.log(`Cache ${answers.cache}, files ${answers.files}, email ${answers.email}; first administrator ${answers.superAdminEmail}`);
    if (answers.environments.length > 0) io.log(`Environments: ${answers.environments.join(', ')} (tenshi-config.<environment>.json)`);
    // The files of the environments: a file that exists is never replaced without --force
    const environmentFiles = answers.environments.map(name => {
        const file = path.join(io.root, environmentConfigFile(name));
        const text = `${JSON.stringify(environmentConfig(config, name), null, 4)}\n`;
        const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        return { name, file, text, state: current === null ? 'new' : current === text ? 'same' : flags.force ? 'replace' : 'keep' } as const;
    });

    const envExists = fs.existsSync(envFile);
    const merge = envExists ? mergeEnv(fs.readFileSync(envFile, 'utf8'), entries, flags.force) : null;
    const envText = merge ? merge.text : formatEnv(entries);
    const envChanged = !envExists || (merge !== null && (merge.added.length > 0 || merge.replaced.length > 0));

    if (flags.dryRun) {
        io.log(`\nDry run: tenshi-config.json would ${configChanged ? 'be written' : 'stay as it is'}, .env would ${!envExists ? 'be created' : envChanged ? 'get new variables' : 'stay as it is'}. Nothing was written.`);
        environmentFiles.filter(item => item.state === 'new' || item.state === 'replace').forEach(item => io.log(`${path.basename(item.file)} would be written.`));
        return 0;
    }

    if (configChanged) {
        const copy = backupFile(configFile, now);
        fs.writeFileSync(configFile, configText);
        io.log(`\nWrote tenshi-config.json (the old one is in ${path.basename(copy)}).`);
    } else {
        io.log('\ntenshi-config.json is already as these answers say.');
    }
    for (const item of environmentFiles) {
        const name = path.basename(item.file);
        if (item.state === 'same') continue;
        if (item.state === 'keep') {
            io.log(`${name} exists and is different: left as it is (--force replaces it and keeps a backup).`);
            continue;
        }
        if (item.state === 'replace') backupFile(item.file, now);
        fs.writeFileSync(item.file, item.text);
        io.log(`Wrote ${name} (no secrets${item.name === 'local' ? '; it is not committed' : '; commit it'}).`);
    }
    if (!envExists) {
        fs.writeFileSync(envFile, envText, { mode: 0o600 });
        io.log('Wrote .env (the secrets; it is not committed).');
    } else if (envChanged) {
        if (flags.force && merge!.replaced.length > 0) backupFile(envFile, now);
        fs.writeFileSync(envFile, envText);
        io.log(`Updated .env: ${merge!.added.length} variable(s) added${merge!.replaced.length > 0 ? `, ${merge!.replaced.join(', ')} replaced (a backup was kept)` : ''}.`);
    } else {
        io.log('.env already has every variable.');
    }
    if (merge && merge.skipped.length > 0) io.log(`Left as they are in .env (use --force to replace them): ${merge.skipped.join(', ')}.`);
    updatePackageIdentity(io.root, answers, io.log);

    // What the .env still asks the person to write (the file as it is now, not as this run would have written it)
    const finalEnv = parseEnvText(fs.readFileSync(envFile, 'utf8'));
    const stillMissing = entries.map(entry => entry.name).filter(name => finalEnv[name] === PLACEHOLDER);
    const blocking = stillMissing.filter(name => name === 'TENSHI_DB_PASSWORD' || name === 'TENSHI_SUPER_ADMIN_PASSWORD');
    let setupDone = false;
    if (flags.noSetup) {
        io.log('\nSetup was not run (--no-setup).');
    } else if (blocking.length > 0) {
        io.log(`\nSetup was not run: ${blocking.join(' and ')} still say ${PLACEHOLDER} in .env. Write them there yourself, then run npm run setup.`);
    } else {
        io.log('\nnpm run setup ...');
        const code = io.runSetup(io.root, flags.yes);
        if (code !== 0) {
            io.log('Setup failed: read its message above, fix the cause (is the database server running?) and run npm run setup again.');
            return code;
        }
        setupDone = true;
    }

    io.log('\nNext steps:');
    let step = 1;
    if (stillMissing.length > 0) io.log(`  ${step++}. Open .env and write the values that say ${PLACEHOLDER}: ${stillMissing.join(', ')}. Only you type them; nobody else needs them.`);
    if (!setupDone) io.log(`  ${step++}. npm run setup           creates the database and the tables, and the first administrator`);
    io.log(`  ${step++}. npm run dev             starts the server (GET /health)`);
    if (answers.environments.length > 0) io.log(`  ${step++}. TENSHI_ENV=${answers.environments[answers.environments.length - 1]} picks tenshi-config.<environment>.json; npm run tenshi config check -- --env=<environment> checks one (no values printed)`);
    io.log(`  ${step++}. npm run tenshi generate -- --spec <file.json>   builds a feature from a spec (examples in automation/specs/examples)`);
    io.log(`  ${step}. npm run tenshi -- --help   lists every command`);
    return 0;
}

/** package.json still named "tenshijs" gets the name and the description of the project (nothing else changes). */
function updatePackageIdentity(root: string, answers: InitAnswers, log: (line: string) => void): void {
    const file = path.join(root, 'package.json');
    if (!fs.existsSync(file)) return;
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (pkg.name !== 'tenshijs') return;
    pkg.name = answers.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '') || 'my-project';
    pkg.description = answers.description;
    fs.writeFileSync(file, `${JSON.stringify(pkg, null, 4)}\n`);
    log(`Set the name and the description of package.json (${pkg.name}).`);
}

/** The script of `npm run setup`, from the root of the project (a test checks that it exists). */
export const SETUP_SCRIPT = path.join('tenshi', 'cli', 'setup.ts');

/** Runs npm run setup in a new process. Returns its exit code. */
export function runSetupProcess(root: string, yes: boolean): number {
    const result = spawnSync(process.execPath, [
        require.resolve('ts-node/dist/bin.js'), '--transpile-only', '-r', 'tsconfig-paths/register', SETUP_SCRIPT, ...(yes ? ['--yes'] : []),
    ], { cwd: root, stdio: 'inherit', env: process.env });
    return result.status ?? 1;
}

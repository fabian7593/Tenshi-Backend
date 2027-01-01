import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { runConfigCommand } from '@TenshiJS/config/ConfigCommand';
import { backupFile, configText, fileStamp } from '@TenshiJS/config/ConfigFile';
import { ConfigWriteError, readConfigValues, setConfigValues, typedValue } from '@TenshiJS/config/ConfigWrite';
import { isSecretPath, isSecretValue, secretKeyIn } from '@TenshiJS/config/SecretNames';
import { SAMPLE_CONFIG_FILE } from '../support/testConfig';

/*
    npm run tenshi config set and config get: the keys they take, the values the server would not read as written, the checks of the
    start before anything is written, the copy of the old file, and that a secret is never read, written or printed. Every test works
    on a copy of the sample configuration in a temporary folder.
*/

const TEMPLATE = fs.readFileSync(SAMPLE_CONFIG_FILE, 'utf8');
const SECRET = 'Made-up-secret-value-for-the-tests-0123456789';
const NOW = new Date(2026, 11, 10, 15, 30, 45);

let dir: string;
const file = (name = 'tenshi-config.json') => path.join(dir, name);
const read = (name?: string) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const options = (extra: Record<string, unknown> = {}) => ({ env: {} as NodeJS.ProcessEnv, searchDirs: [dir], ...extra });
const set = (assignments: string[], extra: Record<string, unknown> = {}) => setConfigValues({ ...options(extra), assignments, now: NOW });
const get = (keys: string[], extra: Record<string, unknown> = {}) => readConfigValues({ ...options(extra), keys });

/** The reasons of a refusal, one per line. */
function refusal(work: () => unknown): string {
    try {
        work();
    } catch (error) {
        expect(error).toBeInstanceOf(ConfigWriteError);
        return (error as ConfigWriteError).message;
    }
    throw new Error('it was not refused');
}

beforeAll(() => { loadAppModules(); });
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-set-'));
    fs.writeFileSync(file(), TEMPLATE);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('config set', () => {
    it('writes the keys with the type they have, shows before and after, and keeps a copy of the old file', () => {
        const result = set(['TENANCY.SEATS=false', 'PLANS.GRACE_DAYS=5', 'PLANS.RETRY_DAYS=1,3', 'PREFERENCES.LANGUAGES=en,es', 'PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME=Example = Co']);
        expect(result.changes.map(change => [change.key, change.before, change.after])).toEqual([
            ['TENANCY.SEATS', true, false], ['PLANS.GRACE_DAYS', 3, 5], ['PLANS.RETRY_DAYS', [1, 2], [1, 3]],
            ['PREFERENCES.LANGUAGES', ['en', 'es', 'pt-BR', 'zh-CN', 'ja'], ['en', 'es']], ['PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME', '', 'Example = Co'],
        ]);
        expect(result).toMatchObject({ file: 'tenshi-config.json', written: true, backup: 'tenshi-config.json.bak-20261210153045' });
        expect(read()).toMatchObject({ TENANCY: { SEATS: false, MODE: 'single' }, PLANS: { GRACE_DAYS: 5, RETRY_DAYS: [1, 3] }, PREFERENCES: { LANGUAGES: ['en', 'es'] } });
        expect(fs.readFileSync(file(result.backup as string), 'utf8')).toBe(TEMPLATE);
        // Nothing else of the file changes
        const expected = JSON.parse(TEMPLATE);
        Object.assign(expected.TENANCY, { SEATS: false });
        Object.assign(expected.PLANS, { GRACE_DAYS: 5, RETRY_DAYS: [1, 3] });
        expected.PREFERENCES.LANGUAGES = ['en', 'es'];
        expected.PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME = 'Example = Co';
        expect(read()).toEqual(expected);
    });

    it('--dry-run and a value that is there already write nothing', () => {
        expect(set(['TENANCY.SEATS=false'], { dryRun: true })).toMatchObject({ written: false, backup: null, changes: [{ key: 'TENANCY.SEATS' }] });
        expect(set(['TENANCY.SEATS=true'])).toMatchObject({ written: false, backup: null, changes: [], unchanged: ['TENANCY.SEATS'] });
        expect(fs.readdirSync(dir)).toEqual(['tenshi-config.json']);
        expect(fs.readFileSync(file(), 'utf8')).toBe(TEMPLATE);
    });

    it('--env picks the file of the environment, and a small file gets the key it did not have', () => {
        fs.writeFileSync(file('tenshi-config.staging.json'), JSON.stringify({ TENANCY: { MODE: 'multi' } }, null, 2));
        const result = set(['TENANCY.SUB_ACCOUNTS=true', 'PAYMENTS.PROVIDERS.STRIPE.ENABLED=true'], { environment: 'staging' });
        expect(result.file).toBe('tenshi-config.staging.json');
        expect(result.changes[0]).toMatchObject({ before: false, beforeIsDefault: true, after: true });
        expect(fs.readFileSync(file('tenshi-config.staging.json'), 'utf8')).toBe(JSON.stringify(
            { TENANCY: { MODE: 'multi', SUB_ACCOUNTS: true }, PAYMENTS: { PROVIDERS: { STRIPE: { ENABLED: true } } } }, null, 2));
        expect(fs.readFileSync(file(), 'utf8')).toBe(TEMPLATE);
        expect(refusal(() => set(['TENANCY.SEATS=false'], { environment: 'qa' }))).toContain('tenshi-config.qa.json does not exist');
        expect(refusal(() => set(['TENANCY.SEATS=false'], { environment: '../x' }))).toContain('lower case word');
    });

    it('a way to sign in, or an AI provider, that the file does not have is added with its parts, and never its secret', () => {
        fs.writeFileSync(file('tenshi-config.staging.json'), JSON.stringify({ TENANCY: { MODE: 'multi' } }, null, 2));
        set(['OAUTH.PROVIDERS.GOOGLE.ENABLED=true', 'OAUTH.PROVIDERS.GOOGLE.CLIENT_ID=made-up.apps.example', 'OAUTH.PROVIDERS.GOOGLE.SCOPES=["openid","email"]',
            'OAUTH.PROVIDERS.GOOGLE.REDIRECT_URI=https://api.example.com/auth/oauth/google/callback', 'AI.PROVIDERS.my-server.BASE_URL=http://127.0.0.1:8000'], { environment: 'staging' });
        const written = read('tenshi-config.staging.json');
        expect(written.OAUTH.PROVIDERS).toEqual({ GOOGLE: { ENABLED: true, CLIENT_ID: 'made-up.apps.example', SCOPES: ['openid', 'email'],
            REDIRECT_URI: 'https://api.example.com/auth/oauth/google/callback' } });
        expect(written.AI.PROVIDERS).toEqual({ 'my-server': { BASE_URL: 'http://127.0.0.1:8000' } });
        expect(refusal(() => set([`OAUTH.PROVIDERS.GOOGLE.CLIENT_SECRET=${SECRET}`], { environment: 'staging' }))).not.toContain(SECRET);
        expect(refusal(() => set(['OAUTH.PROVIDERS.GOOGLE.CLIENTID=x'], { environment: 'staging' }))).toContain('is not a key');
        expect(refusal(() => set(['OAUTH.PROVIDERS.GOOGLE.ENABLED=maybe'], { environment: 'staging' }))).toContain('OAUTH.PROVIDERS.GOOGLE.ENABLED');
    });

    it('a key that looks like a secret is refused, by its name, inside a group or inside an address, and its value is never in the message', () => {
        const all = refusal(() => set([
            `DB.PASSWORD=${SECRET}`, `JWT.MAIN_TOKEN.SECRET_KEY=${SECRET}`, `PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY=${SECRET}`, `TWO_FACTOR.ENCRYPTION_KEY=${SECRET}`,
            `AI.PROVIDERS.OPENAI.API_KEY=${SECRET}`, `PAYMENTS.PROVIDERS={"STRIPE":{"WEBHOOK_SECRET":"${SECRET}"}}`, `PAYMENTS.RETURN_URL=https://someone:${SECRET}@example.com`,
        ]));
        expect(all.split('\n')).toHaveLength(7);
        expect(all).toContain('TENSHI_DB_PASSWORD');
        expect(all).toContain('TENSHI_PAYMENTS_STRIPE_SECRET_KEY');
        expect(all).toContain('PAYMENTS.PROVIDERS.STRIPE.WEBHOOK_SECRET looks like a secret');
        expect(all).not.toContain(SECRET);
        expect(fs.readFileSync(file(), 'utf8')).toBe(TEMPLATE);
    });

    it('a number or a switch with the name of a secret is not one: it is written and shown', () => {
        expect(set(['AUTH.PASSWORD_POLICY.MIN_LENGTH=12', 'JWT.REFRESH_TOKEN.ROTATE=true']).written).toBe(true);
        expect(read().AUTH.PASSWORD_POLICY.MIN_LENGTH).toBe(12);
        expect(get(['AUTH.PASSWORD_POLICY']).map(item => item.key)).toContain('AUTH.PASSWORD_POLICY.MIN_LENGTH');
        // The type is the one of Tenshi: a password written as a number in the file is still a password
        fs.writeFileSync(file(), JSON.stringify({ ...JSON.parse(TEMPLATE), DB: { ...JSON.parse(TEMPLATE).DB, PASSWORD: 12345678 } }));
        expect(refusal(() => get(['DB.PASSWORD']))).toContain('looks like a secret');
        expect(JSON.stringify(get(['DB']))).not.toContain('12345678');
    });

    it('a key that does not exist says the ones of its group', () => {
        expect(refusal(() => set(['TENANCY.SEAT=true']))).toMatch(/TENANCY\.SEAT is not a key of the configuration; TENANCY has: .*MODE.*SEATS/);
        expect(refusal(() => set(['TENANCI.SEATS=true']))).toContain('is not a key');
        expect(refusal(() => set(['MODULES.nothing=true']))).toContain('is not a key');
        expect(refusal(() => set(['PAYMENTS.PROVIDERS.STRIPE.ENABELD=true']))).toContain('is not a key');
        expect(refusal(() => set(['a b=1']))).toContain('written with dots');
        expect(refusal(() => set(['__proto__.polluted=1', 'TENANCY.constructor.x=1']))).toContain('written with dots');
        expect(refusal(() => set(['TENANCY.SEATS']))).toContain('KEY=value');
        expect(({} as any).polluted).toBeUndefined();
    });

    it('a value the server would read as another one is refused and says what it would read', () => {
        expect(refusal(() => set(['PLANS.TIMEZONE=Mars']))).toContain('it would read "UTC"');
        expect(refusal(() => set(['TENANCY.ORG_BRANDING=full']))).toContain('it would read "off"');
        expect(refusal(() => set(['PLANS.GRACE_DAYS=abc']))).toContain('must be a number');
        expect(refusal(() => set(['PLANS.GRACE_DAYS=-1']))).toContain('it would read 3');
        expect(refusal(() => set(['TENANCY.SEATS=maybe']))).toContain('must be true or false');
        expect(refusal(() => set(['TENANCY=multi']))).toContain('must be a JSON object, or set one of its keys');
    });

    it('a NEW problem of the start refuses the change; the switches that need each other go together', () => {
        expect(refusal(() => set(['TENANCY.MODE=triple']))).toContain('must be "single" or "multi"');
        expect(refusal(() => set(['TENANCY.CUSTOM_DOMAINS=true']))).toContain('ORG_BRANDING');
        expect(refusal(() => set(['PREFERENCES.LANGUAGES=es,ja']))).toContain('DEFAULT_LANGUAGE');
        expect(refusal(() => set(['PAYMENTS.RECEIPTS.FONTS.ja=fonts/nothing.ttf']))).toContain('does not exist');
        const together = set(['TENANCY.MODE=multi', 'TENANCY.ORG_BRANDING=white_label', 'TENANCY.CUSTOM_DOMAINS=true', 'TENANCY.CUSTOM_DOMAIN_TARGET=domains.example.com']);
        expect(together.written).toBe(true);
        expect(together.changes.filter(change => change.restart).map(change => change.key)).toEqual(['TENANCY.MODE']);
    });

    it('a problem the file had already does not stop another change', () => {
        const broken = JSON.parse(TEMPLATE);
        broken.TENANCY.SUB_ACCOUNT_BILLING = 'both';
        broken.TENANCY.MODE = 'multi';
        fs.writeFileSync(file(), JSON.stringify(broken, null, 4));
        expect(set(['PLANS.GRACE_DAYS=5']).written).toBe(true);
        expect(set(['TENANCY.SUB_ACCOUNT_BILLING=each']).written).toBe(true);
    });

    it('a file that is not JSON is never replaced, and a variable that wins over the file is named', () => {
        fs.writeFileSync(file(), '{ "TENANCY": ');
        expect(refusal(() => set(['TENANCY.SEATS=false']))).toContain('not valid JSON');
        fs.writeFileSync(file(), TEMPLATE);
        expect(set(['TENANCY.SEATS=false'], { env: { TENSHI__TENANCY__SEATS: 'true' }, dryRun: true }).warnings)
            .toContain('TENANCY.SEATS: the variable TENSHI__TENANCY__SEATS is set and wins over the file');
    });

    it('every key of tenshi-config.json that is not a secret can be written with the value it has', () => {
        const leaves = (value: any, key: string): string[] => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
            ? Object.entries(value).flatMap(([name, inner]) => name.startsWith('_') || name === '//' ? [] : leaves(inner, key === '' ? name : `${key}.${name}`)) : [key];
        const raw = JSON.parse(TEMPLATE);
        const valueAt = (key: string) => key.split('.').reduce((value: any, name) => value[name], raw);
        const keys = leaves(raw, '').filter(key => !isSecretPath(key) && !key.startsWith('AI.PROVIDERS') && secretKeyIn(valueAt(key)) === null);
        expect(keys.length).toBeGreaterThan(200);
        const unknown = keys.filter(key => { try { get([key]); return false; } catch { return true; } });
        expect(unknown).toEqual([]);
        // The groups a person sets from a skill, one by one, from a file that does not have them
        fs.writeFileSync(file(), '{}');
        const settable = keys.filter(key => /^(TENANCY|PLANS|PAYMENTS|CREDITS|PREFERENCES)\./.test(key)
            && !['TENANCY.MEMBER_ROLE'].includes(key) && !/^PAYMENTS\.(DEFAULT_PROVIDER)$/.test(key));
        const refused = settable.filter(key => {
            const value = valueAt(key);
            try { set([`${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`], { dryRun: true }); return false; } catch { return true; }
        });
        expect(refused).toEqual([]);
    });
});

describe('config get', () => {
    it('shows a value, or a whole group without its secrets, and says which ones are the default', () => {
        fs.writeFileSync(file(), JSON.stringify({ TENANCY: { MODE: 'multi' }, DB: { HOST: 'localhost', PASSWORD: SECRET }, CACHE: { REDIS: { URL: `redis://:${SECRET}@host:6379` } } }));
        expect(get(['TENANCY.MODE', 'TENANCY.SEATS'])).toEqual([
            { key: 'TENANCY.MODE', value: 'multi', isDefault: false, variable: null }, { key: 'TENANCY.SEATS', value: true, isDefault: true, variable: null },
        ]);
        const group = get(['DB', 'PAYMENTS', 'JWT', 'CACHE']);
        expect(JSON.stringify(group)).not.toContain(SECRET);
        expect(group.filter(item => isSecretPath(item.key)).map(item => typeof item.value).filter(type => type !== 'number' && type !== 'boolean')).toEqual([]);
        expect(group.map(item => item.key)).toEqual(expect.arrayContaining(['DB.HOST', 'PAYMENTS.CURRENCY']));
        expect(refusal(() => get(['DB.PASSWORD']))).toContain('never reads or writes one');
        expect(refusal(() => get(['NOTHING']))).toContain('the sections are');
    });
});

describe('the command', () => {
    let lines: string[];
    const log = (line: string) => { lines.push(line); };
    const run = (args: string[], env: Record<string, string> = {}) => {
        lines = [];
        return runConfigCommand(args, { TENSHI_CONFIG: file(), ...env } as any, log);
    };

    it('prints before -> after, and exits with 1 on a refusal', () => {
        expect(run(['set', 'TENANCY.SEATS=false', '--dry-run'])).toBe(0);
        expect(lines).toEqual(['Tenshi config set: tenshi-config.json', '  TENANCY.SEATS: true -> false', 'Dry run: nothing was written.']);
        expect(run(['set', 'TENANCY.MODE=multi', 'MODULES.credits=true', '--dry-run'])).toBe(0);
        expect(lines.join('\n')).toMatch(/reads TENANCY\.MODE when it starts[\s\S]*npm run setup[\s\S]*tenancy:to-multi/);
        expect(run(['set', `DB.PASSWORD=${SECRET}`])).toBe(1);
        expect(lines.join('\n')).toMatch(/REFUSED[\s\S]*Nothing was written/);
        expect(lines.join('\n')).not.toContain(SECRET);
        expect(run(['set', 'TENANCY.SEATS=false'])).toBe(0);
        expect(lines[lines.length - 1]).toMatch(/^Written\. The old file is tenshi-config\.json\.bak-\d{14}\.$/);
        expect(run(['get', 'TENANCY.SEATS'])).toBe(0);
        expect(lines).toEqual(['TENANCY.SEATS = false']);
    });

    it('a --dry-run that npm kept for itself (the "--" was forgotten) is still a dry run', () => {
        expect(run(['set', 'TENANCY.SEATS=false'], { npm_config_dry_run: 'true' })).toBe(0);
        expect(lines[lines.length - 1]).toBe('Dry run: nothing was written.');
        expect(fs.readFileSync(file(), 'utf8')).toBe(TEMPLATE);
    });

    it('a wrong call prints the usage', () => {
        for (const args of [['set'], ['set', 'TENANCY.SEATS=false', '--force'], ['get'], ['get', '--all'], [], ['show']]) {
            expect(run(args)).toBe(1);
            expect(lines[0]).toContain('Usage: npm run tenshi config');
        }
    });
});

describe('the parts', () => {
    it('what counts as a secret: the rule of the installer plus the encryption keys', () => {
        ['DB.PASSWORD', 'EMAIL.RESEND_API_KEY', 'SERVER.API_KEYS', 'WEBHOOKS.ENCRYPTION_KEY', 'FILE_STORAGE.AWS.ACCESS_KEY', 'OAUTH.PROVIDERS.GOOGLE.CLIENT_SECRET'].forEach(key => expect(isSecretPath(key)).toBe(true));
        ['TENANCY.MODE', 'PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY', 'PLANS.GRACE_DAYS'].forEach(key => expect(isSecretPath(key)).toBe(false));
        expect(secretKeyIn({ a: [{ b: { api_key: 'x' } }] })).toBe('a.0.b.api_key');
        expect(secretKeyIn({ a: 1 })).toBeNull();
    });

    it('a secret written under a harmless name is one too, and its text is not repeated', () => {
        ['sk_test_abc', 'rk_live_abc', 'whsec_abc', 'sk-abc', 'mysql://root:abc@localhost/db'].forEach(value => expect(isSecretValue(value)).toBe(true));
        ['pk_test_abc', 'https://example.com/pay', 'multi', 5, null].forEach(value => expect(isSecretValue(value)).toBe(false));
        expect(secretKeyIn({ a: { name: 'sk_test_abc' } })).toBe('a.name');
        const text = refusal(() => set(['PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY=sk_test_made_up_for_tests']));
        expect(text).toContain('that value is a secret');
        expect(text).not.toContain('made_up_for_tests');
        expect(read()).toEqual(JSON.parse(TEMPLATE));
    });

    it('a text becomes the type of the key', () => {
        expect(typedValue('K', 'yes', false)).toBe(true);
        expect(typedValue('K', 'a, b,', [])).toEqual(['a', 'b']);
        expect(typedValue('K', '', ['a'])).toEqual([]);
        expect(typedValue('K', '["a"]', [])).toEqual(['a']);
        expect(typedValue('K', '{"a":1}', {})).toEqual({ a: 1 });
        expect(typedValue('K', 'null', null)).toBeNull();
        expect(typedValue('K', 'x', null)).toBe('x');
        expect(() => typedValue('K', '[1', [])).toThrow('must be a list');
    });

    it('two copies in the same second are two files, and the indentation stays', () => {
        expect(path.basename(backupFile(file(), NOW))).toBe(`tenshi-config.json.bak-${fileStamp(NOW)}`);
        expect(path.basename(backupFile(file(), NOW))).toBe(`tenshi-config.json.bak-${fileStamp(NOW)}-2`);
        expect(configText({ a: 1 }, '{\n  "b": 1\n}\n')).toBe('{\n  "a": 1\n}\n');
        expect(configText({ a: 1 }, '{}')).toBe('{\n    "a": 1\n}');
    });
});

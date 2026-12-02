import fs from 'fs';
import path from 'path';
import { ApiKeyEntry, apiKeyClient, apiKeyMatch, generateApiKey, hashApiKey, matchesHash } from '@TenshiJS/utils/apiKeyUtils';
import { normalizeApiKeys, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { apiKeyProblems } from '@TenshiJS/config/ConfigCheck';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';
import { createApiKey, idFromName, listApiKeys, revokeApiKey } from '../../automation/ApiKeys';
import { run } from '../../automation/Tenshi';
import { eventContextOf } from '@TenshiJS/events/EventContext';
import { auditRowOf } from '@TenshiJS/audit/AuditRecorder';

/*
    Several API keys (SERVER.API_KEYS): the match, the hash, the shape in the file, the CLI that makes and turns off keys,
    and the id (never the value) that reaches the logs and the audit.
*/

const web = generateApiKey();
const ios = generateApiKey();
const entry = (id: string, made: { hash: string }, enabled = true): ApiKeyEntry => ({ id, name: `App ${id}`, hash: made.hash, enabled });
const settings = { SECRET_API_KEY: 'the-main-key', SCOPED_API_KEYS: [{ NAME: 'partner', KEY: 'partner-key', ROUTES: ['/udc/*'] }],
                   API_KEYS: [entry('web', web), entry('ios', ios, false)] };

describe('the keys', () => {
    it('a key is long and random, and only its SHA-256 is kept', () => {
        expect(web.key).toMatch(/^tnsh_[A-Za-z0-9_-]{43}$/);
        expect(web.key).not.toBe(ios.key);
        expect(web.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hashApiKey(web.key)).toBe(web.hash);
        expect(web.hash).not.toContain(web.key);
    });

    it('matchesHash compares the hash of what came; anything that is not a hash of 64 hex never matches', () => {
        expect(matchesHash(web.key, web.hash)).toBe(true);
        expect(matchesHash(web.key, web.hash.toUpperCase())).toBe(true);
        expect(matchesHash(ios.key, web.hash)).toBe(false);
        expect(matchesHash('', web.hash)).toBe(false);
        expect(matchesHash(undefined, web.hash)).toBe(false);
        expect(matchesHash(web.key, 'abc')).toBe(false);
        expect(matchesHash(web.key, null)).toBe(false);
    });
});

describe('which key was used', () => {
    it('the main key, a key of the list, a scoped one; the id is what the logs keep', () => {
        expect(apiKeyMatch('the-main-key', '/x', settings)).toEqual({ id: 'main', name: 'main' });
        expect(apiKeyMatch(web.key, '/anything', settings)).toEqual({ id: 'web', name: 'App web' });
        expect(apiKeyMatch('partner-key', '/udc/get_all', settings)).toEqual({ id: 'scoped:partner', name: 'partner' });
        expect(apiKeyClient('the-main-key', '/x', settings)).toBe('main');
        expect(apiKeyClient(web.key, '/x', settings)).toBe('App web');
    });

    it('a key that is turned off, unknown, empty or not a text is refused; a scoped key only on its routes', () => {
        expect(apiKeyMatch(ios.key, '/x', settings)).toBeNull();
        expect(apiKeyMatch('nope', '/x', settings)).toBeNull();
        expect(apiKeyMatch('', '/x', settings)).toBeNull();
        expect(apiKeyMatch(['a'], '/x', settings)).toBeNull();
        expect(apiKeyMatch('partner-key', '/auth/login', settings)).toBeNull();
        // Turning a key on again (enabled: true) works at once
        expect(apiKeyMatch(ios.key, '/x', { ...settings, API_KEYS: [entry('ios', ios)] })?.id).toBe('ios');
    });

    it('SECRET_API_KEY is only one more key: it works with an empty list, and an empty main key matches nothing', () => {
        expect(apiKeyMatch('the-main-key', '/x', { SECRET_API_KEY: 'the-main-key' })?.id).toBe('main');
        expect(apiKeyMatch(web.key, '/x', { SECRET_API_KEY: '', API_KEYS: [entry('web', web)] })?.id).toBe('web');
        expect(apiKeyMatch('', '/x', { SECRET_API_KEY: '', API_KEYS: null })).toBeNull();
        // A scoped key equal to the main key is never trusted as scoped
        expect(apiKeyMatch('same', '/auth/login', { SECRET_API_KEY: 'same', SCOPED_API_KEYS: [{ NAME: 's', KEY: 'same', ROUTES: ['/udc/*'] }] })?.id).toBe('main');
        expect(apiKeyMatch('k', '/udc/x', { SECRET_API_KEY: 'x', SCOPED_API_KEYS: [{ NAME: '', KEY: 'k', ROUTES: ['/udc/*'] }] })?.id).toBe('scoped:scoped');
    });
});

describe('the configuration', () => {
    it('normalizeApiKeys keeps the good entries (enabled unless it says false) and drops the rest', () => {
        const list = normalizeApiKeys([
            { id: 'web', name: ' Web ', hash: web.hash.toUpperCase() },
            { id: 'ios', hash: ios.hash, enabled: false },
            { id: 'web', name: 'again', hash: ios.hash },
            { id: 'bad id', name: 'x', hash: web.hash },
            { id: 'nohash', name: 'x', hash: 'abc' },
            'nope',
        ]);
        expect(list).toEqual([
            { id: 'web', name: 'Web', hash: web.hash, enabled: true },
            { id: 'ios', name: 'ios', hash: ios.hash, enabled: false },
        ]);
        expect(normalizeApiKeys(undefined)).toEqual([]);
        expect(normalizeApiKeys('x')).toEqual([]);
        expect(normalizeConfig({}).SERVER.API_KEYS).toEqual([]);
    });

    it('config check names what is wrong in the shape (never a hash)', () => {
        expect(apiKeyProblems(undefined)).toEqual([]);
        expect(apiKeyProblems([{ id: 'web', name: 'Web', hash: web.hash, enabled: true }])).toEqual([]);
        expect(apiKeyProblems('x')).toEqual(['SERVER.API_KEYS must be a list']);
        const problems = apiKeyProblems([
            'x', { id: 'a b', name: '', hash: 'short', enabled: 'yes' }, { id: 'web', name: 'W', hash: web.hash, enabled: true }, { id: 'web', name: 'W', hash: web.hash, enabled: true },
        ]).join(' | ');
        expect(problems).toContain('SERVER.API_KEYS[0] must be an object');
        expect(problems).toContain('SERVER.API_KEYS[1].id must be letters');
        expect(problems).toContain('SERVER.API_KEYS[1].name is missing');
        expect(problems).toContain('SERVER.API_KEYS[1].hash must be the SHA-256');
        expect(problems).toContain('SERVER.API_KEYS[1].enabled must be true or false');
        expect(problems).toContain('SERVER.API_KEYS[3].id is repeated');
        expect(problems).not.toContain(web.hash);
    });

    it('in production one enabled key replaces SECRET_API_KEY; with none, the main key is still required', () => {
        const strong = (label: string) => `${label}-${'x'.repeat(40)}`;
        const base = normalizeConfig({
            JWT: { MAIN_TOKEN: { SECRET_KEY: strong('a') }, REFRESH_TOKEN: { SECRET_KEY: strong('b') }, FORGOT_PASS_TOKEN: { SECRET_KEY: strong('c') }, REGISTER_TOKEN: { SECRET_KEY: strong('d') } },
            SUPER_ADMIN: { PASSWORD: strong('p') }, DB: { PASSWORD: strong('q') },
        });
        const without = findProductionConfigProblems(base, null);
        expect(without).toContain('SERVER.SECRET_API_KEY is empty');
        base.SERVER.API_KEYS = [entry('web', web)];
        expect(findProductionConfigProblems(base, null)).not.toContain('SERVER.SECRET_API_KEY is empty');
        base.SERVER.API_KEYS = [entry('web', web, false)];
        expect(findProductionConfigProblems(base, null)).toContain('SERVER.SECRET_API_KEY is empty');
    });
});

describe('npm run tenshi apikey', () => {
    const directory = path.join(__dirname, '../../.tmp-test', `apikeys-${Date.now().toString(36)}`);
    const file = path.join(directory, 'tenshi-config.json');
    beforeAll(() => {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify({ SERVER: { PORT: 3000, API_KEYS: [] } }, null, 4)}\n`);
    });
    afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

    it('create saves only the hash and gives the key once; list and revoke never show a value; the others are not touched', () => {
        expect(idFromName(' iOS App! ')).toBe('ios-app');
        const created = createApiKey(file, { name: 'Web' });
        const second = createApiKey(file, { name: 'iOS app', id: 'ios' });
        expect(created.id).toBe('web');
        const text = fs.readFileSync(file, 'utf8');
        expect(text).not.toContain(created.key);
        expect(text).not.toContain(second.key);
        expect(text).toContain(hashApiKey(created.key));
        expect(text.endsWith('\n')).toBe(true);
        expect(JSON.parse(text).SERVER.PORT).toBe(3000);
        expect(listApiKeys(file)).toEqual([{ id: 'web', name: 'Web', enabled: true }, { id: 'ios', name: 'iOS app', enabled: true }]);

        expect(revokeApiKey(file, 'ios')).toBe(true);
        expect(revokeApiKey(file, 'ios')).toBe(false);
        const settingsOf = { SECRET_API_KEY: '', API_KEYS: JSON.parse(fs.readFileSync(file, 'utf8')).SERVER.API_KEYS };
        expect(apiKeyMatch(second.key, '/x', settingsOf)).toBeNull();
        expect(apiKeyMatch(created.key, '/x', settingsOf)?.id).toBe('web');
        expect(() => revokeApiKey(file, 'nope')).toThrow(/no key/);
        expect(() => createApiKey(file, { name: 'Again', id: 'web' })).toThrow(/already/);
        expect(() => createApiKey(file, { name: '  ' })).toThrow(/name/);
        expect(() => createApiKey(file, { name: 'x', id: 'bad id' })).toThrow(/id is made of/);
        // A file without SERVER or without the list
        fs.writeFileSync(file, '{}');
        expect(listApiKeys(file)).toEqual([]);
        expect(createApiKey(file, { name: 'First' }).id).toBe('first');
    });

    it('the command: create prints the key once, list and revoke answer, a wrong call says the usage', async () => {
        fs.writeFileSync(file, `${JSON.stringify({ SERVER: {} }, null, 4)}\n`);
        const lines: string[] = [];
        const io: any = { root: directory, log: (line: string) => lines.push(line), env: {}, configFile: () => file };
        expect(await run(['apikey', 'create', '--name=Mobile', '--id=mobile'], io)).toBe(0);
        const printed = lines.find(line => /^\s+tnsh_/.test(line))!.trim();
        expect(fs.readFileSync(file, 'utf8')).not.toContain(printed);
        expect(lines.join('\n')).toContain('it is not shown again');
        lines.length = 0;
        expect(await run(['apikey', 'list'], io)).toBe(0);
        expect(lines.join('\n')).toBe('  mobile  Mobile  on');
        expect(lines.join('\n')).not.toContain('tnsh_');
        lines.length = 0;
        expect(await run(['apikey', 'revoke', 'mobile'], io)).toBe(0);
        expect(await run(['apikey', 'revoke', 'mobile'], io)).toBe(0);
        expect(lines.join('\n')).toContain('is off. The other keys are not touched.');
        expect(lines.join('\n')).toContain('was off already');
        fs.writeFileSync(file, '{}');
        lines.length = 0;
        expect(await run(['apikey', 'list'], io)).toBe(0);
        expect(lines.join('\n')).toBe('There are no keys in SERVER.API_KEYS.');
        lines.length = 0;
        expect(await run(['apikey', 'oops'], io)).toBe(1);
        expect(await run(['apikey', 'revoke'], io)).toBe(1);
        expect(lines.join('\n')).toContain('Usage: npm run tenshi apikey');
        expect(await run(['apikey', 'revoke', 'ghost'], io)).toBe(1);
    });
});

describe('the id of the key reaches the audit, never the value', () => {
    it('the event context and the row of the audit carry the id of the key of the request', () => {
        const context = eventContextOf({ locals: { apiKeyId: 'web', ipAddress: '203.0.113.9' } } as any);
        expect(context.apiKeyId).toBe('web');
        expect(eventContextOf({ locals: { apiKeyId: '' } } as any).apiKeyId).toBeUndefined();
        expect(auditRowOf({ action: 'user.logged_in', context }).api_key_id).toBe('web');
        expect(auditRowOf({ action: 'user.logged_in', context: { ...context, apiKeyId: undefined } }).api_key_id).toBeNull();
    });
});

import fs from 'fs';
import path from 'path';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { ConstMessagesJson } from '@TenshiJS/consts/Const';
import { RuleError } from '@TenshiJS/errors/RuleError';
import { answerRuleError, answerRuleErrorOrGeneral, RuleTable } from '@TenshiJS/errors/answerRuleError';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { hasHeaderBlock } from '../support/headerBlock';
import { MODULE_TESTS } from '../../automation/ModuleTests';

/*
    The conventions of Tenshi (see CONVENTIONS) checked by the machine, so a new file cannot drift:
      - every module that comes with Tenshi is a defineModule with its permissions, and has unit tests
        and integration or e2e tests;
      - permissions and audited events are named module.action (lowercase, with _);
      - every key of messages.json is used and every key the code names exists;
      - every file of tenshi/ starts with a header block;
      - a module has only the folders of the standard, and none is empty;
      - the rule errors answer through the one helper (answerRuleError).
    The routes (a builder first or noProbe()) are checked in OpenApi.e2e.test.ts, where the app is built.
*/

const ROOT = path.resolve(__dirname, '../..');
const TENSHI = path.join(ROOT, 'tenshi');
const BUILTIN = path.join(TENSHI, 'builtin');

function files(dir: string, ext: RegExp): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return files(full, ext);
        return ext.test(entry.name) ? [full] : [];
    });
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(file, 'utf8');

/** The folders a module may have (the standard); utils only for small helpers such as its error table. */
const MODULE_FOLDERS = ['routers', 'controllers', 'services', 'repositories', 'dtos', 'validations', 'privacy', 'reports', 'schedules', 'utils'];
/** Folders of the modules that are not in the standard list, with the reason (each one has files). */
const EXTRA_FOLDERS: Record<string, string[]> = {
    ai: ['agents', 'tasks'],     // the sample agents and the sample tasks of the AI module
    billing: ['subscribers'],    // the event subscriber that clears the plan a person chose once a subscription is born
    organization: ['ai'],        // the sample tasks of the AI about the team
    notification: ['subscribers'], // the event subscribers that send the notifications
    payments: ['subscribers'],   // the event subscriber that emails the receipt
    privacy: ['handlers'],       // the privacy handlers of the core modules
    uploads: ['targets'],        // what an upload can be attached to
};

/** The module files of tenshi/builtin: builtin/<folder>/<Name>Module.ts. */
const moduleFiles = files(BUILTIN, /Module\.ts$/).filter(file => path.dirname(path.dirname(file)) === BUILTIN);

describe('conventions: the modules that come with Tenshi', () => {
    it('every folder of tenshi/builtin has its module declared with defineModule, with permissions', () => {
        const folders = fs.readdirSync(BUILTIN, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
        const withModule = new Set(moduleFiles.map(file => path.basename(path.dirname(file))));
        expect(folders.filter(folder => !withModule.has(folder))).toEqual([]);

        const withoutPermissions: string[] = [];
        for (const file of moduleFiles) {
            const text = read(file);
            expect(text).toMatch(/defineModule\(/);
            // A module that has routes behind a permission declares them; the ones that serve only
            // public or protocol routes say so here.
            if (!/permissions:/.test(text)) withoutPermissions.push(path.basename(file));
        }
        // Public routes (health), routes about the data of the user himself (preferences, privacy), sign-in providers\n        // (oauth), the database vector helper and the config reader, which has its own keys\n        expect(withoutPermissions.sort()).toEqual(['ConfigModule.ts', 'HealthModule.ts', 'OAuthModule.ts', 'PreferencesModule.ts', 'PrivacyModule.ts', 'VectorModule.ts']);
    });

    it('each module has unit tests and integration or e2e tests', () => {
        const folders = fs.readdirSync(BUILTIN, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
        expect(folders.filter(folder => !(folder in MODULE_TESTS))).toEqual([]);
        const problems: string[] = [];
        for (const [folder, [unit, wide, word]] of Object.entries(MODULE_TESTS)) {
            if (!folders.includes(folder)) problems.push(`${folder}: not a module of tenshi/builtin`);
            for (const test of [unit, wide]) {
                const file = path.join(ROOT, 'test', test);
                if (!fs.existsSync(file)) problems.push(`${folder}: ${test} does not exist`);
                else if (!word.test(read(file))) problems.push(`${folder}: ${test} does not talk about it`);
            }
            if (!unit.startsWith('unit/') || !/^(integration|e2e)\//.test(wide)) problems.push(`${folder}: needs a unit test and an integration or e2e test`);
        }
        expect(problems).toEqual([]);
    });
    it('a module has only the folders of the standard, and none is empty', () => {
        const offenders: string[] = [];
        for (const entry of fs.readdirSync(BUILTIN, { withFileTypes: true }).filter(item => item.isDirectory())) {
            const allowed = [...MODULE_FOLDERS, ...(EXTRA_FOLDERS[entry.name] ?? [])];
            for (const sub of fs.readdirSync(path.join(BUILTIN, entry.name), { withFileTypes: true }).filter(item => item.isDirectory())) {
                if (!allowed.includes(sub.name)) offenders.push(`${entry.name}/${sub.name}: not a folder of the standard`);
                if (files(path.join(BUILTIN, entry.name, sub.name), /\.ts$/).length === 0) offenders.push(`${entry.name}/${sub.name}: empty`);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('the permissions of every module are named module.action (lowercase words split by dots)', () => {
        const declared: any[] = [];
        for (const file of moduleFiles) {
            const text = read(file);
            for (const match of text.matchAll(/module:\s*"([A-Z_]+)",\s*actions:\s*\[([^\]]*)\]/g)) {
                declared.push({ module: match[1], actions: [...match[2].matchAll(/"([A-Z_]+)"/g)].map(action => action[1]), declaredBy: path.basename(file) });
            }
            for (const match of text.matchAll(/\bkey:\s*"([^"]+)"/g)) declared.push({ key: match[1], declaredBy: path.basename(file) });
        }
        const keys = permissionCatalog(declared).map(entry => entry.key);
        expect(keys.length).toBeGreaterThan(60);
        expect(keys.filter(key => !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(key))).toEqual([]);
        // Every module names its permissions in lowercase; the screens of an app are ui.*
        expect(declared.filter(item => typeof item.key === 'string' && !/^(ui\.)?[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(item.key))).toEqual([]);
    });
});
describe('conventions: events and messages', () => {
    const EVENT_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

    it('every event of the bus is module.action_in_the_past (lowercase, with _)', () => {
        const text = read(path.join(TENSHI, 'events', 'TenshiEvents.ts'));
        const names = [...text.matchAll(/^\s+"?([a-z][a-z0-9_]*\.[a-z0-9_.]+)"?\s*:/gm)].map(match => match[1]);
        expect(names.length).toBeGreaterThan(60);
        expect(names.filter(name => !EVENT_NAME.test(name))).toEqual([]);
    });

    it('every audited action of a module is named like the event it records', () => {
        const audited: string[] = [];
        for (const file of moduleFiles) {
            for (const match of read(file).matchAll(/auditedActions:\s*\[([^\]]*)\]/g)) audited.push(...[...match[1].matchAll(/"([^"]+)"/g)].map(name => name[1]));
        }
        expect(audited.length).toBeGreaterThan(30);
        expect(audited.filter(name => !EVENT_NAME.test(name))).toEqual([]);
    });

    const messages: Record<string, string> = JSON.parse(read(path.join(TENSHI, 'data', 'json', 'messages.json')));

    it('every message the constants name exists in messages.json', () => {
        const missing = Object.values(ConstMessagesJson).filter(key => typeof key === 'string' && !(key in messages));
        expect(missing).toEqual([]);
    });

    it('every key of messages.json is used by the code (a key nobody reads is deleted)', () => {
        const code = [...files(TENSHI, /\.(ts|html)$/), ...files(path.join(ROOT, 'src'), /\.ts$/), ...files(path.join(ROOT, 'automation'), /\.ts$/)]
            .map(read).join('\n');
        const unused = Object.keys(messages).filter(key => !code.includes(key));
        expect(unused).toEqual([]);
    });

    it('the keys of messages.json are UPPER_CASE_WITH_UNDERSCORES', () => {
        expect(Object.keys(messages).filter(key => !/^[A-Z][A-Z0-9_]*$/.test(key))).toEqual([]);
    });
});

describe('conventions: the files of the framework', () => {
    it('every file of tenshi/ has its header block', () => {
        const offenders = files(TENSHI, /\.ts$/).filter(file => !file.endsWith('.d.ts') && !hasHeaderBlock(read(file))).map(rel);
        expect(offenders).toEqual([]);
    });

    it('the header check itself: a block before the code passes, code first does not', () => {
        expect(hasHeaderBlock('/* what it does */\nexport const a = 1;')).toBe(true);
        expect(hasHeaderBlock('import { a } from "x";\n\n/* what it does */\nexport const b = a;')).toBe(true);
        expect(hasHeaderBlock('import {\n  a,\n} from "x";\n// note\n/** what it does */\nexport const b = a;')).toBe(true);
        expect(hasHeaderBlock('export * from "x";\n/* what */\nconst a = 1;')).toBe(true);
        expect(hasHeaderBlock('export const a = 1;\n/* later */')).toBe(false);
        expect(hasHeaderBlock('')).toBe(false);
    });

    it('a rule error is answered by the one helper: no module writes its own answer<X>Error', () => {
        const own = files(TENSHI, /\.ts$/).filter(file => /export (async )?function answer(?!Rule)\w*Error\b/.test(read(file)));
        expect(own.map(rel)).toEqual([]);
    });
});

describe('conventions: the helper of the rule errors', () => {
    class DemoError extends RuleError<'missing' | 'busy' | 'secret' | 'other'> {}
    const table: RuleTable = {
        errorClass: DemoError,
        codes: {
            missing: '404',
            busy: { status: '409', key: 'DEMO_BUSY' },
            secret: { status: '503', key: 'DEMO_SECRET', log: true },
        },
        otherwise: (error, httpExec) => httpExec.dynamicErrorMessageDirectly('400', `custom ${error.code}`),
    };
    const httpExec = () => {
        const calls: any[][] = [];
        const fake: any = {
            dynamicErrorMessageDirectly: (...args: any[]) => { calls.push(['direct', ...args]); return 'direct'; },
            dynamicError: (...args: any[]) => { calls.push(['key', ...args]); return 'key'; },
            generalError: (...args: any[]) => { calls.push(['general', ...args]); return 'general'; },
        };
        return { fake: fake as HttpAction, calls };
    };

    it('the base keeps the code, the message and the name of the subclass', () => {
        const error = new DemoError('busy', 'try later');
        expect([error.code, error.message, error.name, error instanceof Error]).toEqual(['busy', 'try later', 'DemoError', true]);
    });

    it('answers a status with the message of the error, a key with the text of messages.json, and a function as it says', async () => {
        const { fake, calls } = httpExec();
        expect(await answerRuleError(fake, new DemoError('missing', 'gone'), table)).toBe('direct');
        expect(await answerRuleError(fake, new DemoError('busy', 'x'), [table])).toBe('key');
        expect(await answerRuleError(fake, new DemoError('other', 'x'), table)).toBe('direct');
        expect(calls).toEqual([['direct', '404', 'gone'], ['key', '409', 'DEMO_BUSY'], ['direct', '400', 'custom other']]);
    });

    it('returns null for an error no table knows, and the general variant answers it as a general error', async () => {
        const { fake, calls } = httpExec();
        expect(await answerRuleError(fake, new Error('boom'), table)).toBeNull();
        expect(await answerRuleErrorOrGeneral(fake, new Error('boom'), table, { method: 'm', controller: 'c', userId: 'u' })).toBe('general');
        expect(await answerRuleErrorOrGeneral(fake, new Error('boom'), table)).toBe('general');
        expect(calls.map(call => call.slice(0, 1).concat(call.slice(2)))).toEqual([['general', 'm', 'c', 'u'], ['general', '', '', null]]);
    });
});

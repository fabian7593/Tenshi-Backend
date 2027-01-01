import express from 'express';
import request from 'supertest';
import ConfigManager, { normalizeConfig, normalizeModulesConfig, normalizeUdcConfig } from '@TenshiJS/config/ConfigManager';
import { defineModule, PERMISSION_KEY, TenshiModuleDefinition } from '@TenshiJS/modules/defineModule';
import { ModuleConfigurationError, ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { gatedRouter, mountModuleRoutes, routerHandles, toRouter } from '@TenshiJS/modules/ModuleRoutes';
import { EventBus } from '@TenshiJS/events/EventBus';
import { JobQueue } from '@TenshiJS/queue/JobQueue';
import { PrivacyRegistry } from '@TenshiJS/privacy/PrivacyRegistry';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { listJobs, resetJobsForTests, runJob } from '@TenshiJS/jobs/JobScheduler';
import { purgeConfirmationText, sqlLiteral } from '@TenshiJS/modules/ModuleData';
import { APP_MODULES } from '@index/appModules';
import fs from 'fs';

/*
    The module registry without a database: definitions, the rules of MODULES, what the connection
    loads, the gates of the routes, jobs, queue handlers and subscribers, and the declarations that
    phase A2 seeds (permissions, audited actions, UDC types).
*/

const config = ConfigManager.getInstance().getConfig();
const withModules = (modules: Record<string, boolean>, extra: Record<string, any> = {}) =>
    ({ ...config, ...extra, MODULES: { ...modules } }) as any;

function sample(name: string, extra: Partial<TenshiModuleDefinition> = {}) {
    return defineModule({ name, version: '1.0.0', description: `the ${name} module`, ...extra });
}

describe('defineModule', () => {
    it('checks the definition and fills the lists', () => {
        const module = sample('orders', { dependsOn: ['payments'], udcTypes: ['ORDER_REASON'] });
        expect(module).toEqual(expect.objectContaining({ name: 'orders', dependsOn: ['payments'], udcTypes: ['ORDER_REASON'],
            auditedActions: [], migrations: [], tables: [], entities: [], enabledByDefault: false }));
        expect(Object.isFrozen(module)).toBe(true);
        expect(sample('core-thing', { core: true }).enabledByDefault).toBe(true);
    });

    it('refuses what cannot work, with a clear message', () => {
        expect(() => defineModule(null as any)).toThrow(/needs an object/);
        expect(() => sample('Orders')).toThrow(/lowercase/);
        expect(() => defineModule({ name: 'x', description: 'd' } as any)).toThrow(/needs a version/);
        expect(() => defineModule({ name: 'x', version: '1' } as any)).toThrow(/needs a description/);
        expect(() => sample('loop', { dependsOn: ['loop'] })).toThrow(/cannot depend on itself/);
        expect(() => sample('bad', { routes: 'nope' as any })).toThrow(/routes must be a function/);
        expect(() => sample('bad', { jobs: [{ name: 'j' } as any] })).toThrow(/every job needs/);
        expect(() => sample('bad', { permissions: [{ module: 'X' } as any] })).toThrow(/every permission needs/);
        expect(() => sample('bad', { udcTypes: ['has space'] })).toThrow(/UDC type/);
        expect(() => sample('bad', { dependsOn: [''] })).toThrow(/list of texts/);
    });

    it('a module says which of its routes ask for no permission, each one with its reason', () => {
        const reason = 'the menu of the restaurant, for who has no account';
        expect(sample('menu', { openRoutes: { public: { 'GET /menu/{id}': reason } } }).openRoutes).toEqual({ public: { 'GET /menu/{id}': reason }, signedIn: {} });
        expect(sample('orders').openRoutes).toEqual({ public: {}, signedIn: {} });
        expect(() => sample('bad', { openRoutes: { public: { '/menu': reason } } })).toThrow(/openRoutes\.public names a route as/);
        expect(() => sample('bad', { openRoutes: { signedIn: { 'GET /menu': 'menu' } } })).toThrow(/openRoutes\.signedIn needs the reason of "GET \/menu"/);
    });
});

describe('the rules of MODULES', () => {
    const registry = new ModuleRegistry();
    registry.register(
        sample('core', { core: true }),
        sample('queue', { enabledByDefault: true }),
        sample('billing', { enabledByDefault: true }),
        sample('payments', { dependsOn: ['billing', 'queue'] }),
        sample('ghost-user', { dependsOn: ['ghost'] }),
    );

    it('a core module is always on; the others follow MODULES, then their default', () => {
        expect(registry.enabledIn(withModules({ core: false }), 'core')).toBe(true);
        expect(registry.enabledIn(withModules({}), 'queue')).toBe(true);
        expect(registry.enabledIn(withModules({ queue: false }), 'queue')).toBe(false);
        expect(registry.enabledIn(withModules({}), 'payments')).toBe(false);
        expect(registry.enabledIn(withModules({ payments: true }), 'payments')).toBe(true);
        // A name the registry does not know follows MODULES only
        expect(registry.enabledIn(withModules({ other: true }), 'other')).toBe(true);
        expect(registry.enabledIn(withModules({}), 'other')).toBe(false);
    });

    it('a module that needs one that is off (or unknown) cannot start, and the text says what to change', () => {
        expect(registry.problems(withModules({ payments: true }))).toEqual([]);
        expect(registry.problems(withModules({ payments: true, queue: false }))).toEqual([
            'the module "payments" needs "queue": set MODULES.queue to true, or MODULES.payments to false',
        ]);
        expect(registry.problems(withModules({ 'ghost-user': true }))[0]).toMatch(/needs "ghost", which the application does not register/);
        expect(() => registry.assertConfiguration(withModules({ payments: true, billing: false }))).toThrow(ModuleConfigurationError);
        expect(registry.problems(withModules({ queue: false }, { EMAIL: { USE_QUEUE: true } }))[0]).toMatch(/EMAIL.USE_QUEUE needs the module "queue"/);
    });

    it('warns about names that are not modules and about core modules turned off', () => {
        expect(registry.warnings(withModules({ unknown: true, core: false, queue: true }))).toEqual([
            'MODULES.unknown is not a module of this application (it is ignored)',
            'MODULES.core is a core module: it is always on (false is ignored)',
        ]);
    });

    it('loads the core, the enabled and the installed modules, dependencies first', () => {
        const names = (modules: Record<string, boolean>, installed: string[] = []) =>
            registry.modulesToLoad(withModules(modules), installed).map(module => module.name);
        expect(names({ payments: true })).toEqual(['core', 'queue', 'billing', 'payments']);
        expect(names({ queue: false, billing: false })).toEqual(['core']);
        // Off but installed: its entities and migrations stay (its data still exists)
        expect(names({ queue: false, billing: false }, ['billing'])).toEqual(['core', 'billing']);
    });

    it('before the start everything follows MODULES; after it, a module is active only when it was loaded', () => {
        const local = new ModuleRegistry();
        local.register(sample('alpha', { enabledByDefault: true }), sample('beta'));
        expect(local.isLoaded('alpha')).toBe(true);
        expect(local.isActive('alpha')).toBe(true);
        local.markLoaded(['alpha'], ['alpha']);
        expect(local.loadedNames()).toEqual(['alpha']);
        expect(local.installedAtStart()).toEqual(['alpha']);
        const modules = config.MODULES;
        modules.beta = true;
        try {
            // On in the configuration, but not loaded at start: its tables may not exist here
            expect(local.isEnabled('beta')).toBe(true);
            expect(local.isActive('beta')).toBe(false);
            expect(local.restartNeeded(['MODULES.beta', 'MODULES.alpha', 'AI.MODEL'], config)).toEqual(['MODULES.beta']);
        } finally {
            delete modules.beta;
            local.resetLoaded();
        }
        expect(local.restartNeeded(['MODULES.beta'], config)).toEqual([]);
        local.clear();
        expect(local.size()).toBe(0);
    });
});

describe('jobs, queue handlers, subscribers and privacy handlers only work while the module is on', () => {
    const modules = config.MODULES;
    afterEach(() => { delete modules['unit-mod']; });

    it('a subscriber stops hearing events while its module is off, and comes back when it is on', async () => {
        const registry = new ModuleRegistry();
        registry.register(sample('unit-mod'));
        const bus = new EventBus<any>();
        const heard: string[] = [];
        registry.busFor('unit-mod', bus as any).on('thing.happened' as any, (payload: any) => { heard.push(payload.id); }, { name: 'unit:listener' });
        modules['unit-mod'] = true;
        await bus.publish('thing.happened', { id: 'a' });
        modules['unit-mod'] = false;
        await bus.publish('thing.happened', { id: 'b' });
        modules['unit-mod'] = true;
        await bus.publish('thing.happened', { id: 'c' });
        expect(heard).toEqual(['a', 'c']);
        registry.busFor('unit-mod', bus as any).off('thing.happened' as any, 'unit:listener');
        expect(bus.listenerCount('thing.happened')).toBe(0);
    });

    it('the job types of a module that is off are not taken by the worker (they wait)', () => {
        const registry = new ModuleRegistry();
        registry.register(sample('unit-mod'));
        const queue = new JobQueue(() => ({}) as any);
        registry.queueFor('unit-mod', queue).register('unit.job', async () => undefined);
        queue.register('always.job', async () => undefined);
        queue.register('broken.job', async () => undefined, { isActive: () => { throw new Error('x'); } });
        modules['unit-mod'] = true;
        expect(queue.registeredTypes()).toEqual(['unit.job', 'always.job']);
        modules['unit-mod'] = false;
        expect(queue.registeredTypes()).toEqual(['always.job']);
    });

    it('registers the scheduled jobs of the loaded modules once; each run is skipped while the module is off', async () => {
        const registry = new ModuleRegistry();
        let runs = 0;
        registry.register(sample('unit-mod', { jobs: [{ name: 'unit:job', cron: '0 0 1 1 *', handler: () => { runs++; } }] }));
        modules['unit-mod'] = true;
        registry.registerJobs();
        registry.registerJobs();
        try {
            expect(listJobs().filter(item => item.name === 'unit:job')).toHaveLength(1);
            expect(await runJob('unit:job')).toBe('done');
            modules['unit-mod'] = false;
            // The run happens, but the work of a module that is off is skipped
            await runJob('unit:job');
            expect(runs).toBe(1);
        } finally {
            await resetJobsForTests();
        }
    });

    it('registers the subscribers, queue handlers, privacy handlers and onLoad of the loaded modules only', () => {
        const registry = new ModuleRegistry();
        const calls: string[] = [];
        const privacy = new PrivacyRegistry();
        registry.register(
            sample('loaded-one', { enabledByDefault: true, onLoad: () => calls.push('onLoad'), subscribers: () => calls.push('subscribers'),
                queueHandlers: () => calls.push('queue'), privacy: [{ name: 'loaded-one', export: async () => [] }] }),
            sample('not-loaded', { subscribers: () => calls.push('never'), privacy: [{ name: 'not-loaded', export: async () => [] }] }),
        );
        registry.registerReactions(new EventBus<any>() as any, new JobQueue(() => ({}) as any), privacy);
        expect(calls).toEqual(['onLoad', 'subscribers', 'queue']);
        expect(privacy.list().map(handler => handler.name)).toEqual(['loaded-one']);
    });
});

describe('the seeds of the modules', () => {
    afterEach(() => Database.setStartOptions({}));

    it('a module that comes later may declare what an earlier one seeds: seedDeclared runs after every onLoad', async () => {
        const steps: string[] = [];
        const registry = new ModuleRegistry();
        registry.register(sample('notices', { seed: async () => steps.push('seed'), seedDeclared: async () => steps.push('seedDeclared') }));
        registry.register(sample('shop', { onLoad: () => { steps.push('onLoad'); } }));
        registry.markLoaded(['notices', 'shop'], []);
        // What the start does: the database first, then the modules (createApp)
        await Database.seedModules({} as any, config, registry.list());
        registry.registerReactions(new EventBus<any>() as any, new JobQueue(() => ({}) as any), new PrivacyRegistry());
        await Database.seedDeclared({} as any, config, registry.list());
        expect(steps).toEqual(['seed', 'onLoad', 'seedDeclared']);
    });

    it('the seeds of a connection never run an onLoad: it turns on hooks that are only for the application (credits, rules of the AI)', async () => {
        const onLoad = jest.fn();
        await Database.seedModules({} as any, config, [sample('shop', { onLoad, seed: async () => 1 })]);
        expect(onLoad).not.toHaveBeenCalled();
    });

    it('a process that starts without seeds writes none of them', async () => {
        const seedDeclared = jest.fn(async () => 1);
        Database.setStartOptions({ seed: false });
        await Database.seedDeclared({} as any, config, [sample('notices', { seedDeclared })]);
        expect(seedDeclared).not.toHaveBeenCalled();
    });
});

describe('the routes of a module answer 404 while it is off (no restart)', () => {
    const modules = config.MODULES;
    afterEach(() => { delete modules['unit-mod']; });

    function appWith(messageKey?: string) {
        const registry = new ModuleRegistry();
        const router = express.Router();
        router.get('/unit/items', (req, res) => { res.json({ ok: true }); });
        router.post('/unit/items/:id', (req, res) => { res.json({ id: req.params.id }); });
        registry.register(sample('unit-mod', { routes: () => [router], disabledMessage: messageKey }));
        registry.markLoaded(['unit-mod'], []);
        const app = express();
        expect(mountModuleRoutes(app, false, registry)).toEqual(['unit-mod']);
        expect(mountModuleRoutes(app, true, registry)).toEqual([]);
        app.use((req, res) => { res.status(404).json({ info: 'not a route' }); });
        return app;
    }

    it('answers the module message for its own routes and lets the other requests go on', async () => {
        const app = appWith();
        modules['unit-mod'] = true;
        expect((await request(app).get('/unit/items')).body).toEqual({ ok: true });
        modules['unit-mod'] = false;
        const off = await request(app).get('/unit/items');
        expect(off.status).toBe(404);
        expect(off.body.info).toBe('This module is turned off: set MODULES.unit-mod to true in the configuration (no restart needed)');
        expect((await request(app).post('/unit/items/7')).status).toBe(404);
        // Not one of its routes: the next handler answers
        expect((await request(app).get('/other')).body).toEqual({ info: 'not a route' });
        expect((await request(app).delete('/unit/items')).body).toEqual({ info: 'not a route' });
        modules['unit-mod'] = true;
        expect((await request(app).post('/unit/items/7')).body).toEqual({ id: '7' });
    });

    it('uses the message of the module when it has one', async () => {
        const app = appWith('PAYMENTS_DISABLED');
        modules['unit-mod'] = false;
        expect((await request(app).get('/unit/items')).body.info).toMatch(/MODULES\.payments/);
    });

    it('routerHandles reads only the routes, and the gate keeps the routes visible (public routes)', () => {
        const router = express.Router();
        router.use('/unit', (req, res, next) => next());
        router.get('/unit/a', (req, res) => res.end());
        expect(routerHandles(router, 'GET', '/unit/a')).toBe(true);
        expect(routerHandles(router, 'HEAD', '/unit/a')).toBe(true);
        expect(routerHandles(router, 'POST', '/unit/a')).toBe(false);
        expect(routerHandles(router, 'GET', '/unit/b')).toBe(false);
        expect(routerHandles(null as any, 'GET', '/x')).toBe(false);
        const gate: any = gatedRouter('unit-mod', router, new ModuleRegistry());
        expect(gate.stack).toBe((router as any).stack);
        expect(toRouter({ getRouter: () => router })).toBe(router);
        expect(toRouter(router)).toBe(router);
    });
});

describe('MODULES and UDC in the configuration', () => {
    it('reads only MODULES (the removed *.ENABLED switches are ignored); the defaults of the framework fill the rest', () => {
        const raw: any = { AI: { ENABLED: true }, OAUTH: { ENABLED: 'yes' }, QUEUE: { ENABLED: false }, MODULES: { PAYMENTS: 'true', ai: false } };
        const modules = normalizeModulesConfig(raw);
        // Names in lower case; an old switch changes nothing
        expect(modules).toEqual({ payments: true, ai: false, oauth: false, queue: true, webhooks: false, vector: false });
        expect(normalizeModulesConfig({ MODULES: { weird: { x: 1 } } }).weird).toBe(false);
        expect(normalizeConfig({ MODULES: { udc: false } }).MODULES.udc).toBe(false);
    });

    it('UDC.TYPES keeps only valid names (no types when the section is missing)', () => {
        expect(normalizeUdcConfig(undefined)).toEqual({ TYPES: [], CACHE_SECONDS: 300 });
        expect(normalizeUdcConfig({ TYPES: ['CATEGORY', ' REGION ', 'bad name', '', 'X1'] })).toEqual({ TYPES: ['CATEGORY', 'REGION', 'X1'], CACHE_SECONDS: 300 });
        expect(normalizeUdcConfig({ TYPES: 'CATEGORY, REASON' })).toEqual({ TYPES: ['CATEGORY', 'REASON'], CACHE_SECONDS: 300 });
        // The lists are cached 300 seconds by default; 0 turns the cache off; a wrong value gets the default
        expect(normalizeUdcConfig({ CACHE_SECONDS: 0 }).CACHE_SECONDS).toBe(0);
        expect(normalizeUdcConfig({ CACHE_SECONDS: 45 }).CACHE_SECONDS).toBe(45);
        expect(normalizeUdcConfig({ CACHE_SECONDS: -3 }).CACHE_SECONDS).toBe(300);
    });
});

describe('the modules of the application (src/appModules.ts)', () => {
    const registry = new ModuleRegistry();
    registry.register(...APP_MODULES);

    it('the core is config, health, auth, users, roles, logs, audit and privacy', () => {
        expect(APP_MODULES.filter(module => module.core).map(module => module.name).sort())
            .toEqual(['audit', 'auth', 'config', 'health', 'logs', 'privacy', 'roles', 'users']);
    });

    it('every dependency is a module of the list, and the dev configuration can start', () => {
        for (const module of APP_MODULES) {
            for (const dependency of module.dependsOn ?? []) {
                expect(registry.has(dependency)).toBe(true);
            }
        }
        expect(registry.problems(config)).toEqual([]);
        expect(registry.warnings(config)).toEqual([]);
    });

    it('declares the permissions (seeded by the roles of the database), the audited actions and the UDC types', () => {
        // module + actions: the names of the routes (isValidateRole); key: a permission of its own
        for (const permission of registry.permissions()) {
            if (permission.module !== undefined) expect(permission.module).toMatch(/^[A-Z][A-Z_]*$/);
            else expect(permission.key).toMatch(PERMISSION_KEY);
        }
        expect(registry.permissions().map(permission => permission.module)).toEqual(expect.arrayContaining(['PAYMENT', 'USER', 'JOB']));
        expect(registry.permissions().map(permission => permission.key)).toEqual(expect.arrayContaining(['role.manage', 'role.assign', 'session.revoke', 'ui.audit', 'webhook.manage']));
        // The generic CRUD (entity.*) follows AUDIT.ENABLED: it is not a declared action
        expect(registry.auditedActions()).toEqual(expect.arrayContaining(['payment.refunded', 'user.logged_in', 'config.changed', 'role.permissions_changed', 'session.revoked']));
        expect(registry.auditedActions()).not.toContain('entity.created');
        expect(registry.udcTypes()).toEqual(expect.arrayContaining(['REFUND_REASON']));
        // 2.1o: the reasons to cancel a subscription are CANCEL_REASONS (GET /app/capabilities), no longer a UDC type
        expect(registry.udcTypes()).not.toContain('SUBSCRIPTION_CANCEL_REASON');
    });

    it('the migration folders of the modules exist', () => {
        for (const module of APP_MODULES) {
            for (const dir of module.migrations ?? []) {
                expect(fs.existsSync(dir)).toBe(true);
            }
        }
    });
});

describe('the backup of npm run module:purge', () => {
    it('writes every value as a SQL literal the mysql client reads back', () => {
        expect(sqlLiteral(null)).toBe('NULL');
        expect(sqlLiteral(undefined)).toBe('NULL');
        expect(sqlLiteral(12)).toBe('12');
        expect(sqlLiteral(Number.NaN)).toBe('NULL');
        expect(sqlLiteral(BigInt('9007199254740993'))).toBe('9007199254740993');
        expect(sqlLiteral(true)).toBe('1');
        expect(sqlLiteral(Buffer.from('ab'))).toBe("X'6162'");
        expect(sqlLiteral(new Date(2026, 0, 31, 9, 5, 7, 42))).toBe("'2026-01-31 09:05:07.042'");
        expect(sqlLiteral("it's \\ \"x\"\n\r\t\0\b\x1a")).toBe("'it\\'s \\\\ \\\"x\\\"\\n\\r\\t\\0\\b\\Z'");
        expect(sqlLiteral({ a: 1 })).toBe("'{\\\"a\\\":1}'");
        expect(purgeConfirmationText('payments')).toBe('delete payments');
    });
});

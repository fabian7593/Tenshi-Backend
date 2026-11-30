import fs from 'fs';
import path from 'path';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { MODULE_TESTS, moduleFolders, testsOfModule } from '../../automation/ModuleTests';
import { describePlan, planModuleTests } from '../../automation/TestModules';

/*
    npm run test:modules: the tests of the core and of the modules that are on, read from the configuration. The map from a
    module to its tests is the one the convention test checks (automation/ModuleTests.ts).
*/

const ROOT = path.resolve(__dirname, '../..');
const CORE = ['config', 'health', 'auth', 'users', 'roles', 'logs', 'audit', 'privacy'];

describe('the folder and the tests of each module', () => {
    it('the name of a module is not always the name of its folder', () => {
        const folders = moduleFolders(ROOT);
        expect(folders).toMatchObject({ queue: 'jobs', logs: 'log', users: 'user', roles: 'role', organizations: 'organization', oauth: 'auth', vector: 'ai', billing: 'billing' });
        // Every folder of a module has its tests in the map, and every test of the map exists
        expect(new Set(Object.values(folders))).toEqual(new Set(Object.keys(MODULE_TESTS)));
        for (const [unit, wide] of Object.values(MODULE_TESTS)) {
            expect(fs.existsSync(path.join(ROOT, 'test', unit))).toBe(true);
            expect(fs.existsSync(path.join(ROOT, 'test', wide))).toBe(true);
        }
    });

    it('testsOfModule gives the unit test and the database test, and nothing for a module that is not of the framework', () => {
        const folders = moduleFolders(ROOT);
        expect(testsOfModule('webhooks', folders)).toEqual(['test/unit/WebhookBasics.test.ts', 'test/e2e/Webhooks.e2e.test.ts']);
        expect(testsOfModule('queue', folders)).toEqual(['test/unit/QueueBasics.test.ts', 'test/integration/JobQueue.test.ts']);
        expect(testsOfModule('orders', folders)).toEqual([]);
    });
});

describe('the plan: what npm run test:modules runs', () => {
    beforeAll(() => { loadAppModules(); });
    const plan = (modules: Record<string, boolean>) => {
        const config = normalizeConfig({ MODULES: modules });
        return planModuleTests(ROOT, name => moduleRegistry.enabledIn(config, name), moduleRegistry.list());
    };

    it('always runs the core, and only the modules that are on', () => {
        const small = plan({ webhooks: false, payments: false, ai: false, mcp: false });
        expect(small.core).toEqual(CORE);
        expect(small.on).not.toContain('webhooks');
        expect(small.off).toEqual(expect.arrayContaining(['webhooks', 'payments', 'ai', 'mcp']));
        expect(small.files).toContain('test/unit/JWT.test.ts');
        expect(small.files).not.toContain('test/unit/WebhookBasics.test.ts');
        expect(small.files).not.toContain('test/e2e/Mcp.e2e.test.ts');

        const bigger = plan({ webhooks: true, mcp: true });
        expect(bigger.on).toEqual(expect.arrayContaining(['webhooks', 'mcp', 'queue']));
        expect(bigger.files).toEqual(expect.arrayContaining(['test/unit/WebhookBasics.test.ts', 'test/e2e/Mcp.e2e.test.ts']));
        expect(bigger.files.length).toBeGreaterThan(small.files.length);
    });

    it('lists each file once and in order, and leaves out a module of the application', () => {
        const everything = plan({ ai: true, credits: true, payments: true, rag: true, webhooks: true });
        expect(new Set(everything.files).size).toBe(everything.files.length);
        expect(everything.files).toEqual([...everything.files].sort());
        const withOwn = planModuleTests(ROOT, () => true, [...moduleRegistry.list(), { name: 'orders', core: false }]);
        expect(withOwn.on).not.toContain('orders');
        expect(withOwn.off).not.toContain('orders');
    });

    it('describes the plan in a few lines', () => {
        const lines = describePlan({ core: ['auth'], on: [], off: ['ai'], files: ['test/unit/JWT.test.ts'] });
        expect(lines).toEqual(['Core:    auth', 'Modules: (none)', 'Off:     ai', '1 test file(s):', '  test/unit/JWT.test.ts']);
        expect(describePlan({ core: [], on: ['mcp'], off: [], files: [] })[2]).toBe('Off:     (none)');
    });
});

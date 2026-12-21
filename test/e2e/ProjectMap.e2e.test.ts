import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildProjectMap, mapFiles, renderMapMarkdown, runMapCommand } from '../../automation/ProjectMap';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { describeWithDb } from '../support/testEnv';

/*
    The map of the project (npm run tenshi map): it is up to date with the code, it holds what an LLM needs and nothing of
    the machine, and the command writes it, compares it and tells when it is old. If the first test fails, run
    npm run tenshi map (as npm run contract after a route changes). It is an e2e test like the one of the contract: building
    the document of the routes opens the application, and the database connection is part of that.
*/

const ROOT = path.resolve(__dirname, '../..');

// The routes are probed with the connection open, as the application has it; it is closed at the end
beforeAll(async () => { if (process.env.TENSHI_TEST_DB_AVAILABLE === '1') await Database.getInstance(); });
afterAll(async () => { if (process.env.TENSHI_TEST_DB_AVAILABLE === '1') await Database.closeConnection(); });

describeWithDb('the map of the project', () => {
    it('is up to date: .tenshi/map.md and .tenshi/map.json are what the code gives now (npm run tenshi map)', async () => {
        const stale: string[] = [];
        for (const { file, content } of await mapFiles(ROOT)) {
            const current = fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), 'utf8') : null;
            if (current !== content) stale.push(file);
        }
        expect(stale).toEqual([]);
    });

    it('describes every module with its files, routes and who may call them, events, tables and tests', async () => {
        const map = await buildProjectMap(ROOT);
        const byName = Object.fromEntries(map.modules.map(module => [module.name, module]));
        expect(Object.keys(byName).length).toBeGreaterThanOrEqual(30);
        expect(byName.billing).toMatchObject({ core: false, defaultOn: true, folder: 'tenshi/builtin/billing' });
        expect(byName.billing.files.routers).toContain('tenshi/builtin/billing/routers/PlanRoutes.ts');
        expect(byName.billing.files.module).toEqual(['tenshi/builtin/billing/BillingModule.ts']);
        expect(byName.billing.tests).toEqual(['test/unit/BillingBasics.test.ts', 'test/integration/Billing.test.ts']);
        expect(byName.payments.dependsOn).toEqual(['billing', 'queue']);
        expect(byName.payments.tables).toEqual(expect.arrayContaining(['payments']));
        expect(byName.payments.events).toEqual(expect.arrayContaining(['payment.succeeded']));
        expect(byName.health.routes).toEqual([{ method: 'GET', path: '/health', access: 'public' }, { method: 'GET', path: '/ready', access: 'public' }]);
        expect(byName.auth.routes.some(route => route.path === '/auth/login' && route.access === 'public')).toBe(true);
        // A route behind a permission says which one; a route of any signed-in user says "login"
        const accesses = new Set(map.modules.flatMap(module => module.routes.map(route => route.access)));
        expect([...accesses]).toEqual(expect.arrayContaining(['public', 'login']));
        expect([...accesses].some(access => /^[a-z_]+\.[a-z_.]+$/.test(access) || access.startsWith('role:'))).toBe(true);
        // The routes are sorted, so the same code gives the same map
        for (const module of map.modules) {
            const sorted = [...module.routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
            expect(module.routes).toEqual(sorted);
        }
        expect(map.modules.filter(module => module.folder === null)).toEqual([]);
    });

    it('is generic: no path of a machine, no date, no secret', async () => {
        const text = (await mapFiles(ROOT)).map(file => file.content).join('\n');
        expect(text).not.toMatch(/[A-Z]:\\|C:\/Users|Tenshi-trabajo|estado-[A-Z0-9]+\.md|\b20\d\d-\d\d-\d\d\b/);
        expect(text).not.toMatch(/AKIA|sk-ant-|AIza|eyJ[A-Za-z0-9_-]{10,}/);
        const markdown = renderMapMarkdown(await buildProjectMap(ROOT));
        expect(markdown.startsWith('# Project map\n')).toBe(true);
        expect(markdown).toContain('| billing | optional, on by default | - |');
        expect(markdown).toContain('| health | core | - | 2 | 0 |');
        expect(markdown).toContain('- routes: -');
        expect(markdown).toContain('  - GET /health [public]');
        expect(JSON.parse((await mapFiles(ROOT))[1].content).generatedBy).toBe('npm run tenshi map');
    });
});

describeWithDb('npm run tenshi map', () => {
    let root: string;
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-map-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('writes the files, says they are up to date the second time, and --check fails on a file that is old or missing', async () => {
        // The map reads the sources of the project: this folder gets copies of the two files it needs
        for (const dir of ['tenshi/events', 'tenshi/builtin']) fs.mkdirSync(path.join(root, dir), { recursive: true });
        fs.copyFileSync(path.join(ROOT, 'tenshi/events/TenshiEvents.ts'), path.join(root, 'tenshi/events/TenshiEvents.ts'));
        fs.cpSync(path.join(ROOT, 'tenshi/builtin/health'), path.join(root, 'tenshi/builtin/health'), { recursive: true });

        expect((await runMapCommand(root, true)).lines).toEqual(['.tenshi/map.md is out of date: run npm run tenshi map', '.tenshi/map.json is out of date: run npm run tenshi map']);
        const written = await runMapCommand(root, false);
        expect(written).toEqual({ ok: true, lines: ['.tenshi/map.md written', '.tenshi/map.json written'] });
        expect(fs.existsSync(path.join(root, '.tenshi', 'map.json'))).toBe(true);
        expect(await runMapCommand(root, false)).toEqual({ ok: true, lines: ['.tenshi/map.md is already up to date', '.tenshi/map.json is already up to date'] });
        expect(await runMapCommand(root, true)).toEqual({ ok: true, lines: ['.tenshi/map.md is up to date', '.tenshi/map.json is up to date'] });
        fs.appendFileSync(path.join(root, '.tenshi', 'map.md'), 'old');
        const old = await runMapCommand(root, true);
        expect(old.ok).toBe(false);
        expect(old.lines[0]).toContain('is out of date');
    });
});

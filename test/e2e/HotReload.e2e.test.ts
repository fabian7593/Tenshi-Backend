import fs from 'fs';
import path from 'path';
import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The configuration applied while the server runs (SERVER.CONFIG_HOT_RELOAD), with a real listening
    server (TenshiMain) on a COPY of the configuration in .tmp-test (TENSHI_CONFIG): the
    tenshi-config.json of the repository is never edited.

    The modules are loaded with require() inside beforeAll: TENSHI_CONFIG must be set before the
    first module reads the configuration.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const DIR = path.join(ROOT, '.tmp-test', `hot-reload-${run}`);
const CONFIG_FILE = path.join(DIR, 'tenshi-config.json');
const PASSWORD = 'Valid#Pass1';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function editJson(file: string, change: (value: any) => void): void {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(value);
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

/** Waits until [check] is true (the watcher polls every 100 ms and waits 300 ms after the last save). */
async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await check()) return;
        await sleep(100);
    }
    throw new Error('the change was not applied in time');
}

describeWithDb('e2e: tenshi-config.json applied without a restart (hot reload)', () => {
    let server: http.Server;
    let api: () => request.Agent;
    let config: any;
    let apiKey = '';
    const tokens: Record<string, string> = {};
    const lines: string[] = [];
    let previousConfigEnv: string | undefined;
    let previousPort: string | undefined;
    let modules: any;

    beforeAll(async () => {
        fs.mkdirSync(DIR, { recursive: true });
        const copy = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));
        copy.MODULES.oauth = true;
        copy.OAUTH.FRONTEND_REDIRECT_URL = 'http://localhost:4200/oauth/callback';
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(copy, null, 2));

        previousConfigEnv = process.env.TENSHI_CONFIG;
        previousPort = process.env.TENSHI_PORT;
        process.env.TENSHI_CONFIG = CONFIG_FILE;
        process.env.TENSHI_PORT = '0';

        const original = console.log;
        jest.spyOn(console, 'log').mockImplementation((...args: any[]) => {
            const text = args.map(String).join(' ');
            if (/^\[config\]/.test(text)) lines.push(text); else original(...args);
        });

        const ConfigManager = require('@TenshiJS/config/ConfigManager').default;
        config = ConfigManager.getInstance().getConfig();
        expect(ConfigManager.getInstance().getConfigPath()).toBe(CONFIG_FILE);
        apiKey = config.SERVER.SECRET_API_KEY;
        const EmailService = require('@TenshiJS/services/EmailServices/EmailService').default;
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);

        modules = {
            app: require('@TenshiJS/app/App'),
            Database: require('@TenshiJS/persistance/TypeORMConnection').Database,
            User: require('@TenshiJS/entity/User').User,
            hashPassword: require('@TenshiJS/utils/encryptionUtils').hashPassword,
        };
        // A module of this test only, off at start and never installed: turning it on needs a restart
        const express = require('express');
        const probeRouter = express.Router();
        probeRouter.get('/hotreload-probe', (req: any, res: any) => res.json({ ok: true }));
        const { defineModule } = require('@TenshiJS/modules/defineModule');
        require('@TenshiJS/modules/ModuleRegistry').moduleRegistry.register(defineModule({
            name: 'hotreload-probe', version: '1.0.0', description: 'A module of the hot reload test', routes: () => [probeRouter],
        }));
        server = await modules.app.TenshiMain({ hotReloadIntervalMs: 100 });
        const port = (server.address() as AddressInfo).port;
        api = () => request(`http://127.0.0.1:${port}`) as any;

        const ds = await modules.Database.getInstance();
        await ds.getRepository(modules.User).save(Object.assign(new modules.User(), {
            email: `${run}-customer@example.com`, first_name: 'Ana', last_name: 'Ejemplo', password: await modules.hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
        }));
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.customer = await login(`${run}-customer@example.com`, PASSWORD);
    });

    afterAll(async () => {
        const { Like, MoreThanOrEqual } = require('typeorm');
        const ds = await modules.Database.getInstance();
        const ids = (await ds.getRepository(modules.User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] })).map((u: any) => String(u.id));
        if (ids.length) await ds.query('DELETE FROM audit_logs WHERE actor_id IN (?) OR entity_id IN (?)', [ids, ids]);
        await ds.getRepository(modules.User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(modules.User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(new Date(Date.now() - 600_000)) });
        await ds.query('DELETE FROM logs WHERE created_date >= ?', [new Date(Date.now() - 600_000)]);
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [new Date(Date.now() - 600_000)]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [new Date(Date.now() - 600_000)]);
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [new Date(Date.now() - 600_000)]);
        await ds.query('DELETE FROM ai_usage WHERE created_date >= ?', [new Date(Date.now() - 600_000)]);
        const since = new Date(Date.now() - 600_000);
        await ds.query('DELETE FROM ai_messages WHERE created_date >= ?', [since]);
        await ds.query('DELETE FROM ai_conversations WHERE created_date >= ?', [since]);
        await modules.app.Shutdown();
        jest.restoreAllMocks();
        if (previousConfigEnv === undefined) delete process.env.TENSHI_CONFIG; else process.env.TENSHI_CONFIG = previousConfigEnv;
        if (previousPort === undefined) delete process.env.TENSHI_PORT; else process.env.TENSHI_PORT = previousPort;
        fs.rmSync(DIR, { recursive: true, force: true });
    });

    /** A login always starts with a client_state */
    const GOOGLE_START = '/auth/oauth/google/start?client_state=hot-reload-client-state-0001';

    const bearer = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    it('a login provider is turned on in the file and its route starts to answer', async () => {
        const before = await api().get(GOOGLE_START);
        expect(before.status).toBe(404);
        expect(before.body.info).toMatch(/ENABLED/);

        editJson(CONFIG_FILE, (c) => {
            Object.assign(c.OAUTH.PROVIDERS.GOOGLE, {
                ENABLED: true, CLIENT_ID: 'hot-reload-client', CLIENT_SECRET: `test-only-${run}`,
                AUTHORIZATION_URL: 'http://127.0.0.1:9/authorize', TOKEN_URL: 'http://127.0.0.1:9/token', JWKS_URL: 'http://127.0.0.1:9/jwks',
            });
        });
        await waitFor(async () => (await api().get(GOOGLE_START)).status === 302);
        const after = await api().get(GOOGLE_START);
        expect(after.headers.location).toMatch(/^http:\/\/127\.0\.0\.1:9\/authorize\?/);
        expect(lines.some(line => line.includes('applied without a restart') && line.includes('OAUTH.PROVIDERS.GOOGLE.ENABLED'))).toBe(true);
        // Never a value in the log, only key names
        expect(lines.join('\n')).not.toContain(`test-only-${run}`);
    });

    it('a rate limit changes without a restart', async () => {
        editJson(CONFIG_FILE, (c) => { c.OAUTH.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 }; });
        await waitFor(() => config.OAUTH.RATE_LIMIT.MAX_REQUESTS === 2);
        const statuses = [];
        for (let i = 0; i < 3; i++) statuses.push((await api().get(GOOGLE_START)).status);
        expect(statuses).toEqual([302, 302, 429]);

        editJson(CONFIG_FILE, (c) => { c.OAUTH.RATE_LIMIT.MAX_REQUESTS = 50; });
        await waitFor(() => config.OAUTH.RATE_LIMIT.MAX_REQUESTS === 50);
        expect((await api().get(GOOGLE_START)).status).toBe(302);
    });

    it('MODULES.ai is turned off: the AI routes answer that they are disabled (and on again)', async () => {
        expect((await api().post('/ai/chat').set(bearer('admin')).send({ message: 'hi' })).status).toBe(200);
        editJson(CONFIG_FILE, (c) => { c.MODULES.ai = false; });
        await waitFor(() => config.MODULES.ai === false);
        const off = await api().post('/ai/chat').set(bearer('admin')).send({ message: 'hi' });
        expect(off.status).toBe(404);
        expect(off.body.info).toMatch(/MODULES\.ai/);
        editJson(CONFIG_FILE, (c) => { c.MODULES.ai = true; });
        await waitFor(() => config.MODULES.ai === true);
        expect((await api().post('/ai/chat').set(bearer('admin')).send({ message: 'hi' })).status).toBe(200);
    });

    it('A1 modules: one turned off answers 404 at once and works again when it is on; one that others need is never turned off', async () => {
        expect((await api().get('/udc/types').set(bearer('admin'))).status).toBe(200);
        editJson(CONFIG_FILE, (c) => { c.MODULES.udc = false; });
        await waitFor(() => config.MODULES.udc === false);
        const off = await api().get('/udc/types').set(bearer('admin'));
        expect(off.status).toBe(404);
        expect(off.body.info).toMatch(/MODULES\.udc/);
        // The other modules are not touched
        expect((await api().get('/audit').set(bearer('admin'))).status).toBe(200);
        editJson(CONFIG_FILE, (c) => { c.MODULES.udc = true; });
        await waitFor(() => config.MODULES.udc === true);
        expect((await api().get('/udc/types').set(bearer('admin'))).status).toBe(200);

        // The reloads of the configuration and the modules turned off and on are always audited
        const ds = await modules.Database.getInstance();
        await waitFor(async () => Number((await ds.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'module.enabled' AND entity_id = 'udc' AND created_date >= ?",
            [new Date(Date.now() - 60_000)]))[0].n) > 0);
        const rows = await ds.query("SELECT action, is_security FROM audit_logs WHERE entity IN ('Module', 'Config') AND created_date >= ?", [new Date(Date.now() - 60_000)]);
        expect(rows.map((row: any) => row.action)).toEqual(expect.arrayContaining(['config.changed', 'module.disabled', 'module.enabled']));
        expect(rows.every((row: any) => Number(row.is_security) === 1)).toBe(true);

        // webhooks and payments need the queue: the new file is not taken, and the log says why
        editJson(CONFIG_FILE, (c) => { c.MODULES.queue = false; });
        await waitFor(() => lines.some(line => line.includes('was NOT applied') && line.includes('needs "queue"')));
        expect(config.MODULES.queue).toBe(true);
        editJson(CONFIG_FILE, (c) => { c.MODULES.queue = true; });
        // The next tests look for their own lines of the log
        await sleep(700);
        lines.splice(0);
    });

    it('A1 modules: turning on a module this process did not load at start needs a restart, and the log says so', async () => {
        editJson(CONFIG_FILE, (c) => { c.MODULES['hotreload-probe'] = true; });
        await waitFor(() => lines.some(line => line.includes('after a restart') && line.includes('MODULES.hotreload-probe')));
        // Applied to the configuration, but not in this process: its routes are not there
        expect(config.MODULES['hotreload-probe']).toBe(true);
        expect((await api().get('/hotreload-probe').set(bearer('admin'))).status).toBe(404);
        editJson(CONFIG_FILE, (c) => { delete c.MODULES['hotreload-probe']; });
        await waitFor(() => config.MODULES['hotreload-probe'] === undefined);
        lines.splice(0);
    });

    it('A permission given in the database applies without a restart', async () => {
        expect((await api().get('/audit').set(bearer('customer'))).status).toBe(403);

        // A permission given in the database: at once in this process (its cache is emptied)
        const { grantForTest } = require('../support/rbac');
        const revoke = await grantForTest('CUSTOMER', ['audit.get_all']);
        try {
            expect((await api().get('/audit').set(bearer('customer'))).status).toBe(200);
        } finally {
            await revoke();
        }
        expect((await api().get('/audit').set(bearer('customer'))).status).toBe(403);
    });

    it('a broken configuration file is not taken: the one in use stays and the log says why', async () => {
        const before = JSON.stringify(config);
        fs.writeFileSync(CONFIG_FILE, '{ "SERVER": { "PORT": ');
        await waitFor(() => lines.some(line => line.includes('tenshi-config.json was NOT applied')));
        expect(lines.find(line => line.includes('tenshi-config.json was NOT applied'))).toMatch(/the configuration in use stays: it is not valid JSON/);
        expect(JSON.stringify(config)).toBe(before);
        expect((await api().get('/health')).status).toBe(200);
        expect((await api().post('/ai/chat').set(bearer('admin')).send({ message: 'hi' })).status).toBe(200);
    });

    it('a key that needs a restart is applied to the object and named in the log (never its value)', async () => {
        const copy = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));
        copy.MODULES.oauth = true;
        copy.DB.CONNECTION_LIMIT = 7;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(copy, null, 2));
        await waitFor(() => lines.some(line => line.includes('after a restart') && line.includes('DB.CONNECTION_LIMIT')));
        // The database still works with the pool of the start
        expect((await api().get('/ready')).status).toBe(200);
    });
});

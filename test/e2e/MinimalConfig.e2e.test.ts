import fs from 'fs';
import path from 'path';
import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { describeWithDb, newRunId } from '../support/testEnv';
import { ENV_OVERRIDES } from '../../tenshi/config/ConfigManager';
import { SECRET_CONFIG_PATHS, buildConfig, defaultAnswers, environmentConfig } from '../../automation/Init';
import { loadModuleCatalog } from '../../automation/ModuleCatalog';
import { modulesTheProjectNeeds, projectModules, readSampleConfig } from '../support/testConfig';

/*
    The small configuration the installer writes (preset Basic: the core and four modules, nothing else) starts the
    app and serves what was chosen. The modules of the project (src/modules) are off here, with what the tests turned on for them. Every section it does not have is filled with the defaults of the framework, and the
    modules that are off answer 404. The secrets come from the environment, as they do in a real project. The copy of
    the file lives in .tmp-test: the tenshi-config.json of the project is neither read nor edited.

    The modules are loaded with require() inside beforeAll: TENSHI_CONFIG must be set before the first module reads the
    configuration.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const DIR = path.join(ROOT, '.tmp-test', `minimal-config-${run}`);
const CONFIG_FILE = path.join(DIR, 'tenshi-config.prod.json');

describeWithDb('e2e: the small configuration of the preset Basic starts the app', () => {
    let server: http.Server;
    let api: () => request.Agent;
    let apiKey = '';
    let adminToken = '';
    let modules: any;
    let written: any;
    const previous: Record<string, string | undefined> = {};

    beforeAll(async () => {
        fs.mkdirSync(DIR, { recursive: true });
        const template = readSampleConfig();
        const catalog = await loadModuleCatalog();
        written = environmentConfig(buildConfig(template, { ...defaultAnswers(), preset: 'basic', superAdminEmail: template.SUPER_ADMIN.USER_EMAIL }, catalog), 'prod');
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(written, null, 2));

        // The secrets of the project are in the environment (the installer puts them in .env)
        const environment: Record<string, string> = { TENSHI_CONFIG: CONFIG_FILE, TENSHI_PORT: '0' };
        for (const name of modulesTheProjectNeeds()) {
            previous[`TENSHI__MODULES__${name}`] = process.env[`TENSHI__MODULES__${name}`];
            delete process.env[`TENSHI__MODULES__${name}`];
        }
        for (const name of projectModules().keys()) environment[`TENSHI__MODULES__${name}`] = 'false';
        // (the database keeps the credentials of the test environment)
        for (const dotted of SECRET_CONFIG_PATHS.filter(dotted => !dotted.startsWith('DB.'))) {
            const variable = ENV_OVERRIDES.find(([, target]) => target === dotted)?.[0];
            const value = dotted.split('.').reduce((acc: any, key) => acc?.[key], template);
            if (variable && typeof value === 'string') environment[variable] = value;
        }
        for (const [name, value] of Object.entries(environment)) {
            previous[name] = process.env[name];
            process.env[name] = value;
        }
        jest.spyOn(console, 'log').mockImplementation(() => undefined);

        // The catalog above loaded the application with the configuration of the tests: start again with a clean registry of modules
        jest.resetModules();
        const ConfigManager = require('@TenshiJS/config/ConfigManager').default;
        expect(ConfigManager.getInstance().getConfigPath()).toBe(CONFIG_FILE);
        apiKey = ConfigManager.getInstance().getConfig().SERVER.SECRET_API_KEY;
        const EmailService = require('@TenshiJS/services/EmailServices/EmailService').default;
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        modules = {
            app: require('@TenshiJS/app/App'),
            Database: require('@TenshiJS/persistance/TypeORMConnection').Database,
            config: ConfigManager.getInstance().getConfig(),
        };
        server = await modules.app.TenshiMain();
        api = () => request(`http://127.0.0.1:${(server.address() as AddressInfo).port}`) as any;
        const login = await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: modules.config.SUPER_ADMIN.USER_EMAIL, password: modules.config.SUPER_ADMIN.PASSWORD });
        adminToken = login.body?.data?.access_token ?? '';
    });

    afterAll(async () => {
        const ds = await modules.Database.getInstance();
        const since = new Date(Date.now() - 600_000);
        await ds.query('DELETE FROM logs WHERE created_date >= ?', [since]);
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [since]);
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [since]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [since]);
        await modules.app.Shutdown();
        jest.restoreAllMocks();
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
        fs.rmSync(DIR, { recursive: true, force: true });
    });

    it('the file has the core and what was chosen, and no section of a module that is off', () => {
        expect(Object.keys(written)).not.toEqual(expect.arrayContaining(['PAYMENTS', 'AI', 'CREDITS', 'WEBHOOKS', 'MCP', 'OAUTH']));
        expect(written.MODULES).toMatchObject({ email: true, notification: true, openapi: true, billing: false, organizations: false, queue: false });
        expect(written.OPENAPI.PRODUCTION).toBe('protected');
        expect(written.SERVER.IS_DEBUGGING).toBe(false);
        // The framework fills what the file does not have
        expect(modules.config.PAYMENTS.PROVIDERS).toBeDefined();
        expect(modules.config.QUEUE.CONCURRENCY).toBeGreaterThan(0);
    });

    it('the app answers: the health check, the login of the administrator and the routes of the core', async () => {
        expect((await api().get('/health')).status).toBe(200);
        expect(adminToken).not.toBe('');
        const me = await api().get('/me/permissions').set({ authorization: `Bearer ${adminToken}`, 'x-api-key': apiKey });
        expect(me.status).toBe(200);
    });

    it('the modules that were not chosen answer 404, and the OpenAPI document is never public', async () => {
        const headers = { authorization: `Bearer ${adminToken}`, 'x-api-key': apiKey };
        expect((await api().get('/plans').set('x-api-key', apiKey)).status).toBe(404);
        expect((await api().get('/payments').set(headers)).status).toBe(404);
        // Production serves it only to who holds the permission openapi.read: nobody without a token, the administrator yes
        expect([400, 401]).toContain((await api().get('/openapi.json')).status);
        expect((await api().get('/openapi.json').set(headers)).status).toBe(200);
    });
});

import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import request from 'supertest';
import { Express, Router } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import { Validator } from '@seriousme/openapi-schema-validator';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { routesOf } from '@TenshiJS/middlewares/PublicRoutes';
import { APPLICATION_TAG, routeRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { collectRoutes } from '@TenshiJS/openapi/RouteCollector';
import { forgetDocument } from '@TenshiJS/openapi/OpenApiService';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import * as RouteProbe from '@TenshiJS/openapi/RouteProbe';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import { callProvider } from '@TenshiJS/payments/PaymentHttp';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import OpenApiController from '@TenshiJS/builtin/openapi/controllers/OpenApiController';
import { createApp } from '@TenshiJS/app/App';
import { contractFiles } from '../../automation/Contract';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The contract of the API end to end:
      - GET /openapi.json and the Swagger UI: open in development; in production off (404) or protected
        (JWT, API key and the permission openapi.read); off with the module;
      - every route the app mounts is in the document (and the document has no route the app lacks);
      - the generated files of the repository (openapi.json, the Postman collection and environment, the
        TypeScript client) are the ones the code makes today, the document is OpenAPI 3.1, the Postman
        collection matches it and the client compiles.
    It only removes the rows it created.
*/

const ROOT = path.resolve(__dirname, '../..');
const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const clientEmail = `${run}-client@example.com`;

/** "METHOD /path/{x}" of the operations of a document. */
function operationsOf(document: any): string[] {
    return Object.entries<any>(document.paths).flatMap(([route, operations]) =>
        Object.keys(operations).map(method => `${method.toUpperCase()} ${route.replace(/\{[^}]+\}/g, '{x}')}`)).sort();
}

describeWithDb('e2e E: the contract of the API (OpenAPI, Swagger UI, Postman, TypeScript client)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = { debug: config.SERVER.IS_DEBUGGING, production: config.OPENAPI.PRODUCTION, openapi: config.MODULES.openapi };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        // Every module, so every route of the application is mounted (embeddings, with the fake provider of the tests; mcp)
        Object.assign(config.MODULES, { vector: true, semantic: true, oauth: true, credits: true, embeddings: true, mcp: true });
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: clientEmail, first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.client = await login(clientEmail, PASSWORD);
    });

    afterEach(() => {
        config.SERVER.IS_DEBUGGING = original.debug;
        config.OPENAPI.PRODUCTION = original.production;
        config.MODULES.openapi = original.openapi;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   Who may read the contract
    //*************************************** */
    it('contract: every operation has an example of its request body and of its answer (a mock backend and the tests of a client use them)', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const document = JSON.parse((await api().get('/openapi.json')).text);
        const missing: string[] = [];
        let operations = 0;
        for (const [route, methods] of Object.entries<any>(document.paths)) {
            for (const [method, operation] of Object.entries<any>(methods)) {
                operations++;
                const where = `${method.toUpperCase()} ${route}`;
                for (const media of Object.values<any>(operation.requestBody?.content ?? {})) {
                    if (media.example === undefined) missing.push(`${where}: request`);
                }
                // A file download (a PDF, the file of a report) has no JSON envelope to give an example of
                if (['application/pdf', 'application/octet-stream'].some(type => operation.responses?.['200']?.content?.[type])) continue;
                const answer = operation.responses?.['200']?.content?.['application/json'];
                if (!answer || answer.example === undefined || answer.example.status?.http_code !== 200) missing.push(`${where}: response`);
            }
        }
        expect(operations).toBeGreaterThan(100);
        expect(missing).toEqual([]);
        // The ones the guides document are written, not made: login, refresh and the context of the session
        const login = document.paths['/auth/login'].post;
        expect(login.requestBody.content['application/json'].example).toEqual({ email: '{{super_admin_email}}', password: '{{super_admin_password}}' });
        expect(login.responses['200'].content['application/json'].example.data).toEqual(expect.objectContaining({ access_token: '<access-token>' }));
        expect(document.paths['/me/context'].get.responses['200'].content['application/json'].example.data.tenancy).toBe('multi');
        // A list shows its pagination block, a failure its envelope
        expect(document.paths['/User/get_all'].get.responses['200'].content['application/json'].example.pagination.total).toBe(1);
        expect(document.components.responses.Error401.content['application/json'].example).toEqual(expect.objectContaining({ data: null }));
    });

    it('contract: the email and the password of the routes that follow a rule carry its pattern and lengths (a client validates before it sends)', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const document = JSON.parse((await api().get('/openapi.json')).text);
        const passwordRule = { pattern: expect.stringContaining('\\p{Ll}'), 'x-pattern-flags': 'u', minLength: 8, maxLength: 128 };
        const emailRule = { pattern: expect.stringContaining('(?=.{3,254}$)'), minLength: 3, maxLength: 254 };
        // Register and create user share the input of the user (the entity); forgot password only reads the email
        const user = document.components.schemas.UserInput.properties;
        expect(user.password).toMatchObject(passwordRule);
        expect(user.email).toMatchObject(emailRule);
        // The reset of the password and the invitations describe their own body
        const reset = document.paths['/reset_password/{forgotPassToken}'].post.requestBody.content['application/json'].schema;
        expect(reset.properties.password).toMatchObject(passwordRule);
        // (the organizations are not mounted in this app: the invitation is read from the generated openapi.json, which another test keeps up to date)
        const generated = JSON.parse(fs.readFileSync(path.join(ROOT, 'openapi.json'), 'utf8'));
        const invite = generated.paths['/organization_invitation/add'].post.requestBody.content['application/json'].schema;
        expect(invite.properties.email).toMatchObject(emailRule);
        // The login does not check the complexity: only the maximum
        const login = document.paths['/auth/login'].post.requestBody.content['application/json'].schema;
        expect(login.properties.password).toEqual({ type: 'string', maxLength: 128 });
    });

    it('contract: a page is asked with page and size and answered with its pagination (both or none), and a name of the path is never in the query too', () => {
        // The generated file has every module on (the organizations are not mounted in this app)
        const generated = JSON.parse(fs.readFileSync(path.join(ROOT, 'openapi.json'), 'utf8'));
        const wrong: string[] = [];
        for (const [route, methods] of Object.entries<any>(generated.paths)) {
            for (const [method, operation] of Object.entries<any>(methods)) {
                const names = (where: string) => (operation.parameters ?? []).filter((parameter: any) => parameter.in === where).map((parameter: any) => parameter.name);
                const paged = names('query').includes('page') && names('query').includes('size');
                const answers = JSON.stringify(operation.responses?.['200']?.content?.['application/json']?.schema ?? {}).includes('schemas/Pagination');
                if (paged !== answers) wrong.push(`${method} ${route}: ${paged ? 'page and size without pagination' : 'pagination without page and size'}`);
                for (const name of names('path')) if (names('query').includes(name)) wrong.push(`${method} ${route}: ${name} in the path and in the query`);
            }
        }
        expect(wrong).toEqual([]);
        // What the web found (2.1q)
        for (const route of ['/organization/get_all', '/organization/console/{id}/members']) {
            expect(generated.paths[route].get.parameters.map((parameter: any) => parameter.name)).toEqual(expect.arrayContaining(['page', 'size', 'q']));
        }
        expect(Object.keys(generated.paths['/organization_member/edit'].put.responses)).toContain('402');
        for (const action of ['pause', 'resume', 'transfer']) {
            expect(generated.paths[`/organization/clients/{id}/${action}`].post.parameters).toEqual([expect.objectContaining({ name: 'id', in: 'path', required: true })]);
        }
    });

    it('development: the document is open (no token, no key), valid OpenAPI 3.1, and the same answer twice', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const answer = await api().get('/openapi.json');
        expect(answer.status).toBe(200);
        expect(answer.headers['content-type']).toContain('application/json');
        const document = JSON.parse(answer.text);
        expect(document.openapi).toBe('3.1.0');
        expect(document.paths['/udc/get_all'].get['x-permission']).toBe('unit_dynamic_central.get_all');
        expect(document.paths['/openapi.json']).toBeDefined();
        const result = await new Validator().validate(document);
        expect(result.errors ?? null).toBeNull();
        expect((await api().get('/openapi.json')).text).toBe(answer.text);
    });

    it('development: the Swagger UI page and its files (and nothing else of the package)', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const page = await api().get('/docs');
        expect(page.status).toBe(200);
        expect(page.headers['content-type']).toContain('text/html');
        expect(page.text).toContain('/docs/swagger-ui-bundle.js');
        expect(page.text).not.toMatch(/<script>/);
        // Only files of this server, so the Content-Security-Policy of helmet lets the page work
        expect(page.headers['content-security-policy']).toContain("script-src 'self'");
        const initializer = await api().get('/docs/swagger-initializer.js');
        expect(initializer.status).toBe(200);
        expect(initializer.headers['content-type']).toContain('javascript');
        expect(initializer.text).toContain('"/openapi.json"');
        for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-ui-standalone-preset.js']) {
            const asset = await api().get(`/docs/${file}`);
            expect([file, asset.status]).toEqual([file, 200]);
        }
        expect((await api().get('/docs/package.json')).status).toBe(404);
        expect((await api().get('/docs/..%2Fpackage.json')).status).toBe(404);
    });

    it('the Swagger UI says what is missing when its package is not installed', async () => {
        class WithoutPackage extends OpenApiController {
            protected uiFolder() { return null; }
        }
        config.SERVER.IS_DEBUGGING = true;
        const sent: any[] = [];
        const res: any = { headersSent: false, locals: {}, status(code: number) { sent.push(code); return res; }, json(body: any) { sent.push(body); return res; } };
        await new WithoutPackage().docs({} as any, res, '');
        expect(sent[0]).toBe(404);
        expect(sent[1].info).toContain('swagger-ui-dist');
    });

    it('production, off (the default): the document and the Swagger UI answer 404, even with a token', async () => {
        config.SERVER.IS_DEBUGGING = false;
        const document = await api().get('/openapi.json').set(as('admin'));
        expect(document.status).toBe(404);
        expect(document.body.info).toContain('OPENAPI.PRODUCTION');
        expect((await api().get('/docs')).status).toBe(404);
        expect((await api().get('/docs/swagger-ui.css')).status).toBe(404);
    });

    it('production, protected: it needs a token, the API key and the permission openapi.read', async () => {
        config.SERVER.IS_DEBUGGING = false;
        config.OPENAPI.PRODUCTION = 'protected';
        expect((await api().get('/openapi.json')).status).toBe(400);
        expect((await api().get('/openapi.json').set('authorization', `Bearer ${tokens.admin}`)).status).toBeGreaterThanOrEqual(400);
        expect((await api().get('/openapi.json').set(as('client'))).status).toBe(403);
        const allowed = await api().get('/openapi.json').set(as('admin'));
        expect(allowed.status).toBe(200);
        expect(JSON.parse(allowed.text).openapi).toBe('3.1.0');
        // The Swagger UI is for development only: a browser page cannot send the token
        expect((await api().get('/docs').set(as('admin'))).status).toBe(404);
    });

    it('the module off: its routes answer 404 with what to set', async () => {
        config.MODULES.openapi = false;
        const answer = await api().get('/openapi.json');
        expect(answer.status).toBe(404);
        expect(answer.body.info).toContain('MODULES.openapi');
    });

    //*************************************** */
    //   What the document says
    //*************************************** */
    it('has every route the app mounts, and only those (the module organizations is off in single mode)', async () => {
        config.SERVER.IS_DEBUGGING = true;
        forgetDocument();
        const document = JSON.parse((await api().get('/openapi.json')).text);
        const documented = operationsOf(document);
        const mounted = [...routesOf(app)!.flatMap(route => [...route.methods].map(method =>
            `${method} ${route.pattern.replace(/:[A-Za-z0-9_]+/g, '{x}')}`))].sort();
        // Mounted but off: organizations in single mode, and a module installed in this database that MODULES turns off
        // (its routes stay behind the 404 gate and the document leaves them out)
        const off = routeRegistry.claimedModules().filter(name => moduleRegistry.has(name) && !moduleRegistry.isActive(name));
        expect(off).toContain('organizations');
        const inactive = routeRegistry.routes(off).map(route =>
            `${route.method.toUpperCase()} ${route.path.replace(/:[A-Za-z0-9_]+/g, '{x}')}`).sort();

        expect(inactive.length).toBeGreaterThan(10);
        expect(mounted.filter(route => !documented.includes(route))).toEqual(inactive);
        expect(documented.filter(operation => !mounted.includes(operation))).toEqual([]);
        expect(documented.length).toBeGreaterThan(190);
    });

    it('convention: every route builds its RequestHandlerBuilder before any work, or is marked noProbe()', async () => {
        const registered = routeRegistry.routes();
        const documented = await collectRoutes(registered);
        const unprobed = documented.filter(route => !route.probed);
        // A route the probe could not stop at its builder must be marked noProbe(): it does real work first
        const unmarked = unprobed.filter(route => {
            const source = registered.find(item => item.method === route.method && item.path === route.path)!;
            const last = source.handlers[source.handlers.length - 1] as any;
            return last?.tenshiNoProbe !== true;
        }).map(route => `${route.method} ${route.path}`);
        expect(documented.length).toBeGreaterThan(150);
        expect(unmarked).toEqual([]);
    });
    it('says what the routes declare: permissions, the public ones, the headers of idempotency, the token of the login', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const document = JSON.parse((await api().get('/openapi.json')).text);
        expect(document.paths['/cache/stats'].get['x-permission']).toBe('cache.read');
        expect(document.paths['/auth/login'].post.security).toEqual([{ apiKeyAuth: [] }]);
        expect(document.paths['/auth/login'].post.requestBody.content['application/json'].schema.required).toEqual(['email', 'password']);
        expect(document.paths['/health'].get.security).toEqual([]);
        expect(document.paths['/plans'].get.security).toEqual([{ apiKeyAuth: [] }]);
        const idempotency = (document.paths['/payments/{id}/refund'].post.parameters as any[]).find(parameter => parameter.name === 'Idempotency-Key');
        expect(idempotency).toMatchObject({ in: 'header', required: true });
        expect(document.paths['/uploads/files/{id}'].patch.requestBody.content['application/offset+octet-stream']).toBeDefined();
        expect(document.paths['/uploads/files'].post.parameters.map((parameter: any) => parameter.name)).toEqual(['Tus-Resumable', 'Upload-Length', 'Upload-Metadata']);
        expect(document.paths['/Document/add'].post.requestBody.content['multipart/form-data']).toBeDefined();
        // The 200 of a generic route is the entity of its DTO
        const answer = document.paths['/udc/get'].get.responses['200'].content['application/json'].schema.properties.data;
        expect(answer).toEqual({ $ref: '#/components/schemas/UnitDynamicCentral' });
        expect(document.components.schemas.UnitDynamicCentral.properties.code).toEqual({ type: 'string', maxLength: 100 });
    });

    it('documents a router that belongs to no module under the tag "application", and the document follows the routes', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const router = Router();
        router.get('/application-probe', (_req, res) => { res.end(); });
        routeRegistry.claim(APPLICATION_TAG, [router]);
        try {
            const document = JSON.parse((await api().get('/openapi.json')).text);
            expect(document.paths['/application-probe'].get.tags).toEqual([APPLICATION_TAG]);
            expect(document.tags.find((tag: any) => tag.name === APPLICATION_TAG)).toEqual({ name: APPLICATION_TAG, description: '' });
        } finally {
            routeRegistry.claim(APPLICATION_TAG, []);
        }
        const without = JSON.parse((await api().get('/openapi.json')).text);
        expect(without.paths['/application-probe']).toBeUndefined();
    });

    it('a route that writes to the database or calls a provider before building its handler does neither while it is probed', async () => {
        config.SERVER.IS_DEBUGGING = true;
        const code = `${run}-probe`;
        const calls: string[] = [];
        const repository = new GenericRepository(UnitDynamicCentral);
        const router = Router();
        router.post(`/probe-writes-${run}`, async (req, res) => {
            await repository.add({ code, name: 'written by a probe' });
            new RequestHandlerBuilder(res, req).setMethod('x').isValidateRole('X').build();
        });
        router.post(`/probe-sends-${run}`, async (req, res) => {
            await callProvider('http://127.0.0.1:1/never', { method: 'GET', timeoutMs: 1000, provider: 'fake' }, (async () => { calls.push('sent'); return { ok: true, status: 200, text: async () => '{}' } as any; }) as any);
            new RequestHandlerBuilder(res, req).setMethod('x').isValidateRole('X').build();
        });
        router.post(`/probe-connects-${run}`, async (req, res) => {
            await Database.getInstance();
            new RequestHandlerBuilder(res, req).setMethod('x').build();
        });
        routeRegistry.claim(APPLICATION_TAG, [router]);
        const ds = await Database.getInstance();
        const count = async () => Number((await ds.query('SELECT COUNT(*) AS n FROM units_dynamic_central WHERE code = ?', [code]))[0].n);
        try {
            expect(await count()).toBe(0);
            const document = JSON.parse((await api().get('/openapi.json')).text);
            // Documented by method and path only: the route stopped before it built its handler
            for (const name of ['writes', 'sends', 'connects']) {
                const operation = document.paths[`/probe-${name}-${run}`].post;
                expect(operation['x-role-module']).toBeUndefined();
                expect(operation.summary).toBe(`POST /probe-${name}-${run}`);
            }
            expect(await count()).toBe(0);
            expect(calls).toEqual([]);
        } finally {
            routeRegistry.claim(APPLICATION_TAG, []);
            await ds.query('DELETE FROM units_dynamic_central WHERE code = ?', [code]);
        }
    });

    it('production never probes: it serves the file of npm run openapi, only for the modules that are on', async () => {
        config.SERVER.IS_DEBUGGING = false;
        config.OPENAPI.PRODUCTION = 'protected';
        forgetDocument();
        const probe = jest.spyOn(RouteProbe, 'probeRoute');
        const cacheWas = config.MODULES.cache;
        try {
            const full = await api().get('/openapi.json').set(as('admin'));
            expect(full.status).toBe(200);
            expect(JSON.parse(full.text).paths['/cache/stats']).toBeDefined();
            config.MODULES.cache = false;
            const filtered = JSON.parse((await api().get('/openapi.json').set(as('admin'))).text);
            expect(filtered.paths['/cache/stats']).toBeUndefined();
            expect(filtered.paths['/udc/get_all']).toBeDefined();
            expect(filtered.tags.map((tag: any) => tag.name)).not.toContain('cache');
            // Read again: from memory, the same
            expect((await api().get('/openapi.json').set(as('admin'))).status).toBe(200);
            expect(probe).not.toHaveBeenCalled();
        } finally {
            config.MODULES.cache = cacheWas;
            probe.mockRestore();
        }
    });

    it('production without the file: 404 that says how to make it', async () => {
        config.SERVER.IS_DEBUGGING = false;
        config.OPENAPI.PRODUCTION = 'protected';
        const fileWas = config.OPENAPI.FILE;
        config.OPENAPI.FILE = `no-such-openapi-${run}.json`;
        try {
            const answer = await api().get('/openapi.json').set(as('admin'));
            expect(answer.status).toBe(404);
            expect(answer.body.info).toContain('npm run openapi');
        } finally {
            config.OPENAPI.FILE = fileWas;
        }
    });

    it('production with protected and no API key check: the token and the permission are enough', async () => {
        config.SERVER.IS_DEBUGGING = false;
        config.OPENAPI.PRODUCTION = 'protected';
        const keyWas = config.SERVER.VALIDATE_API_KEY;
        config.SERVER.VALIDATE_API_KEY = false;
        try {
            expect((await api().get('/openapi.json').set('authorization', `Bearer ${tokens.admin}`)).status).toBe(200);
        } finally {
            config.SERVER.VALIDATE_API_KEY = keyWas;
        }
    });
    //*************************************** */
    //   The generated files of the repository
    //*************************************** */
    describe('the generated files', () => {
        let files: Record<string, string>;
        let document: any;

        beforeAll(async () => {
            files = Object.fromEntries((await contractFiles(ROOT, 'contract')).map(file => [file.file, file.content]));
            document = JSON.parse(files['openapi.json']);
        });

        it('are the ones the code makes today (run npm run contract when this fails)', () => {
            expect(Object.keys(files).sort()).toEqual(['Tenshi.postman_collection.json', 'Tenshi.postman_environment.json', 'client/tenshi-client.ts', 'openapi.json']);
            for (const [file, content] of Object.entries(files)) {
                expect([file, fs.readFileSync(path.join(ROOT, file), 'utf8')]).toEqual([file, content]);
            }
        });

        it('the document is OpenAPI 3.1 and every operation has an id of its own, a tag and a 200', async () => {
            const result = await new Validator().validate(document);
            expect(result.errors ?? null).toBeNull();
            expect(result.valid).toBe(true);
            const ids: string[] = [];
            for (const [route, operations] of Object.entries<any>(document.paths)) {
                for (const [method, operation] of Object.entries<any>(operations)) {
                    ids.push(operation.operationId);
                    expect([method, route, operation.tags?.length, Boolean(operation.responses['200'])]).toEqual([method, route, 1, true]);
                }
            }
            expect(new Set(ids).size).toBe(ids.length);
        });

        it('the Postman collection has a request for every operation, and every request lands on an operation', () => {
            const collection = JSON.parse(files['Tenshi.postman_collection.json']);
            const requests: Array<{ key: string; scenario: boolean }> = [];
            const walk = (items: any[], scenario: boolean) => items.forEach(item => item.item
                ? walk(item.item, scenario || item.name === 'Scenarios')
                : requests.push({
                    scenario,
                    key: `${item.request.method} ${'/' + item.request.url.path.map((part: string) => (part.startsWith('{{') ? '{x}' : part)).join('/')}`,
                }));
            walk(collection.item, false);

            const documented = operationsOf(document);
            const generated = requests.filter(request => !request.scenario).map(request => request.key).sort();
            expect(generated).toEqual(documented);
            // The scenarios are requests of the API too
            for (const request of requests.filter(item => item.scenario)) {
                expect([request.key, documented.includes(request.key)]).toEqual([request.key, true]);
            }
            expect(requests.some(request => request.scenario)).toBe(true);
            // Only {{variables}}: no token, key or real address
            const text = files['Tenshi.postman_collection.json'] + files['Tenshi.postman_environment.json'];
            expect(text).not.toMatch(/eyJ[\w-]{10,}\.[\w-]{10,}\.|dev-only|@(gmail|hotmail|outlook|yahoo)\./i);
            const environment = JSON.parse(files['Tenshi.postman_environment.json']);
            expect(environment.values.find((value: any) => value.key === 'secret_api_key')).toMatchObject({ value: '', type: 'secret' });
        });

        it('keeps the scenarios: the scripts that save the token and the folder that runs 10 times at once', () => {
            const collection = JSON.parse(files['Tenshi.postman_collection.json']);
            const all: any[] = [];
            const walk = (items: any[]) => items.forEach(item => (item.item ? walk(item.item) : all.push(item)));
            walk(collection.item);
            const login = all.find(item => item.request.method === 'POST' && item.request.url.raw === '{{host}}/auth/login');
            expect(login.event[0].script.exec.join('\n')).toContain('auth_jwt');
            const paid = all.find(item => item.name === 'Pay with the same Idempotency-Key');
            expect(paid.event[0].script.exec.join('\n')).toContain('the same Idempotency-Key always answers the same payment');
            expect(all.find(item => item.name === 'Refund with the same Idempotency-Key (admin)')).toBeDefined();
        });

        it('the TypeScript client compiles with the options of the project', () => {
            const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
            const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT).options;
            const program = ts.createProgram([path.join(ROOT, 'client', 'tenshi-client.ts')], { ...options, noEmit: true });
            expect(ts.getPreEmitDiagnostics(program).filter(item => item.category === ts.DiagnosticCategory.Error)
                .map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))).toEqual([]);
            expect(files['client/tenshi-client.ts']).toContain('getUdcGetAll(');
        });
    });
});

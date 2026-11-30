import { Request, Response, Router } from 'express';
import GenericRoutes from '@TenshiJS/generics/Route/GenericRoutes';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import { assertNotProbing, isProbing, noProbe, ProbeBlockedError, ProbeField, probeRoute, ProbeStop, stopProbe } from '@TenshiJS/openapi/RouteProbe';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { callProvider } from '@TenshiJS/payments/PaymentHttp';
import { fetchJson } from '@TenshiJS/oauth/OAuthHttp';
import { AIHttpClient } from '@TenshiJS/ai/http/AIHttpClient';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { noteRoute, noteRouter, permissionOfHandlers, PERMISSION_TAG, RouteRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { requirePermission } from '@TenshiJS/middlewares/RequirePermission';
import { sendWebhook } from '@TenshiJS/webhooks/WebhookSender';

/*
    The probe of the OpenAPI generator (tenshi/openapi/RouteProbe.ts) and the registry of routes: a
    route is run with a made-up request until RequestHandlerBuilder.build() stops it with what the
    route declared.
*/

describe('RouteProbe', () => {
    it('is off outside a probe: build() returns the handler and nothing stops', () => {
        expect(isProbing()).toBe(false);
        const built = new RequestHandlerBuilder({} as Response, {} as Request).setMethod('x').isValidateRole('ORDER').build();
        expect(built.getModule()).toBe('ORDER');
        // stopProbe does nothing outside a probe
        expect(() => stopProbe(built)).not.toThrow();
    });

    it('stops a route at build() and returns what it declared (module, permission, required fields)', async () => {
        const outcome = await probeRoute(async (req: any, res: any) => {
            expect(isProbing()).toBe(true);
            new RequestHandlerBuilder(res, req)
                .setMethod('createOrder')
                .isValidateRole('ORDER')
                .requirePermission('order.create')
                .setRequiredFiles([req.body.title, req.body.price])
                .requireCredits(3)
                .transactional()
                .build();
            throw new Error('nothing after build() may run');
        }, { method: 'post', path: '/orders' });

        expect(outcome.handler).not.toBeNull();
        expect(outcome.handler!.getModule()).toBe('ORDER');
        expect(outcome.handler!.getRequiredPermission()).toBe('order.create');
        expect(outcome.handler!.getRequiredCredits()).toBe(3);
        const required = outcome.handler!.getRequiredFieldsList() as unknown[];
        expect(required.every(item => item instanceof ProbeField)).toBe(true);
        expect(required.map(item => (item as ProbeField).field)).toEqual(['title', 'price']);
        expect(String(required[0])).toBe('title');
        expect([...outcome.bodyFields]).toEqual(['title', 'price']);
        expect(isProbing()).toBe(false);
    });

    it('works with a handler that is not async (the stop is thrown at once)', async () => {
        const outcome = await probeRoute(((req: any, res: any) => {
            new RequestHandlerBuilder(res, req).setMethod('list').build();
        }) as any, { method: 'get', path: '/orders' });
        expect(outcome.handler?.getMethod()).toBe('list');
    });

    it('answers the made-up request: query names are recorded, params are "1", the response chains', async () => {
        let seen: any = {};
        const outcome = await probeRoute(async (req: any, res: any) => {
            seen = {
                param: req.params.id, header: req.get('x'), header2: req.header('x'), ip: req.ip,
                then: req.body.then, symbol: (req.body as any)[Symbol.iterator], toJSON: req.body.toJSON,
                keys: Object.keys(req.body), has: 'a' in req.body, query: req.query.page, method: req.method, locals: res.locals,
                chained: res.status(200).json({ ok: true }) === res, sent: res.headersSent, thenable: res.then,
            };
            new RequestHandlerBuilder(res, req).setMethod('x').build();
        }, { method: 'get', path: '/x/:id' });
        expect(seen).toMatchObject({ param: '1', header: undefined, header2: undefined, ip: '127.0.0.1', then: undefined, symbol: undefined,
            toJSON: undefined, keys: [], has: false, query: undefined, method: 'GET', locals: {}, chained: true, sent: false, thenable: undefined });
        expect([...outcome.queryFields]).toEqual(['page']);
        // The recorder does not keep "then" or symbols
        expect([...outcome.bodyFields]).toEqual([]);
    });

    it('gives no handler when the route fails for another reason, or never builds one', async () => {
        const failing = await probeRoute(async () => { throw new Error('real work before build'); }, { method: 'get', path: '/a' });
        expect(failing.handler).toBeNull();
        const quiet = await probeRoute(async () => undefined, { method: 'get', path: '/a' });
        expect(quiet.handler).toBeNull();
    });

    it('never runs a handler marked with noProbe()', async () => {
        const work = jest.fn();
        const outcome = await probeRoute(noProbe(work as any), { method: 'get', path: '/a' });
        expect(work).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ handler: null, request: null });
        expect(outcome.bodyFields.size + outcome.queryFields.size).toBe(0);
    });

    it('gives up on a handler that never answers', async () => {
        const started = Date.now();
        const outcome = await probeRoute((() => new Promise(() => undefined)) as any, { method: 'get', path: '/slow' });
        expect(outcome.handler).toBeNull();
        expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    });

    it('while a route is probed, the doors to the transactions, the providers and the email are closed (also for work that goes on after the probe gave up)', async () => {
        const sent = jest.fn();
        const ai: any = Object.create(AIHttpClient.prototype);
        const doors: Array<() => Promise<unknown> | void> = [
            () => assertNotProbing('Something'),
            () => withTransaction(async () => sent('transaction')),
            () => callProvider('http://127.0.0.1:1/x', { method: 'GET', timeoutMs: 100, provider: 'fake' }, sent as any),
            () => fetchJson('http://127.0.0.1:1/x', { method: 'GET' }, 100, sent as any),
            () => ai.attemptJson('GET', '/x', undefined, {}),
            () => ai.attemptStream('/x', {}, {}, () => undefined),
            // The delivery of a webhook: the door to the network of the webhooks
            () => sendWebhook({ url: 'http://127.0.0.1:1/x', body: '{}', headers: {}, timeoutMs: 100, maxResponseBytes: 10 }),
            () => EmailService.getInstance().sendEmail({ to: 'a@example.com', subject: 's', text: 't' } as any),
        ];
        const errors: string[] = [];
        await probeRoute((async () => {
            for (const door of doors) {
                try { await door(); } catch (error: any) { errors.push(error instanceof ProbeBlockedError ? error.name : String(error)); }
            }
        }) as any, { method: 'get', path: '/x' });
        expect(errors).toEqual(doors.map(() => 'ProbeBlockedError'));
        expect(sent).not.toHaveBeenCalled();
        // Outside a probe nothing is blocked
        expect(() => assertNotProbing('Something')).not.toThrow();
    });

    it('ProbeStop keeps the handler and ProbeField tells its field', () => {
        const stop = new ProbeStop({} as any);
        expect(stop.name).toBe('ProbeStop');
        expect(new ProbeField('code').field).toBe('code');
    });
});

describe('RouteRegistry', () => {
    class OrderRoutes extends GenericRoutes {
        constructor() {
            // The router never reads its controller here (no database in a unit test)
            super({} as unknown as GenericController, '/orders');
        }

        protected initializeRoutes() {
            this.router.get('/orders', (_req: Request, _res: Response) => undefined);
            this.router.post('/orders', this.requirePermission('order.create'), (_req: Request, _res: Response) => undefined);
            this.describe('get', '/orders', { summary: 'List orders' });
        }
    }

    it('lists the routes of the routers a module claimed, with their handlers, router name and description', () => {
        const registry = new RouteRegistry();
        const before = registry.version;
        registry.claim('orders', [new OrderRoutes()]);
        expect(registry.version).toBe(before + 1);
        expect(registry.claimedModules()).toEqual(['orders']);

        const routes = registry.routes();
        expect(routes.map(route => `${route.method} ${route.path}`)).toEqual(['get /orders', 'post /orders']);
        expect(routes[0]).toMatchObject({ module: 'orders', routerName: '/orders', description: { summary: 'List orders' } });
        expect(routes[1].description).toBeNull();
        expect(routes[1].handlers).toHaveLength(2);
        expect(permissionOfHandlers(routes[1].handlers)).toBe('order.create');
        expect(permissionOfHandlers(routes[0].handlers)).toBeNull();
        expect(registry.routes(['nobody'])).toEqual([]);

        registry.clear();
        expect(registry.claimedModules()).toEqual([]);
        expect(registry.version).toBe(before + 2);
    });

    it('accepts a plain Express router (no GenericRoutes), skips what is not a route, and a router without a note', () => {
        const router = Router();
        router.use((_req, _res, next) => next());
        router.put('/plain', (_req, res) => res.end());
        const registry = new RouteRegistry();
        registry.claim('plain', [router]);
        const [route] = registry.routes();
        expect(route).toMatchObject({ module: 'plain', method: 'put', path: '/plain', routerName: '', description: null });
    });

    it('notes a router that was described before it was named, and renames a known one', () => {
        const router = Router();
        noteRoute(router, 'GET', '/a', { summary: 'A' });
        router.get('/a', () => undefined);
        const registry = new RouteRegistry();
        registry.claim('m', [router]);
        expect(registry.routes()[0]).toMatchObject({ routerName: '', description: { summary: 'A' } });
        noteRouter(router, '/renamed');
        expect(registry.routes()[0].routerName).toBe('/renamed');
    });

    it('requirePermission tags the middleware with its permission', () => {
        const middleware = requirePermission('report.read');
        expect((middleware as any)[PERMISSION_TAG]).toBe('report.read');
    });
});

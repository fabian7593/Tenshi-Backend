import GenericController from '@TenshiJS/generics/Controller/GenericController';
import GenericService, { ClientVisibleError } from '@TenshiJS/generics/Services/GenericService';
import ActionController from '@TenshiJS/generics/Controller/ActionController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { QuotaService, setQuotaServiceForTests } from '@TenshiJS/billing/QuotaService';
import { periodKey } from '@TenshiJS/billing/Periods';
import { buildSnapshot, setPlanCatalogForTests } from '@TenshiJS/billing/PlanCatalog';
import { FakeRepository, PlainAdapter } from '../support/FakeRepository';
import { MemoryCounters } from '../support/MemoryCounters';
import { fakeRequest, fakeResponse, withLocals, FakeResponse } from '../support/http';
import { restoreRoles, useRoles } from '../support/fakeRoles';

/*
    spendQuota and returnQuota of RequestHandlerBuilder (tenshi/billing/RouteQuota.ts), without a database: the counter has exactly the
    rows that were saved, whatever way the request ends.
*/

class Order {}

const config = ConfigManager.getInstance().getConfig();
const SELLER = 'SELLER';
const READER = 'READER';
const ana = { id: 'ana', email: 'ana@example.com', role: SELLER };
const MONTH = 'orders_per_month';
const STOCK = 'brands';

let counters: MemoryCounters;
let billingOn: boolean;
let active: jest.SpyInstance;
const used = (metric = MONTH, who = 'ana') => counters.counts.get(`${who}|${metric}|${metric === MONTH ? periodKey('month') : 'all'}`) ?? 0;
const setUsed = (count: number, metric = MONTH, who = 'ana') => counters.counts.set(`${who}|${metric}|${metric === MONTH ? periodKey('month') : 'all'}`, count);

beforeAll(() => useRoles([
    { code: config.SERVER.SUPER_ADMIN_ROLE, is_public: false, modules: [], screens: [] },
    { code: SELLER, is_public: true, modules: [{ name: 'ORDER', function_list: ['CREATE', 'UPDATE', 'DELETE', 'GET_BY_ID', 'GET_ALL'] }], screens: [] },
    { code: READER, is_public: true, modules: [{ name: 'ORDER', function_list: ['GET_BY_ID', 'GET_ALL'] }], screens: [] },
]));
afterAll(() => restoreRoles());

beforeEach(() => {
    billingOn = true;
    counters = new MemoryCounters();
    // The plan of Ana: 3 orders a month and 2 brands; the plan "pro" allows more orders, and no plan allows more brands
    const plan = (id: number, code: string) => ({ id, code, name: code, is_default: id === 1, is_active: true, is_public: true, sort_order: id, status: 'active' });
    const snapshot = buildSnapshot([plan(1, 'free'), plan(2, 'pro')], [{ id: 1, plan_id: 2, type: 'recurring', currency: 'USD', amount: 700, interval: 'month', status: 'active' }], [
        { plan_id: 1, metric: MONTH, limit_value: 3 }, { plan_id: 1, metric: STOCK, limit_value: 2 },
        { plan_id: 2, metric: MONTH, limit_value: 50 }, { plan_id: 2, metric: STOCK, limit_value: 2 },
    ], [], []);
    setPlanCatalogForTests({ snapshot: async () => snapshot } as any);
    setQuotaServiceForTests(new QuotaService(counters as any, async () => 'free'));
    const isActive = moduleRegistry.isActive.bind(moduleRegistry);
    active = jest.spyOn(moduleRegistry, 'isActive').mockImplementation(name => name === 'billing' ? billingOn : isActive(name));
});

afterEach(() => {
    active.mockRestore();
    setQuotaServiceForTests(null);
    setPlanCatalogForTests(null);
});

/** A repository that refuses the rows named "repeated", as a unique index does. */
class Orders extends FakeRepository {
    async add(entity: any) {
        if (entity.name === 'repeated') throw new ClientVisibleError('DATA_BASE_ERROR');
        return super.add(entity);
    }
}

function route(parts: { body?: any; query?: any; jwt?: any; spend?: string; give?: string; required?: boolean }, build: (builder: any) => any = builder => builder) {
    const req = fakeRequest({ body: parts.body ?? {}, query: parts.query ?? {} });
    const res: FakeResponse = fakeResponse();
    withLocals(req, res, parts.jwt ?? ana);
    let builder: any = new RequestHandlerBuilder(res, req).setAdapter(new PlainAdapter(req)).setMethod('test').isValidateRole('ORDER').isLogicalDelete();
    if (parts.required) builder = builder.setRequiredFiles([(req.body as any).name], ['name']);
    if (parts.spend) builder = builder.spendQuota(parts.spend);
    if (parts.give) builder = builder.returnQuota(parts.give);
    return { handler: build(builder).build(), res };
}

const setup = (rows: any[] = []) => {
    const repository = new Orders(rows);
    return { repository, controller: new GenericController(Order, repository) };
};
const order = (name: string) => ({ code: name, name });

describe('spendQuota: one row', () => {
    it('counts the row it saves, and the headers say what is left', async () => {
        const { controller, repository } = setup();
        const { handler, res } = route({ body: order('a'), spend: MONTH });
        await controller.insert(handler);
        expect(res.statusCode).toBe(200);
        expect(repository.rows).toHaveLength(1);
        expect(used()).toBe(1);
        expect((res as any).headers).toEqual(expect.objectContaining({ 'x-quota-limit': '3', 'x-quota-remaining': '2' }));
    });

    it('at the limit it saves nothing and answers 402 with what was asked and what is left', async () => {
        setUsed(3);
        const { controller, repository } = setup();
        const { handler, res } = route({ body: order('a'), spend: MONTH });
        await controller.insert(handler);
        expect(res.statusCode).toBe(402);
        expect(res.body.data).toEqual({ reason: 'quota_exceeded', metric: MONTH, limit: 3, resets_at: expect.any(String), requested: 1, remaining: 0 });
        expect(repository.rows).toHaveLength(0);
        expect(used()).toBe(3);
    });

    it('429 when no plan allows more', async () => {
        setUsed(2, STOCK);
        const { controller } = setup();
        const { handler, res } = route({ body: order('a'), spend: STOCK });
        await controller.insert(handler);
        expect(res.statusCode).toBe(429);
        expect(res.body.data).toEqual(expect.objectContaining({ reason: 'quota_exceeded', resets_at: null }));
    });

    it.each([
        ['a missing field', { body: {}, required: true }, 400],
        ['a value the database refuses', { body: order('repeated') }, 500],
        ['a role that cannot create', { body: order('a'), jwt: { ...ana, role: READER } }, 403],
    ])('%s spends nothing', async (_name, parts, status) => {
        setUsed(1);
        const { controller, repository } = setup();
        const { handler, res } = route({ ...parts, spend: MONTH });
        await controller.insert(handler);
        expect(res.statusCode).toBe(status);
        expect(repository.rows).toHaveLength(0);
        expect(used()).toBe(1);
    });

    it('a role that cannot create gets its 403 also at the limit: the limit is not looked at', async () => {
        setUsed(3);
        const { handler, res } = route({ body: order('a'), spend: MONTH, jwt: { ...ana, role: READER } });
        await setup().controller.insert(handler);
        expect(res.statusCode).toBe(403);
    });

    it('a list sent to the route of one row counts the one row it saves', async () => {
        const { handler, res } = route({ body: [order('a'), order('b')], spend: MONTH });
        await setup().controller.insert(handler);
        expect(res.statusCode).toBe(200);
        expect(used()).toBe(1);
        const empty = route({ body: [], spend: MONTH });
        await setup().controller.insert(empty.handler);
        expect(used()).toBe(2);
    });

    it('without a limit in the plan, or with the module billing off, nothing is counted', async () => {
        const other = route({ body: order('a'), spend: 'exports_per_month' });
        await setup().controller.insert(other.handler);
        expect(other.res.statusCode).toBe(200);
        setUsed(3);
        billingOn = false;
        const off = route({ body: order('a'), spend: MONTH });
        await setup().controller.insert(off.handler);
        expect(off.res.statusCode).toBe(200);
        expect([...counters.counts.values()]).toEqual([3]);
    });

    it('a request without a user is refused', async () => {
        const { handler, res } = route({ body: order('a'), spend: MONTH, jwt: { role: SELLER } });
        await setup().controller.insert(handler);
        expect(res.statusCode).toBe(401);
    });

    it('when the counter cannot be read nothing is saved', async () => {
        jest.spyOn(counters, 'consume').mockRejectedValue(new Error('db down'));
        const { controller, repository } = setup();
        const { handler, res } = route({ body: order('a'), spend: MONTH });
        await controller.insert(handler);
        expect(res.statusCode).toBe(500);
        expect(repository.rows).toHaveLength(0);
    });
});

describe('spendQuota: a list', () => {
    it('a list that does not fit saves nothing, and says how many are left', async () => {
        setUsed(1);
        const { controller, repository } = setup();
        const { handler, res } = route({ body: [order('a'), order('b'), order('c')], spend: MONTH });
        await controller.insertMultiple(handler);
        expect(res.statusCode).toBe(402);
        expect(res.body.data).toEqual(expect.objectContaining({ requested: 3, remaining: 2, limit: 3 }));
        expect(repository.rows).toHaveLength(0);
        expect(used()).toBe(1);
    });

    it('only the rows that are saved count', async () => {
        const { controller, repository } = setup();
        const { handler, res } = route({ body: [order('a'), order('repeated'), 'not a row'], spend: MONTH });
        await controller.insertMultiple(handler);
        expect(res.statusCode).toBe(200);
        expect(res.body.data.success).toHaveLength(1);
        expect(res.body.data.errors).toHaveLength(2);
        expect(repository.rows).toHaveLength(1);
        expect(used()).toBe(1);
        expect((res as any).headers['x-quota-remaining']).toBe('2');
    });

    it.each([['something that is not a list', { name: 'a' }, 400], ['an empty list', [], 200]])('%s spends nothing', async (_name, body, status) => {
        const { handler, res } = route({ body, spend: MONTH });
        await setup().controller.insertMultiple(handler);
        expect(res.statusCode).toBe(status);
        expect(used()).toBe(0);
    });

    it('two lists at the same time never go over the limit', async () => {
        const { controller, repository } = setup();
        const both = [1, 2].map(n => route({ body: [order(`${n}a`), order(`${n}b`)], spend: MONTH }));
        await Promise.all(both.map(({ handler }) => controller.insertMultiple(handler)));
        expect(both.map(({ res }) => res.statusCode).sort()).toEqual([200, 402]);
        expect(repository.rows).toHaveLength(2);
        expect(used()).toBe(2);
    });
});

describe('returnQuota: the limits of what exists', () => {
    it('a deleted row gives its place back to the person it belongs to, once', async () => {
        setUsed(2, STOCK);
        setUsed(1, STOCK, 'admin');
        const { controller } = setup([{ id: 1, name: 'x', user_id: 'ana' }]);
        const remove = async () => {
            const { handler, res } = route({ query: { id: '1' }, give: STOCK, jwt: { ...ana, id: 'admin' } });
            await controller.delete(handler);
            return res.statusCode;
        };
        expect(await remove()).toBe(200);
        expect(await remove()).toBe(404);
        expect([used(STOCK), used(STOCK, 'admin')]).toEqual([1, 1]);
    });

    it('a list gives back one place per row that was deleted', async () => {
        setUsed(2, STOCK);
        const { controller } = setup([{ id: 1, name: 'x' }, { id: 2, name: 'y' }]);
        const { handler, res } = route({ body: { ids: [1, 2, 99] }, give: STOCK });
        await controller.deleteMultiple(handler);
        expect(res.body.data.success).toHaveLength(2);
        expect(used(STOCK)).toBe(0);
    });

    it('when the counter fails the row is deleted all the same, and the client gets its answer', async () => {
        jest.spyOn(counters, 'release').mockRejectedValue(new Error('db down'));
        const { controller, repository } = setup([{ id: 1, name: 'x' }]);
        const { handler, res } = route({ query: { id: '1' }, give: STOCK });
        await controller.delete(handler);
        expect(res.statusCode).toBe(200);
        expect(repository.rows[0].is_deleted).toBe(true);
    });
});

describe('spendQuota in the actions of your own controllers', () => {
    class Actions extends ActionController {
        constructor() { super(Order, new FakeRepository()); }
        make(handler: any, status: number, body: unknown = {}) {
            return this.run(handler, 'CREATE', async ({ httpExec }: any) => status === 200 ? httpExec.successAction(body, 'SUCCESS') : httpExec.dynamicError('NOT_FOUND', 'DONT_EXISTS'));
        }
        protected answerError(handler: any, error: unknown) { return this.answerRules(handler, error, []); }
    }

    it('an action spends one when it goes well and nothing when it fails', async () => {
        const actions = new Actions();
        const good = route({ spend: MONTH });
        await actions.make(good.handler, 200);
        expect([good.res.statusCode, used()]).toEqual([200, 1]);
        const bad = route({ spend: MONTH });
        await actions.make(bad.handler, 404);
        expect([bad.res.statusCode, used()]).toEqual([404, 1]);
        setUsed(3);
        const full = route({ spend: MONTH });
        await actions.make(full.handler, 200);
        expect(full.res.statusCode).toBe(402);
    });

    it('a controller that calls the service directly is settled when the route answers', async () => {
        const service = new GenericService();
        const { handler, res } = route({ body: order('a'), spend: MONTH });
        (res as any).end = () => res;
        await service.insertService(handler, async (_jwt, httpExec) => { httpExec.dynamicError('NOT_FOUND', 'DONT_EXISTS'); (res as any).end(); });
        await new Promise(resolve => setImmediate(resolve));
        expect(used()).toBe(0);
    });

    it('a route that never answered gives everything back', async () => {
        const { runRequestTransaction } = require('@TenshiJS/generics/RequestHandler/RequestTransaction');
        const { startQuotaSpend } = require('@TenshiJS/billing/RouteQuota');
        const { handler, res } = route({ spend: MONTH });
        await expect(runRequestTransaction(handler, async () => { await startQuotaSpend(handler, res.locals.httpExec); throw new Error('stopped'); })).rejects.toThrow('stopped');
        expect(used()).toBe(0);
    });
});

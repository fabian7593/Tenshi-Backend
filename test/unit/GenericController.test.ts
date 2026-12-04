import GenericController from '@TenshiJS/generics/Controller/GenericController';
import GenericService, { ClientVisibleError } from '@TenshiJS/generics/Services/GenericService';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { ConstRegex } from '@TenshiJS/consts/Const';
import { FakeRepository, PlainAdapter } from '../support/FakeRepository';
import { fakeRequest, fakeResponse, withLocals, FakeResponse } from '../support/http';
import { restoreRoles, useRoles } from '../support/fakeRoles';

/** A class standing for an entity (only its name is used by the controller). */
class SampleItem {}

const config = ConfigManager.getInstance().getConfig();
const ADMIN = config.SERVER.SUPER_ADMIN_ROLE;
const MODULE = 'SAMPLE_ITEM';

// Roles of these tests: a public CUSTOMER that only touches its own rows (dynamic validation)
beforeAll(() => {
    useRoles([
        { code: ADMIN, is_public: false, modules: [{ name: MODULE, function_list: ['CREATE', 'UPDATE', 'DELETE', 'GET_BY_ID', 'GET_ALL'] }], screens: [] },
        { code: 'CUSTOMER', is_public: true, modules: [{ name: MODULE, function_list: ['CREATE', 'UPDATE', 'DELETE', 'GET_BY_ID', 'GET_ALL'] }], screens: [] },
    ]);
});

afterAll(() => restoreRoles());

function setup(rows: any[] = []) {
    const repository = new FakeRepository(rows);
    const controller = new GenericController(SampleItem, repository);
    return { repository, controller };
}

function handler(parts: { body?: any; query?: any; jwt?: any; role?: boolean; dynamic?: boolean; logical?: boolean; filters?: any; regex?: [string, string][] }) {
    const req = fakeRequest({ body: parts.body ?? {}, query: parts.query ?? {} });
    const res: FakeResponse = fakeResponse();
    withLocals(req, res, parts.jwt ?? null);
    let builder = new RequestHandlerBuilder(res, req).setAdapter(new PlainAdapter(req)).setMethod('test');
    if (parts.role !== false) builder = builder.isValidateRole(MODULE);
    if (parts.dynamic) builder = builder.setDynamicRoleValidationByEntityField([['CUSTOMER', 'user_id']]);
    if (parts.logical) builder = builder.isLogicalDelete();
    if (parts.filters) builder = builder.setFilters(parts.filters);
    if (parts.regex) builder = builder.setRegexValidation(parts.regex);
    return { reqHandler: builder.build(), res };
}

const admin = { id: 'admin-1', email: 'admin@example.com', role: ADMIN };
const alice = { id: 'alice', email: 'alice@example.com', role: 'CUSTOMER' };
const bob = { id: 'bob', email: 'bob@example.com', role: 'CUSTOMER' };

describe('GenericController + GenericService', () => {
    it('refuses a role-validated route without JWT (before, the role check was skipped)', async () => {
        const { controller, repository } = setup();
        const { reqHandler, res } = handler({ body: { code: 'A', name: 'a' } });
        await controller.insert(reqHandler);
        expect(res.statusCode).toBe(401);
        expect(repository.calls.find(c => c.method === 'add')).toBeUndefined();
    });

    it('A2: inserts on a route without JWT and without role validation (no TypeError, no user_id)', async () => {
        const { controller, repository } = setup();
        const { reqHandler, res } = handler({ body: { code: 'A', name: 'a' }, role: false });
        await controller.insert(reqHandler);
        expect(res.statusCode).toBe(200);
        expect(repository.rows[0].user_id).toBeUndefined();
    });

    it('sets the owner from the JWT when inserting', async () => {
        const { controller, repository } = setup();
        const { reqHandler, res } = handler({ body: { code: 'A', name: 'a' }, jwt: alice, dynamic: true });
        await controller.insert(reqHandler);
        expect(res.statusCode).toBe(200);
        expect(repository.rows[0].user_id).toBe('alice');
    });

    it('validates the regex before inserting', async () => {
        const { controller, repository } = setup();
        const { reqHandler, res } = handler({ body: { code: 'A', email: 'bad' }, jwt: admin, regex: [[ConstRegex.EMAIL_REGEX, 'bad']] });
        await controller.insert(reqHandler);
        expect(res.statusCode).toBe(400);
        expect(repository.rows).toHaveLength(0);
    });

    it('Update only reaches rows inside the scope of the route filters (404 otherwise)', async () => {
        const { controller } = setup([{ id: 1, code: 'A', name: 'a', user_id: 'alice', tenant: 't1' }]);

        const outside = handler({ body: { name: 'changed' }, query: { id: '1' }, jwt: admin, filters: { where: { tenant: 't2' } } });
        await controller.update(outside.reqHandler);
        expect(outside.res.statusCode).toBe(404);

        const inside = handler({ body: { name: 'changed' }, query: { id: '1' }, jwt: admin, filters: { where: { tenant: 't1' } } });
        await controller.update(inside.reqHandler);
        expect(inside.res.statusCode).toBe(200);
        expect(inside.res.body.data.name).toBe('changed');
    });

    it('A user of a dynamic role cannot update or delete rows of another user', async () => {
        const { controller, repository } = setup([{ id: 1, code: 'A', name: 'a', user_id: 'alice' }]);

        const update = handler({ body: { name: 'by bob' }, query: { id: '1' }, jwt: bob, dynamic: true });
        await controller.update(update.reqHandler);
        // 403 since 2.0: the user is known, the row is not theirs
        expect(update.res.statusCode).toBe(403);

        const remove = handler({ query: { id: '1' }, jwt: bob, dynamic: true });
        await controller.delete(remove.reqHandler);
        expect(remove.res.statusCode).toBe(403);
        expect(repository.rows[0].name).toBe('a');

        const own = handler({ body: { name: 'by alice' }, query: { id: '1' }, jwt: alice, dynamic: true });
        await controller.update(own.reqHandler);
        expect(own.res.statusCode).toBe(200);
        // The owner condition is also passed to the repository as the scope
        const updateCall = repository.calls.filter(c => c.method === 'update').pop()!;
        expect(updateCall.args[3].where).toEqual({ user_id: 'alice' });
    });

    it('delete answers 404 when nothing was deleted (before: 500 with a TypeError)', async () => {
        const { controller } = setup([{ id: 1, code: 'A', name: 'a' }]);
        const missing = handler({ query: { id: '99' }, jwt: admin });
        await controller.delete(missing.reqHandler);
        expect(missing.res.statusCode).toBe(404);

        const logical = handler({ query: { id: '1' }, jwt: admin, logical: true });
        await controller.delete(logical.reqHandler);
        expect(logical.res.statusCode).toBe(200);

        const again = handler({ query: { id: '1' }, jwt: admin, logical: true });
        await controller.delete(again.reqHandler);
        expect(again.res.statusCode).toBe(404);
    });

    it('getAll adds the owner scope and parses page and size safely', async () => {
        const { controller, repository } = setup([
            { code: 'A', name: 'a', user_id: 'alice' }, { code: 'B', name: 'b', user_id: 'bob' }, { code: 'C', name: 'c', user_id: 'alice' }
        ]);
        const own = handler({ query: { page: 'x', size: '-5' }, jwt: alice, dynamic: true });
        await controller.getAll(own.reqHandler);
        expect(own.res.statusCode).toBe(200);
        expect(own.res.body.data.map((r: any) => r.code)).toEqual(['A', 'C']);
        const call = repository.calls.find(c => c.method === 'findAll')!;
        expect(call.args[2]).toBe(config.HTTP_REQUEST.PAGE_OFFSET);
        expect(call.args[3]).toBe(config.HTTP_REQUEST.PAGE_SIZE);
        expect(own.res.body.pagination.total).toBe(2);
    });

    it('getById and getByCode check the owner (ids may be UUID strings)', async () => {
        const { controller } = setup([{ id: 'u-1', code: 'CODE1', name: 'a', user_id: 'alice' }]);
        const byBob = handler({ query: { id: 'u-1' }, jwt: bob, dynamic: true });
        await controller.getById(byBob.reqHandler);
        expect(byBob.res.statusCode).toBe(403);

        const byAlice = handler({ query: { id: 'u-1' }, jwt: alice, dynamic: true });
        await controller.getById(byAlice.reqHandler);
        expect(byAlice.res.statusCode).toBe(200);

        const code = handler({ query: { code: 'CODE1' }, jwt: alice, dynamic: true });
        await controller.getByCode(code.reqHandler);
        expect(code.res.statusCode).toBe(200);

        const missingParam = handler({ query: {}, jwt: alice });
        await controller.getById(missingParam.reqHandler);
        expect(missingParam.res.statusCode).toBe(400);
    });

    it('bulk delete awaits the owner check for every id (before, it never refused anything)', async () => {
        const { controller, repository } = setup([{ id: 1, code: 'A', user_id: 'alice' }, { id: 2, code: 'B', user_id: 'bob' }]);
        const { reqHandler, res } = handler({ body: { ids: [1, 2, null, 99] }, jwt: bob, dynamic: true });
        await controller.deleteMultiple(reqHandler);
        expect(res.statusCode).toBe(200);
        expect(res.body.data.success.map((s: any) => s.id)).toEqual([2]);
        expect(res.body.data.errors.map((e: any) => e.index)).toEqual([0, 2, 3]);
        expect(repository.rows.map(r => r.id)).toEqual([1]);
    });

    it('bulk update reports generic per-item errors (no database text to the client)', async () => {
        const { controller, repository } = setup([{ id: 1, code: 'A', name: 'a' }]);
        repository.update = jest.fn(async () => { throw new Error("ER_DATA_TOO_LONG: Data too long for column 'name' at row 1"); }) as any;
        const { reqHandler, res } = handler({ body: [{ id: 1, name: 'x' }, { name: 'no id' }], jwt: admin });
        await controller.updateMultiple(reqHandler);
        expect(res.statusCode).toBe(200);
        expect(res.body.data.errors).toEqual([
            { index: 0, error: 'The entry could not be processed' },
            { index: 1, error: 'Missing identifier (id)', field_errors: [{ field: 'id', code: 'required' }] },
        ]);
    });

    it('bulk insert and update by ids use the adapter and the scope', async () => {
        const { controller, repository } = setup([{ id: 1, code: 'A', name: 'a', tenant: 't1' }, { id: 2, code: 'B', name: 'b', tenant: 't2' }]);
        const insert = handler({ body: [{ code: 'N1', name: 'n1', is_deleted: true }, 'bad'], jwt: alice, dynamic: true });
        await controller.insertMultiple(insert.reqHandler);
        expect(insert.res.body.data.success).toHaveLength(1);
        expect(insert.res.body.data.errors).toHaveLength(1);
        const inserted = repository.rows.find(r => r.code === 'N1');
        expect(inserted.user_id).toBe('alice');
        expect(inserted.is_deleted).toBe(false); // not taken from the raw item

        const byIds = handler({ body: { ids: [1, 2], name: 'patched' }, jwt: admin, filters: { where: { tenant: 't1' } } });
        await controller.updateMultipleByIds(byIds.reqHandler);
        expect(byIds.res.body.data.success).toHaveLength(1);
        expect(byIds.res.body.data.errors).toEqual([{ index: 1, error: "Entry doesn't exists" }]);

        const notArray = handler({ body: { ids: 'x' }, jwt: admin });
        await controller.updateMultipleByIds(notArray.reqHandler);
        expect(notArray.res.statusCode).toBe(400);
    });

    it('a callback that throws ends in a generic 500, never in an unhandled rejection', async () => {
        const service = new GenericService();
        const { reqHandler, res } = handler({ body: {}, role: false });
        await service.insertService(reqHandler, async () => { throw new Error('secret detail'); });
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('secret detail');
    });

    it('ClientVisibleError messages reach the client', async () => {
        const service = new GenericService();
        const { reqHandler, res } = handler({ body: [{ a: 1 }], role: false });
        await service.insertMultipleService(reqHandler, async () => { throw new ClientVisibleError('DONT_EXISTS'); });
        expect(res.body.data.errors).toEqual([{ index: 0, error: "Entry doesn't exists" }]);
    });
});

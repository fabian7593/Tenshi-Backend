import request from 'supertest';
import { Express, Request, Response } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import ActionController from '@TenshiJS/generics/Controller/ActionController';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import GenericRoutes from '@TenshiJS/generics/Route/GenericRoutes';
import RequestHandler from '@TenshiJS/generics/RequestHandler/RequestHandler';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import IAdapterFromBody from '@TenshiJS/generics/Adapter/IAdapterFromBody';
import { ConstStatusJson } from '@TenshiJS/consts/Const';
import { eventBus } from '@TenshiJS/events/EventBus';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { User } from '@TenshiJS/entity/User';
import { createApp } from '@TenshiJS/app/App';
import { TestItem } from '../support/entities/TestItem';
import { waitOneSecond } from '../support/locks';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    Routes built with .transactional() (RequestHandlerBuilder): the whole route is one transaction.
    A route of actions (ActionController) and the generic insert of GenericController, with the
    test table tenshi_test_items:
      - a success commits everything, and the answer arrives after the commit;
      - an answer with an error (400, 500) or an exception rolls back every write of the route;
      - the events of the route (entity.created) are published only after the commit;
      - a real lock wait timeout runs the route again; the try that failed leaves nothing.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
let lockedAttempts = 0;
/** The other connection lets the row of the locked route go */
let letTheRowGo: () => Promise<void> = async () => undefined;

class ItemDTO implements IAdapterFromBody {
    constructor(private readonly req: Request) {}
    entityFromPostBody() { return Object.assign(new TestItem(), { code: this.req.body.code, name: this.req.body.name }); }
    entityFromPutBody() { return this.entityFromPostBody(); }
    entityToResponse(entity: TestItem) { return { id: entity.id, code: entity.code, name: entity.name }; }
    entitiesToResponse(entities: TestItem[] | null) { return (entities ?? []).map(entity => this.entityToResponse(entity)); }
}

/** Routes of actions that write two rows and then answer what the body asks. */
class TxController extends ActionController {
    constructor() { super(TestItem); }

    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const body = reqHandler.getRequest().body;
            const items = new GenericRepository(TestItem);
            await items.add({ code: `${body.code}-1`, name: 'one' });
            await items.add({ code: `${body.code}-2`, name: 'two' });
            if (body.fail === 'answer') return httpExec.dynamicError(ConstStatusJson.VALIDATIONS, 'INVALID_BODY_REQUEST');
            if (body.fail === 'throw') throw new Error('the business rule failed');
            return httpExec.successAction({ created: 2 }, 'INSERT_SUCCESS');
        });
    }

    async locked(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const body = reqHandler.getRequest().body;
            lockedAttempts++;
            // Only after the first try failed, whatever the speed of the machine
            if (lockedAttempts === 2) await letTheRowGo();
            const items = new GenericRepository(TestItem);
            await items.add({ code: `${body.code}-try${lockedAttempts}`, name: 'try' });
            // The row is held by another connection: the first try waits 1 s and fails
            await waitOneSecond(await items.getEntityManager(), 'SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [body.row_id]);
            return httpExec.successAction({ attempt: lockedAttempts }, 'INSERT_SUCCESS');
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), 'TxController');
    }
}

class TxRoutes extends GenericRoutes {
    constructor() { super(new TxController(), '/tx-test'); }

    protected initializeRoutes() {
        const controller = () => this.getController() as TxController;
        const handler = (req: Request, res: Response, transactional: boolean) => {
            const builder = new RequestHandlerBuilder(res, req).setMethod('txTest');
            if (transactional) builder.transactional();
            return builder.build();
        };
        this.router.post('/tx-test/create', (req: Request, res: Response) => controller().create(handler(req, res, true)));
        this.router.post('/tx-test/plain', (req: Request, res: Response) => controller().create(handler(req, res, false)));
        this.router.post('/tx-test/locked', (req: Request, res: Response) => controller().locked(handler(req, res, true)));
        this.router.post('/tx-test/item', (req: Request, res: Response) => new GenericController(TestItem).insert(
            new RequestHandlerBuilder(res, req).setMethod('txItem').setAdapter(new ItemDTO(req)).transactional().build()));
    }
}

describeWithDb('e2e: routes built with .transactional() are one database transaction', () => {
    let app: Express;
    let token = '';
    const api = () => request(app);
    const as = () => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const codes = async () => (await (await Database.getInstance()).getRepository(TestItem)
        .find({ where: { code: Like(`${run}-%`) } })).map(item => item.code).sort();

    beforeAll(async () => {
        app = await createApp({ entities: [TestItem], routes: [new TxRoutes()] });
        const login = await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        token = login.body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(TestItem).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
    });

    it('a success commits both rows, and the client gets the answer after the commit', async () => {
        const answer = await api().post('/tx-test/create').set(as()).send({ code: `${run}-ok` });
        expect(answer.status).toBe(200);
        expect(answer.body.data).toEqual({ created: 2 });
        // Read with another connection right after the answer: already saved
        expect(await codes()).toEqual([`${run}-ok-1`, `${run}-ok-2`]);
    });

    it('an answer with an error rolls back every write of the route (without .transactional() they stay)', async () => {
        const failed = await api().post('/tx-test/create').set(as()).send({ code: `${run}-bad`, fail: 'answer' });
        expect(failed.status).toBe(400);
        expect(failed.body.info).toBeDefined();
        expect((await codes()).filter(code => code.includes('-bad'))).toEqual([]);

        const plain = await api().post('/tx-test/plain').set(as()).send({ code: `${run}-plain`, fail: 'answer' });
        expect(plain.status).toBe(400);
        expect((await codes()).filter(code => code.includes('-plain'))).toEqual([`${run}-plain-1`, `${run}-plain-2`]);
    });

    it('an exception rolls back too and answers the general error', async () => {
        const failed = await api().post('/tx-test/create').set(as()).send({ code: `${run}-boom`, fail: 'throw' });
        expect(failed.status).toBe(500);
        expect(JSON.stringify(failed.body)).not.toContain('the business rule failed');
        expect((await codes()).filter(code => code.includes('-boom'))).toEqual([]);
    });

    it('the generic insert of GenericController joins it: entity.created is published after the commit, never for a rollback', async () => {
        const heard: string[] = [];
        const off = eventBus.on('entity.created', (event: any) => { if (event.entity === 'TestItem') heard.push(String(event.id)); }, { name: `test:${run}` });
        try {
            const created = await api().post('/tx-test/item').set(as()).send({ code: `${run}-item`, name: 'generic' });
            expect(created.status).toBe(200);
            expect(heard).toEqual([String(created.body.data.id)]);
            // The same code again: the database refuses it, nothing is published
            const duplicate = await api().post('/tx-test/item').set(as()).send({ code: `${run}-item`, name: 'again' });
            expect(duplicate.status).toBeGreaterThanOrEqual(400);
            expect(heard).toHaveLength(1);
        } finally {
            off();
        }
    });

    it('a real lock wait timeout runs the route again; the try that failed leaves nothing', async () => {
        const ds = await Database.getInstance();
        const row = await ds.getRepository(TestItem).save(Object.assign(new TestItem(), { code: `${run}-held`, name: 'held' }));
        const holder = ds.createQueryRunner();
        await holder.connect();
        await holder.startTransaction();
        await holder.query('SELECT id FROM tenshi_test_items WHERE id = ? FOR UPDATE', [row.id]);
        letTheRowGo = () => holder.rollbackTransaction();
        try {
            lockedAttempts = 0;
            const answer = await api().post('/tx-test/locked').set(as()).send({ code: `${run}-lock`, row_id: row.id });
            expect(answer.status).toBe(200);
            expect(answer.body.data.attempt).toBe(2);
            const tries = (await codes()).filter(code => code.includes('-lock-try'));
            expect(tries).toEqual([`${run}-lock-try${answer.body.data.attempt}`]);
        } finally {
            if (holder.isTransactionActive) await holder.rollbackTransaction();
            await holder.release();
        }
    });
});

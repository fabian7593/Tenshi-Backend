import express from 'express';
import request from 'supertest';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import ErrorHandlerMiddleware, { asyncWrapper } from '@TenshiJS/middlewares/ErrorHandlerMiddleware';
import { fitLogToColumns, debuggingMessage } from '@TenshiJS/utils/logsUtils';
import { Log } from '@TenshiJS/entity/Log';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { fakeResponse, signAccessToken } from '../support/http';

describe('HttpAction', () => {
    it('generalError never sends the technical text: a generic message and a reference', async () => {
        const res = fakeResponse();
        await new HttpAction(res).generalError(new Error("Table 'secret_table' doesn't exist at /srv/app/x.js"), 'm', 'C');
        expect(res.statusCode).toBe(500);
        expect(res.body.info).toBe('Internal Server Error');
        expect(res.body.data).toMatch(/^Error reference: [A-Z2-9]{8}$/);
        expect(JSON.stringify(res.body)).not.toContain('secret_table');
    });

    it('databaseError answers the curated message of a known SQL error, otherwise only a reference', async () => {
        const duplicate: any = new Error("Duplicate entry 'person@example.com' for key 'IDX_users_email'");
        duplicate.code = 'ER_DUP_ENTRY';
        duplicate.errno = 1062;
        // Our own stable code, never the engine's: a duplicate on a field the client sent
        const res: any = fakeResponse();
        res.req = { body: { email: 'person@example.com' } };
        await new HttpAction(res).databaseError(duplicate, null, 'm', 'C');
        expect(res.statusCode).toBe(409);
        expect(res.body.data).toEqual({ errors: [{ field: 'email', code: 'duplicate' }] });
        // When the field cannot be told: reason "conflict"
        const unknownField = fakeResponse();
        await new HttpAction(unknownField).databaseError(duplicate, null, 'm', 'C');
        expect(unknownField.body.data).toEqual({ reason: 'conflict' });
        for (const body of [res.body, unknownField.body]) {
            const text = JSON.stringify(body);
            for (const leak of ['person@example.com', '1062', 'ER_DUP_ENTRY', 'IDX_users_email', 'sqlstate']) expect(text).not.toContain(leak);
        }
        const tooLong: any = new Error("Data too long for column 'last_name' at row 1");
        tooLong.code = 'ER_DATA_TOO_LONG';
        const long: any = fakeResponse();
        long.req = { body: { last_name: 'x' } };
        await new HttpAction(long).databaseError(tooLong, null);
        expect([long.statusCode, long.body.data]).toEqual([400, { errors: [{ field: 'last_name', code: 'too_long' }] }]);

        const other = fakeResponse();
        await new HttpAction(other).databaseError(new Error('connect ECONNREFUSED 10.0.0.5:3306'), null);
        expect(other.body.data).toMatch(/^Error reference: /);
        expect(JSON.stringify(other.body)).not.toContain('10.0.0.5');
    });

    it('no answer ever carries a stack trace, SQL text or an ORM message (also in production mode)', async () => {
        const previous = process.env.NODE_ENV;
        const orm: any = new Error('QueryFailedError: select `u`.`password_hash` from `users` `u` where `u`.`id` = 5 /srv/app/dist/UserRepo.js:12:3');
        orm.stack = `QueryFailedError: ${orm.message}\n    at Object.<anonymous> (/srv/app/dist/UserRepo.js:12:3)`;
        orm.sqlMessage = "Unknown column 'password_hash' in 'field list'";
        orm.sql = 'select password_hash from users';
        orm.code = 'ER_BAD_FIELD_ERROR';
        orm.errno = 1054;
        orm.sqlState = '42S22';
        const leaks = ['QueryFailedError', 'select', 'password_hash', '/srv/app', 'at Object', 'ER_BAD_FIELD_ERROR', '1054', '42S22', 'sqlState', 'stack'];
        try {
            for (const mode of ['production', 'development']) {
                process.env.NODE_ENV = mode;
                const general = fakeResponse();
                await new HttpAction(general).generalError(orm, 'm', 'C');
                const database = fakeResponse();
                await new HttpAction(database).databaseError(orm, null, 'm', 'C');
                for (const res of [general, database]) {
                    expect(res.statusCode).toBe(500);
                    expect(res.body.data).toMatch(/^Error reference: [A-Z2-9]{8}$/);
                    const text = JSON.stringify(res.body);
                    for (const leak of leaks) expect(text).not.toContain(leak);
                }
            }
        } finally {
            process.env.NODE_ENV = previous;
        }
    });

    it('never answers twice for the same request', () => {
        const res = fakeResponse();
        const action = new HttpAction(res);
        action.successAction({ a: 1 }, 'INSERT_SUCCESS');
        action.dynamicError('NOT_FOUND', 'DONT_EXISTS');
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ a: 1 });
    });

    it('answers 400 for missing URL params and falls back to 500 for an unknown status', () => {
        const params = fakeResponse();
        new HttpAction(params).paramsError();
        expect(params.statusCode).toBe(400);
        const unknown = fakeResponse();
        new HttpAction(unknown).dynamicError('NOT_A_STATUS', 'DONT_EXISTS');
        expect(unknown.statusCode).toBe(500);
        const direct = fakeResponse();
        new HttpAction(direct).dynamicErrorMessageDirectly('NOT_A_STATUS');
        expect([direct.statusCode, direct.body.info, direct.body.data]).toEqual([500, '', null]);
    });

    it('a list of URL errors that is empty sends no data; an HTML page is sent once', () => {
        const empty = fakeResponse();
        new HttpAction(empty).paramsError([]);
        expect([empty.statusCode, empty.body.data]).toEqual([400, null]);
        const html: any = fakeResponse();
        html.header = jest.fn();
        html.send = jest.fn(function (this: any, content: string) { this.headersSent = true; this.sent = content; return this; });
        const action = new HttpAction(html);
        action.getHtml('<p>one</p>');
        action.getHtml('<p>two</p>');
        expect(html.send).toHaveBeenCalledTimes(1);
        expect(html.sent).toBe('<p>one</p>');
    });

    it('an error that is not an Error object (a string, a plain value) is still logged and answered without its text', async () => {
        const general = fakeResponse();
        await new HttpAction(general).generalError('raw failure text');
        expect([general.statusCode, JSON.stringify(general.body).includes('raw failure text')]).toEqual([500, false]);
        const database = fakeResponse();
        await new HttpAction(database).databaseError('ECONNRESET by the server');
        expect([database.statusCode, JSON.stringify(database.body).includes('ECONNRESET')]).toEqual([500, false]);
    });
});

describe('ErrorHandlerMiddleware', () => {
    function buildApp() {
        const app = express();
        app.use(express.json());
        app.get('/boom', asyncWrapper(async () => { throw new Error('internal detail /etc/passwd'); }));
        app.post('/echo', (req, res) => { res.json(req.body); });
        app.use(ErrorHandlerMiddleware);
        return app;
    }

    it('answers a generic 500 with a reference for an error thrown in an async handler', async () => {
        const res = await request(buildApp()).get('/boom');
        expect(res.status).toBe(500);
        expect(res.body.info).toBe('Internal Server Error');
        expect(res.text).not.toContain('/etc/passwd');
    });

    it('answers 400 for a body that is not valid JSON', async () => {
        const res = await request(buildApp()).post('/echo').set('Content-Type', 'application/json').send('{"broken": ');
        expect(res.status).toBe(400);
        expect(res.body.info).toBe('Invalid Body Request');
        expect(res.body.data).toEqual({ errors: [{ field: 'body', code: 'format' }] });
    });

    it('answers 400 with the code too_long for a body over the limit', async () => {
        const app = express();
        app.use(express.json({ limit: '20b' }));
        app.post('/echo', (req, res) => { res.json(req.body); });
        app.use(ErrorHandlerMiddleware);
        const res = await request(app).post('/echo').set('Content-Type', 'application/json').send({ text: 'x'.repeat(100) });
        expect(res.status).toBe(400);
        expect(res.body.data).toEqual({ errors: [{ field: 'body', code: 'too_long' }] });
    });

    it('if even the answer fails, a plain 500 (never a request that hangs), and nothing when an answer already left', async () => {
        const brokenOnce = () => {
            const res: any = { headersSent: false, calls: 0 };
            res.status = (code: number) => { if (res.calls++ === 0) throw new Error('stream closed'); res.statusCode = code; return res; };
            res.json = (body: unknown) => { res.body = body; return res; };
            return res;
        };
        const res = brokenOnce();
        await ErrorHandlerMiddleware(new Error('x'), {} as any, res, () => undefined);
        expect([res.statusCode, res.body]).toEqual([500, { error: 'Internal Server Error' }]);
        const sent = brokenOnce();
        sent.status = () => { sent.headersSent = true; throw new Error('stream closed'); };
        await ErrorHandlerMiddleware(new Error('x'), {} as any, sent, () => undefined);
        expect(sent.body).toBeUndefined();
    });
});

describe('logsUtils', () => {
    it('masks and cuts every log field to its column', () => {
        const log = new Log();
        log.method = 'x'.repeat(500);
        log.message = `login ok token ${signAccessToken()} password=Secret1!`;
        log.data = 'y'.repeat(3000);
        log.https = 'oops' as any;
        const fitted = fitLogToColumns(log);
        expect(fitted.method.length).toBe(200);
        expect(fitted.method.endsWith('...[truncated]')).toBe(true);
        expect(fitted.data!.length).toBe(2500);
        expect(fitted.message).not.toContain('Secret1!');
        expect(fitted.message).not.toMatch(/eyJ/);
        expect(fitted.https).toBeNull();
    });

    it('debuggingMessage shows only the masked text of errors', () => {
        const config = ConfigManager.getInstance().getConfig();
        const original = config.SERVER.IS_DEBUGGING;
        const spy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            config.SERVER.IS_DEBUGGING = true;
            const error: any = new Error('failed password=Secret1!');
            error.parameters = ['$2b$10$' + 'h'.repeat(53)];
            debuggingMessage(error);
            const printed = spy.mock.calls.map(call => String(call[0])).join('\n');
            expect(printed).toContain('password=***');
            expect(printed).not.toContain('h'.repeat(53));
            config.SERVER.IS_DEBUGGING = false;
            spy.mockClear();
            debuggingMessage('hidden');
            expect(spy).not.toHaveBeenCalled();
        } finally {
            config.SERVER.IS_DEBUGGING = original;
            spy.mockRestore();
        }
    });
});

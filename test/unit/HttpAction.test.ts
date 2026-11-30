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
        const res = fakeResponse();
        await new HttpAction(res).databaseError(duplicate, null, 'm', 'C');
        expect(res.statusCode).toBe(500);
        expect(res.body.data).toEqual({ errno: '1062', code: 'ER_DUP_ENTRY', message: 'Duplicate Entry' });
        expect(JSON.stringify(res.body)).not.toContain('person@example.com');

        const other = fakeResponse();
        await new HttpAction(other).databaseError(new Error('connect ECONNREFUSED 10.0.0.5:3306'), null);
        expect(other.body.data).toMatch(/^Error reference: /);
        expect(JSON.stringify(other.body)).not.toContain('10.0.0.5');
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

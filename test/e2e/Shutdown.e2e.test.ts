import http from 'http';
import { AddressInfo } from 'net';
import { Router } from 'express';
import { MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { TenshiMain, Shutdown } from '@TenshiJS/app/App';
import { describeWithDb } from '../support/testEnv';

const config = ConfigManager.getInstance().getConfig();
const startedAt = new Date(Date.now() - 5000);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function get(port: number, path: string): Promise<{ status: number; connection?: string; body: string } | { error: string }> {
    return new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode!, connection: res.headers.connection, body }));
        });
        req.on('error', (error: any) => resolve({ error: error.code }));
    });
}

describeWithDb('e2e: graceful shutdown of the listening server', () => {
    let port = 0;

    beforeAll(async () => {
        config.SERVER.PORT = 0;
        const slow = Router();
        slow.get('/slow_test_route', async (req, res) => { await sleep(800); res.json({ done: true }); });
        config.HTTP_REQUEST.REQUEST_WITHOUT_JWT.push('/slow_test_route');
        config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY.push('/slow_test_route');
        const server = await TenshiMain({ routes: [slow] });
        port = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The audit rows and the login tickets of the run (logins, CRUD, social login states)
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
    });

    it('finishes the request in course, refuses new connections, then closes the pool', async () => {
        expect(await get(port, '/ready')).toEqual(expect.objectContaining({ status: 200 }));

        const inCourse = get(port, '/slow_test_route');
        await sleep(150);
        const closing = Shutdown();
        await sleep(150);

        // No new connections once it is closing
        expect(await get(port, '/health')).toEqual({ error: 'ECONNREFUSED' });

        const answer: any = await inCourse;
        expect(answer.status).toBe(200);
        expect(JSON.parse(answer.body)).toEqual({ done: true });
        // The client is asked to reconnect (to another process)
        expect(answer.connection).toBe('close');

        await closing;
        expect(Database.isConnected()).toBe(false);
    });
});

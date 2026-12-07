import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: refresh token rotation with reuse detection (JWT.REFRESH_TOKEN.ROTATE, on by default), the behaviour
    when it is off, a session without a hash, and the route of 1.x GET /refresh_token/{token} (AUTH.LEGACY_GET_REFRESH,
    off by default).
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: rotation of the refresh token', () => {
    let app: Express;
    const api = () => request(app);
    const key = { 'x-api-key': apiKey };
    const refreshWith = (token: string) => api().post('/auth/refresh_token').set(key).send({ refresh_token: token });
    const withToken = (token: string) => ({ authorization: `Bearer ${token}`, ...key });
    const sidOf = (token: string) => (jsonwebtoken.decode(token) as any).sid as string;

    async function login(who: string) {
        const res = await api().post('/auth/login').set(key).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        return { access: res.body.data.access_token as string, refresh: res.body.data.refresh_token as string };
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['rotating', 'reuse', 'race', 'closed', 'plain', 'legacy']) {
            await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Rotation ${who}`, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
            }));
        }
    });

    afterAll(async () => {
        config.JWT.REFRESH_TOKEN.ROTATE = true;
        config.AUTH.LEGACY_GET_REFRESH = false;
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        config.JWT.REFRESH_TOKEN.ROTATE = true;
        config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 10;
        config.AUTH.LEGACY_GET_REFRESH = false;
    });

    it('a refresh answers a new refresh token and the old one stops working', async () => {
        const first = await login('rotating');
        const res = await refreshWith(first.refresh);
        expect(res.status).toBe(200);
        expect(res.body.data.access_token).toEqual(expect.any(String));
        const second = res.body.data.refresh_token as string;
        expect(second).toEqual(expect.any(String));
        expect(second).not.toBe(first.refresh);
        // The same session goes on with the new token (its id travels in every token)
        expect(sidOf(second)).toBe(sidOf(first.refresh));

        // The new one works and rotates again
        const third = await refreshWith(second);
        expect(third.status).toBe(200);
        expect(third.body.data.refresh_token).not.toBe(second);
        // Only the hash is stored, never the token
        const ds = await Database.getInstance();
        const [row] = await ds.query('SELECT refresh_token_hash AS hash FROM user_sessions WHERE id = ?', [sidOf(first.refresh)]);
        expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(row.hash).not.toContain(third.body.data.refresh_token);
    });

    it('using an old refresh token again closes the whole session', async () => {
        const first = await login('reuse');
        const second = (await refreshWith(first.refresh)).body.data;
        // The window of the grace is over: the thief (or the client again) shows the token that was already used
        const ds0 = await Database.getInstance();
        await ds0.query('UPDATE user_sessions SET refresh_rotated_at = ? WHERE id = ?', [new Date(Date.now() - 61_000), sidOf(first.refresh)]);
        const reused = await refreshWith(first.refresh);
        expect(reused.status).toBe(401);
        // The session is over: the token that was current stops working, and so does the access token
        const afterClose = await refreshWith(second.refresh_token);
        expect(afterClose.status).toBe(401);
        // An ordinary closed session says nothing more than invalid token (only a suspended or closed company has its own reason)
        expect(afterClose.body.data?.reason).toBeUndefined();
        expect((await api().get('/me/permissions').set(withToken(second.access_token))).status).toBe(401);

        const ds = await Database.getInstance();
        const [session] = await ds.query('SELECT end_reason FROM user_sessions WHERE id = ?', [sidOf(first.refresh)]);
        expect(session.end_reason).toBe('refresh_token_reused');
        // A security event is written
        const events = await ds.query("SELECT action FROM audit_logs WHERE action = 'session.revoked' AND created_date >= ? AND changes LIKE ?",
            [startedAt, '%refresh_token_reused%']);
        expect(events.length).toBeGreaterThanOrEqual(1);
    });

    it('two refreshes at the same time with the same token (inside the grace window): both succeed and end on the same successor', async () => {
        const first = await login('race');
        const [a, b] = await Promise.all([refreshWith(first.refresh), refreshWith(first.refresh)]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(a.body.data.refresh_token).toBe(b.body.data.refresh_token);
        // The session goes on with that successor
        expect((await refreshWith(a.body.data.refresh_token)).status).toBe(200);
    });

    it('the same token again after the window closes the session; with grace 0 it is strict at once', async () => {
        const first = await login('race');
        const second = await refreshWith(first.refresh);
        expect(second.status).toBe(200);
        const ds = await Database.getInstance();
        await ds.query('UPDATE user_sessions SET refresh_rotated_at = ? WHERE id = ?', [new Date(Date.now() - 61_000), sidOf(first.refresh)]);
        expect((await refreshWith(first.refresh)).status).toBe(401);
        expect((await refreshWith(second.body.data.refresh_token)).status).toBe(401);

        config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = 0;
        const strict = await login('race');
        expect((await refreshWith(strict.refresh)).status).toBe(200);
        expect((await refreshWith(strict.refresh)).status).toBe(401);
    });

    it('a session that was closed does not refresh', async () => {
        const pair = await login('closed');
        expect((await api().post('/auth/logout').set(withToken(pair.access)).send({})).status).toBe(200);
        expect((await refreshWith(pair.refresh)).status).toBe(401);
    });

    it('with ROTATE off the refresh token stays the same and keeps working (apps that do not save the new token)', async () => {
        config.JWT.REFRESH_TOKEN.ROTATE = false;
        const pair = await login('plain');
        const first = await refreshWith(pair.refresh);
        expect(first.status).toBe(200);
        expect(first.body.data.refresh_token).toBeUndefined();
        expect((await refreshWith(pair.refresh)).status).toBe(200);
    });

    it('a session with no stored hash is not valid: the refresh answers 401 and the session is closed', async () => {
        const pair = await login('plain');
        const ds = await Database.getInstance();
        const sid = sidOf(pair.refresh);
        await ds.query('UPDATE user_sessions SET refresh_token_hash = NULL WHERE id = ?', [sid]);
        expect((await refreshWith(pair.refresh)).status).toBe(401);
        const [session] = await ds.query('SELECT ended_at, end_reason FROM user_sessions WHERE id = ?', [sid]);
        expect(session.ended_at).not.toBeNull();
        expect(session.end_reason).toBe('refresh_token_reused');
        // The row stays (closing is an update), and the person has to log in again
        expect((await refreshWith(pair.refresh)).status).toBe(401);
    });

    it('GET /refresh_token/{token}: 404 by default, deprecated while AUTH.LEGACY_GET_REFRESH is on', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const pair = await login('legacy');
        // Off by default
        expect(config.AUTH.LEGACY_GET_REFRESH).toBe(false);
        expect((await api().get(`/refresh_token/${pair.refresh}`).set(key)).status).toBe(404);
        // The route of 1.x, turned on
        config.AUTH.LEGACY_GET_REFRESH = true;
        const on = await api().get(`/refresh_token/${pair.refresh}`).set(key);
        expect(on.status).toBe(200);
        expect(on.headers['deprecation']).toBe('true');
        expect(on.headers['link']).toContain('/auth/refresh_token');
        // It rotates like the POST route
        expect(on.body.data.refresh_token).toEqual(expect.any(String));

        config.AUTH.LEGACY_GET_REFRESH = false;
        const off = await api().get(`/refresh_token/${on.body.data.refresh_token}`).set(key);
        expect(off.status).toBe(404);
        expect(off.headers['deprecation']).toBeUndefined();
        // The POST route is not affected
        expect((await refreshWith(on.body.data.refresh_token)).status).toBe(200);
        warn.mockRestore();
    });
});

import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: AUTH.SESSIONS (MAX_PER_USER and ON_LIMIT). 0 = no limit; 1 = one session (a login closes the
    others); N = at most N, the oldest close; "refuse_new" answers 409 too_many_sessions.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describeWithDb('e2e: the policy of sessions (AUTH.SESSIONS)', () => {
    let app: Express;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const original = JSON.parse(JSON.stringify(config.AUTH.SESSIONS));
    const login = (who: string) => api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const policy = (max: number, onLimit: 'close_oldest' | 'refuse_new') => { config.AUTH.SESSIONS = { MAX_PER_USER: max, ON_LIMIT: onLimit }; };
    /** A login a second after the last one (the order of the sessions is by start time) */
    async function nextLogin(who: string) {
        await sleep(1100);
        const res = await login(who);
        expect(res.status).toBe(200);
        return res.body.data as { access_token: string; refresh_token: string };
    }
    const alive = async (token: string) => (await api().get('/me/profile').set(bearer(token))).status === 200;
    const openCount = async (who: string) => Number((await (await Database.getInstance()).query(
        'SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ? AND ended_at IS NULL', [ids[who]]))[0].n);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['none', 'one', 'two', 'refuse']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, language: 'en',
            }));
            ids[who] = String(user.id);
        }
    });

    afterEach(() => { config.AUTH.SESSIONS = JSON.parse(JSON.stringify(original)); });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        getPermissionService().invalidate();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('defaults: no limit (0) and the oldest close first', () => {
        expect(original).toEqual({ MAX_PER_USER: 0, ON_LIMIT: 'close_oldest' });
    });

    it('MAX_PER_USER 0 closes nothing', async () => {
        const first = await nextLogin('none');
        const second = await nextLogin('none');
        expect(await alive(first.access_token)).toBe(true);
        expect(await alive(second.access_token)).toBe(true);
        expect(await openCount('none')).toBe(2);
    });

    it('MAX_PER_USER 1: a login closes the other session (its tokens stop, reason session_limit, security event)', async () => {
        policy(1, 'close_oldest');
        const first = await nextLogin('one');
        expect(await alive(first.access_token)).toBe(true);
        const second = await nextLogin('one');
        expect(await alive(first.access_token)).toBe(false);
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: first.refresh_token })).status).toBe(401);
        expect(await alive(second.access_token)).toBe(true);
        expect(await openCount('one')).toBe(1);

        const ds = await Database.getInstance();
        const ended = await ds.query("SELECT end_reason, ended_by FROM user_sessions WHERE user_id = ? AND ended_at IS NOT NULL", [ids.one]);
        expect(ended).toEqual([expect.objectContaining({ end_reason: 'session_limit', ended_by: ids.one })]);
        const audit = await ds.getRepository(AuditLog).find({ where: { action: 'session.revoked', entity_id: ids.one } });
        expect(audit.some(row => JSON.stringify(row.changes).includes('session_limit') && row.is_security)).toBe(true);
    });

    it('MAX_PER_USER 2: at most two sessions, the oldest closes when the third comes', async () => {
        policy(2, 'close_oldest');
        const a = await nextLogin('two');
        const b = await nextLogin('two');
        expect(await openCount('two')).toBe(2);
        const c = await nextLogin('two');
        expect(await alive(a.access_token)).toBe(false);
        expect(await alive(b.access_token)).toBe(true);
        expect(await alive(c.access_token)).toBe(true);
        expect(await openCount('two')).toBe(2);
    });

    it('ON_LIMIT refuse_new: the login over the limit answers 409 too_many_sessions and the open session stays; a logout makes room', async () => {
        policy(1, 'refuse_new');
        const first = await nextLogin('refuse');
        await sleep(1100);
        const refused = await login('refuse');
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual({ reason: 'too_many_sessions' });
        expect(refused.body.data.access_token).toBeUndefined();
        expect(await alive(first.access_token)).toBe(true);
        expect(await openCount('refuse')).toBe(1);

        expect((await api().post('/auth/logout').set(bearer(first.access_token)).send({ refresh_token: first.refresh_token })).status).toBe(200);
        const again = await nextLogin('refuse');
        expect(await alive(again.access_token)).toBe(true);
    });

    it('GET /me/context says the policy', async () => {
        policy(3, 'refuse_new');
        const session = await nextLogin('none');
        const res = await api().get('/me/context').set(bearer(session.access_token));
        expect(res.status).toBe(200);
        expect(res.body.data.sessions).toEqual({ max_per_user: 3, on_limit: 'refuse_new' });
    });
});

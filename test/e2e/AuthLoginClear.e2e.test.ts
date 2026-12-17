import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';

/*
    end to end: a clear login that does not open the door to enumeration. A wrong password and an unknown
    account give the same 401; only the right password learns why the account cannot enter (not confirmed,
    suspended, locked). POST /auth/resend_confirmation always answers the same 200.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: clear login, resend confirmation and optional confirmation', () => {
    let app: Express;
    let sendEmail: jest.SpyInstance;
    const api = () => request(app);
    const login = (email: string, password: string = PASSWORD) => api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
    const resend = (email: unknown) => api().post('/auth/resend_confirmation').set('x-api-key', apiKey).send({ email });
    const sentTo = (who: string) => sendEmail.mock.calls.filter(call => call[0].toMail === emailOf(who));
    const originalAuth = JSON.parse(JSON.stringify(config.AUTH));

    async function createUser(who: string, extra: Partial<User>) {
        const ds = await Database.getInstance();
        return ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, language: 'en', ...extra,
        }));
    }

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        await createUser('active', {});
        await createUser('pending', { account_status: 'pending' as any, is_active_from_email: false });
        await createUser('suspended', { account_status: 'suspended' as any });
        await createUser('closed', { account_status: 'closed' as any });
        await createUser('locked', {});
    });

    afterEach(() => { config.AUTH = JSON.parse(JSON.stringify(originalAuth)); resetRateLimitForTests(); });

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

    it('a wrong password and an unknown account answer the same 401, whatever the state of the account', async () => {
        const unknown = await login(emailOf('nobody'), 'Wrong#Pass9');
        expect(unknown.status).toBe(401);
        for (const who of ['active', 'pending', 'suspended', 'closed']) {
            const wrong = await login(emailOf(who), 'Wrong#Pass9');
            expect(wrong.status).toBe(401);
            expect(wrong.body.info).toBe(unknown.body.info);
            expect(wrong.body.data).toBeNull();
        }
        // A closed account is like one that does not exist, even with the right password
        const closed = await login(emailOf('closed'));
        expect(closed.status).toBe(401);
        expect(closed.body.info).toBe(unknown.body.info);
    });

    it('the right password of an unconfirmed account says so (403 account_not_confirmed)', async () => {
        const res = await login(emailOf('pending'));
        expect(res.status).toBe(403);
        expect(res.body.data).toEqual({ reason: 'account_not_confirmed' });
        expect(res.body.info).toMatch(/not confirmed/);
    });

    it('the right password of a suspended account says so (403 account_suspended)', async () => {
        const res = await login(emailOf('suspended'));
        expect(res.status).toBe(403);
        expect(res.body.data).toEqual({ reason: 'account_suspended' });
    });

    it('a locked account says so (401 account_locked, Retry-After) only to the right password; a wrong one gets the generic 401', async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).update({ email: emailOf('locked') }, { fail_login_number: 99, locked_until: new Date(Date.now() + 600_000) });
        const wrong = await login(emailOf('locked'), 'Wrong#Pass9');
        expect(wrong.status).toBe(401);
        expect(wrong.body.data).toBeNull();
        expect(wrong.headers['retry-after']).toBeUndefined();
        const right = await login(emailOf('locked'));
        expect(right.status).toBe(401);
        expect(right.body.data).toEqual({ reason: 'account_locked' });
        expect(Number(right.headers['retry-after'])).toBeGreaterThan(0);
        // A wrong password during the lock does not count as one more failure
        const row = await ds.getRepository(User).findOneByOrFail({ email: emailOf('locked') });
        expect(row.fail_login_number).toBe(99);
    });

    describe('POST /auth/resend_confirmation', () => {
        it('always the same 200; a new email only for an account that is still pending, with a new link that replaces the old one', async () => {
            const ds = await Database.getInstance();
            const before = (await ds.getRepository(User).findOneByOrFail({ email: emailOf('pending') })).active_register_token;
            const answers = [];
            for (const who of ['nobody', 'active', 'suspended', 'pending']) answers.push(await resend(emailOf(who)));
            for (const answer of answers) {
                expect(answer.status).toBe(200);
                expect(answer.body.data).toBeNull();
                expect(answer.body.info).toBe(answers[0].body.info);
            }
            expect(sentTo('nobody')).toHaveLength(0);
            expect(sentTo('active')).toHaveLength(0);
            expect(sentTo('suspended')).toHaveLength(0);
            expect(sentTo('pending')).toHaveLength(1);
            expect(sentTo('pending')[0][0].message).toContain('/confirm/');
            const after = (await ds.getRepository(User).findOneByOrFail({ email: emailOf('pending') })).active_register_token;
            expect(after).toBeTruthy();
            expect(after).not.toBe(before);
        });

        it('needs an email in the body (400)', async () => {
            expect((await resend(undefined)).status).toBe(400);
            expect((await resend('   ')).status).toBe(400);
            expect((await resend({ $ne: 1 })).status).toBe(400);
        });

        it('over the limit per email nothing is sent but the answer is the same 200; over the limit per IP it answers 429 rate_limited', async () => {
            config.AUTH.RESEND_CONFIRMATION = { MAX_PER_EMAIL: 1, MAX_PER_IP: 4, WINDOW_SECONDS: 3600 };
            resetRateLimitForTests();
            const first = sentTo('pending').length;
            expect((await resend(emailOf('pending'))).status).toBe(200);
            const second = await resend(emailOf('pending'));
            expect(second.status).toBe(200);
            expect(sentTo('pending')).toHaveLength(first + 1);
            expect((await resend(emailOf('active'))).status).toBe(200);
            expect((await resend(emailOf('nobody'))).status).toBe(200);
            const limited = await resend(emailOf('nobody'));
            expect(limited.status).toBe(429);
            expect(limited.body.data).toEqual({ reason: 'rate_limited' });
            expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        });
    });

    describe('AUTH.REQUIRE_EMAIL_CONFIRMATION', () => {
        const register = (who: string) => api().post('/auth/register').set('x-api-key', apiKey).send({
            email: emailOf(who), password: PASSWORD, first_name: 'Nuevo', last_name: who, language: 'en', consents: requiredConsents(),
        });

        it('true (default): the new account is pending, gets the link and cannot log in until it is confirmed', async () => {
            expect(config.AUTH.REQUIRE_EMAIL_CONFIRMATION).toBe(true);
            expect((await register('confirm')).status).toBe(200);
            expect(sentTo('confirm')).toHaveLength(1);
            const row = await (await Database.getInstance()).getRepository(User).findOneByOrFail({ email: emailOf('confirm') });
            expect(row.account_status).toBe('pending');
            expect((await login(emailOf('confirm'))).body.data).toEqual({ reason: 'account_not_confirmed' });
        });

        it('false: the new account is active at once, with no link and no email, and logs in', async () => {
            config.AUTH.REQUIRE_EMAIL_CONFIRMATION = false;
            expect((await register('noconfirm')).status).toBe(200);
            expect(sentTo('noconfirm')).toHaveLength(0);
            const row = await (await Database.getInstance()).getRepository(User).findOneByOrFail({ email: emailOf('noconfirm') });
            expect(row.account_status).toBe('active');
            expect(row.is_active_from_email).toBeTruthy();
            expect(row.active_register_token).toBeNull();
            expect((await login(emailOf('noconfirm'))).status).toBe(200);
        });
    });

    it('one password tried on many accounts is stopped by address, and locks none of them (SERVER.SIGN_IN_RATE_LIMIT)', async () => {
        const before = config.SERVER.SIGN_IN_RATE_LIMIT;
        // What the template says, not only the test: the general limit is wide, so this one must be on
        expect(before.MAX_REQUESTS).toBeLessThanOrEqual(60);
        config.SERVER.SIGN_IN_RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 3, WINDOW_SECONDS: 60 };
        resetRateLimitForTests();
        try {
            const statuses: number[] = [];
            for (let i = 0; i < 4; i++) statuses.push((await login(emailOf(`spray${i}`), 'Summer#2026')).status);
            expect(statuses).toEqual([401, 401, 401, 429]);
            // The other doors of the same kind share the budget; the rest of the app does not
            expect((await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('spray0') })).status).toBe(429);
            expect((await resend(emailOf('spray0'))).status).toBe(429);
            expect((await api().get('/auth/password-policy').set('x-api-key', apiKey)).status).toBe(200);
        } finally {
            config.SERVER.SIGN_IN_RATE_LIMIT = before;
            resetRateLimitForTests();
        }
    });
});

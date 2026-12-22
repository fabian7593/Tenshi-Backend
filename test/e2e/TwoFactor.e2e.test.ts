import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { base32Decode } from '@TenshiJS/security/Base32';
import { totp } from '@TenshiJS/security/Totp';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuthTicket } from '@TenshiJS/entity/AuthTicket';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { TwoFactorRecoveryCode } from '@TenshiJS/entity/TwoFactorRecoveryCode';
import { createApp } from '@TenshiJS/app/App';
import { renderEmail } from '@TenshiJS/services/EmailServices/EmailCatalog';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
/** The code of the app [steps] periods of 30 s from now. */
const codeAt = (secret: Buffer, steps: number = 0) => totp(secret, Date.now() / 1000 + steps * 30);

describeWithDb('e2e: two-factor authentication with TOTP (setup, login challenge, recovery codes, lock, disable)', () => {
    let app: Express;
    let sendEmail: jest.SpyInstance;
    /** The emails of the catalog [id] sent to [who] so far (found by their subject: the users have no language, so the default one) */
    const mailsOf = (who: string, id: string) => sendEmail.mock.calls.map(call => call[0])
        .filter(mail => mail.toMail === emailOf(who) && mail.subject === renderEmail(id, null, {}).subject);
    const api = () => request(app);
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.TWO_FACTOR.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 };
        app = await createApp();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const ids = (await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] })).map(u => String(u.id));
        if (ids.length > 0) {
            await ds.getRepository(AuthTicket).delete({ user_id: In(ids) });
            await ds.getRepository(TwoFactorRecoveryCode).delete({ user_id: In(ids) });
            await ds.getRepository(AuditLog).delete({ entity_id: In(ids) });
            await ds.getRepository(AuditLog).delete({ actor_id: In(ids) });
        }
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    async function createUser(who: string, extra: Partial<User> = {}): Promise<void> {
        await (await Database.getInstance()).getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, ...extra,
        }));
    }

    const login = (who: string, password: string = PASSWORD) =>
        api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password });
    const verify = (challenge: string, code: string) => api().post('/auth/2fa/verify').set('x-api-key', apiKey).send({ challenge, code });

    /** Logs in, sets up and confirms 2FA; answers the secret and the recovery codes. */
    async function enable(who: string): Promise<{ secret: Buffer; recoveryCodes: string[]; token: string; used: string }> {
        const token = (await login(who)).body.data.access_token;
        const setup = await api().post('/auth/2fa/setup').set(bearer(token));
        const secret = base32Decode(setup.body.data.secret);
        // The code the confirm used (kept: the 30 s period may roll over before the next request)
        const used = codeAt(secret);
        const confirm = await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: used });
        expect(confirm.status).toBe(200);
        return { secret, recoveryCodes: confirm.body.data.recovery_codes, token, used };
    }

    it('setup answers the otpauth URI (2FA stays off), confirm turns it on with 10 recovery codes', async () => {
        await createUser('setup');
        const token = (await login('setup')).body.data.access_token;
        const setup = await api().post('/auth/2fa/setup').set(bearer(token));
        expect(setup.status).toBe(200);
        expect(setup.body.data.otpauth_uri).toMatch(/^otpauth:\/\/totp\/Tenshi:/);
        expect(setup.body.data.account).toBe(emailOf('setup'));
        expect((await api().get('/auth/2fa/status').set(bearer(token))).body.data).toEqual({ enabled: false, required_by_role: false, recovery_codes_left: 0 });

        // The secret is stored encrypted, never as it was given
        const stored = await (await Database.getInstance()).getRepository(User).findOne({ where: { email: emailOf('setup') } });
        expect(stored?.two_factor_secret).toMatch(/^v1\./);
        expect(stored?.two_factor_secret).not.toContain(setup.body.data.secret);

        const secret = base32Decode(setup.body.data.secret);
        const wrong = await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: '000000' === codeAt(secret) ? '111111' : '000000' });
        expect(wrong.status).toBe(400);
        expect((await api().post('/auth/2fa/confirm').set(bearer(token)).send({})).status).toBe(400);

        const confirm = await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: codeAt(secret) });
        expect(confirm.status).toBe(200);
        expect(confirm.body.data.recovery_codes).toHaveLength(10);
        // The owner is told that 2FA is on (and never receives the recovery codes by email)
        expect(mailsOf('setup', 'twoFactorEnabledEmail')).toHaveLength(1);
        expect(mailsOf('setup', 'twoFactorEnabledEmail')[0].message).not.toContain(confirm.body.data.recovery_codes[0]);
        expect((await api().get('/auth/2fa/status').set(bearer(token))).body.data).toEqual({ enabled: true, required_by_role: false, recovery_codes_left: 10 });

        // Already on: setup again is a conflict
        expect((await api().post('/auth/2fa/setup').set(bearer(token))).status).toBe(409);
        expect((await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: codeAt(secret, 1) })).status).toBe(409);
    });

    it('a login with 2FA answers a challenge, not the tokens; verify gives the tokens once', async () => {
        await createUser('login');
        const { secret, used } = await enable('login');

        const first = await login('login');
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual({ two_factor_required: true, challenge: expect.any(String), expires_in: config.TWO_FACTOR.CHALLENGE_TTL_SECONDS });
        expect(first.body.info).toMatch(/\/auth\/2fa\/verify/);

        const wrong = await verify(first.body.data.challenge, '12345');
        expect(wrong.status).toBe(401);
        // The next code of the app (the current one was used by the confirm: never twice)
        expect((await verify(first.body.data.challenge, used)).status).toBe(401);
        // Kept, like [used]: computed again after the 30 s period rolls over, it would be a new and valid code
        const next = codeAt(secret, 1);
        const ok = await verify(first.body.data.challenge, next);
        expect(ok.status).toBe(200);
        expect(ok.body.data.access_token).toEqual(expect.any(String));

        // The challenge works once, and the same code never works again
        expect((await verify(first.body.data.challenge, next)).status).toBe(401);
        const second = await login('login');
        expect((await verify(second.body.data.challenge, next)).status).toBe(401);
        expect((await verify('not-a-challenge', next)).status).toBe(401);
        expect((await api().post('/auth/2fa/verify').set('x-api-key', apiKey).send({ code: '123456' })).status).toBe(400);
        expect((await api().post('/auth/2fa/verify').set('x-api-key', apiKey).send({ challenge: 'x' })).status).toBe(400);
    });

    it('a recovery code logs in once', async () => {
        await createUser('recovery');
        const { recoveryCodes } = await enable('recovery');
        const challenge = (await login('recovery')).body.data.challenge;
        expect((await verify(challenge, recoveryCodes[0].toLowerCase())).status).toBe(200);
        const again = (await login('recovery')).body.data.challenge;
        expect((await verify(again, recoveryCodes[0])).status).toBe(401);
    });

    it('a challenge is burned after TWO_FACTOR.MAX_ATTEMPTS wrong codes; wrong codes count for the account lock', async () => {
        await createUser('burn');
        const { secret } = await enable('burn');
        const original = config.TWO_FACTOR.MAX_ATTEMPTS;
        const originalFails = config.SERVER.FAIL_LOGIN_MAX_NUMBER;
        config.TWO_FACTOR.MAX_ATTEMPTS = 2;
        config.SERVER.FAIL_LOGIN_MAX_NUMBER = 10;
        try {
            const challenge = (await login('burn')).body.data.challenge;
            expect((await verify(challenge, '000001')).status).toBe(401);
            expect((await verify(challenge, '000002')).status).toBe(401);
            const burned = await verify(challenge, codeAt(secret, 1));
            expect(burned.status).toBe(401);
            expect(burned.body.info).toMatch(/log in again/);
        } finally {
            config.TWO_FACTOR.MAX_ATTEMPTS = original;
            config.SERVER.FAIL_LOGIN_MAX_NUMBER = originalFails;
        }

        // FAIL_LOGIN_MAX_NUMBER (3): the wrong codes lock the account like wrong passwords
        await createUser('lock');
        const locked = await enable('lock');
        const challenge = (await login('lock')).body.data.challenge;
        for (let i = 0; i < 3; i++) await verify(challenge, `00000${i}`);
        const refused = await verify(challenge, codeAt(locked.secret, 1));
        expect(refused.status).toBe(401);
        expect(refused.body.info).toMatch(/locked/);
        expect(refused.headers['retry-after']).toBeDefined();
        // The attempt that locked the account told its owner, once
        expect(mailsOf('lock', 'accountLockedEmail')).toHaveLength(1);
    });

    it('EMAIL.NEW_DEVICE_ALERT: a login from a device the user has not used tells the owner (off by default; never the first login)', async () => {
        await createUser('device');
        const loginWith = (agent: string) => api().post('/auth/login').set('x-api-key', apiKey).set('user-agent', agent).send({ email: emailOf('device'), password: PASSWORD });
        // Off (the default): no alert
        expect((await loginWith('Agent-A')).status).toBe(200);
        expect((await loginWith('Agent-B')).status).toBe(200);
        expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(0);

        config.EMAIL.NEW_DEVICE_ALERT = true;
        try {
            expect((await loginWith('Agent-A')).status).toBe(200);
            expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(0);
            expect((await loginWith('Agent-C')).status).toBe(200);
            expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(1);
            expect(mailsOf('device', 'newDeviceLoginEmail')[0].message).toContain('Agent-C');
            // The browser updated itself (another version, the same family and system): the same device
            const chrome = (version: string) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
            expect((await loginWith(chrome('143.0.0.0'))).status).toBe(200);
            expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(2);
            expect((await loginWith(chrome('144.0.7000.12'))).status).toBe(200);
            expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(2);
            // No user agent: nothing to compare, nothing is sent
            expect((await api().post('/auth/login').set('x-api-key', apiKey).set('user-agent', '').send({ email: emailOf('device'), password: PASSWORD })).status).toBe(200);
            expect(mailsOf('device', 'newDeviceLoginEmail')).toHaveLength(2);
            // The first login of an account never alerts
            await createUser('devicefirst');
            const first = await api().post('/auth/login').set('x-api-key', apiKey).set('user-agent', 'Agent-Z').send({ email: emailOf('devicefirst'), password: PASSWORD });
            expect(first.status).toBe(200);
            expect(mailsOf('devicefirst', 'newDeviceLoginEmail')).toHaveLength(0);
        } finally {
            config.EMAIL.NEW_DEVICE_ALERT = false;
        }
    });

    it('verify has its own rate limit per client IP (TWO_FACTOR.RATE_LIMIT)', async () => {
        config.TWO_FACTOR.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 };
        resetRateLimitForTests();
        try {
            const statuses = [];
            for (let i = 0; i < 3; i++) statuses.push((await verify('x', '123456')).status);
            expect(statuses).toEqual([401, 401, 429]);
        } finally {
            config.TWO_FACTOR.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 };
            resetRateLimitForTests();
        }
    });

    it('disable needs the password and a code; then the login gives the tokens again', async () => {
        await createUser('disable');
        const { secret, token } = await enable('disable');
        expect((await api().post('/auth/2fa/disable').set(bearer(token)).send({ code: codeAt(secret, 1) })).status).toBe(400);
        expect((await api().post('/auth/2fa/disable').set(bearer(token)).send({ password: 'Wrong#Pass9', code: codeAt(secret, 1) })).status).toBe(401);
        expect((await api().post('/auth/2fa/disable').set(bearer(token)).send({ password: PASSWORD, code: '000000' === codeAt(secret, 1) ? '111111' : '000000' })).status).toBe(401);
        const off = await api().post('/auth/2fa/disable').set(bearer(token)).send({ password: PASSWORD, code: codeAt(secret, 1) });
        expect(off.status).toBe(200);
        expect(mailsOf('disable', 'twoFactorDisabledEmail')).toHaveLength(1);
        expect((await api().post('/auth/2fa/disable').set(bearer(token)).send({ password: PASSWORD, code: codeAt(secret, 1) })).status).toBe(409);

        const again = await login('disable');
        expect(again.body.data.access_token).toEqual(expect.any(String));
        const row = await (await Database.getInstance()).getRepository(User).findOne({ where: { email: emailOf('disable') } });
        expect(row?.two_factor_secret).toBeNull();
        expect(await (await Database.getInstance()).getRepository(TwoFactorRecoveryCode).count({ where: { user_id: String(row!.id) } })).toBe(0);
    });

    it('a role in TWO_FACTOR.REQUIRED_ROLES must set it up before its first session, and cannot turn it off', async () => {
        await createUser('required');
        config.TWO_FACTOR.REQUIRED_ROLES = ['CUSTOMER'];
        try {
            const first = await login('required');
            expect(first.body.data).toEqual({ two_factor_setup_required: true, challenge: expect.any(String), expires_in: expect.any(Number) });
            const challenge = first.body.data.challenge;

            const enroll = await api().post('/auth/2fa/enroll').set('x-api-key', apiKey).send({ challenge });
            expect(enroll.status).toBe(200);
            const secret = base32Decode(enroll.body.data.secret);
            expect((await api().post('/auth/2fa/enroll/confirm').set('x-api-key', apiKey).send({ challenge, code: '12' })).status).toBe(400);
            const done = await api().post('/auth/2fa/enroll/confirm').set('x-api-key', apiKey).send({ challenge, code: codeAt(secret) });
            expect(done.status).toBe(200);
            expect(done.body.data).toEqual(expect.objectContaining({ access_token: expect.any(String), recovery_codes: expect.any(Array) }));
            // The enroll challenge was used
            expect((await api().post('/auth/2fa/enroll').set('x-api-key', apiKey).send({ challenge })).status).toBe(401);
            expect((await api().post('/auth/2fa/enroll').set('x-api-key', apiKey).send({})).status).toBe(400);

            const token = done.body.data.access_token;
            expect((await api().get('/auth/2fa/status').set(bearer(token))).body.data.required_by_role).toBe(true);
            const disable = await api().post('/auth/2fa/disable').set(bearer(token)).send({ password: PASSWORD, code: codeAt(secret, 1) });
            expect(disable.status).toBe(403);
            // From now on the login asks for the code
            expect((await login('required')).body.data.two_factor_required).toBe(true);
        } finally {
            config.TWO_FACTOR.REQUIRED_ROLES = [];
        }
    });

    it('without TWO_FACTOR.ENCRYPTION_KEY the setup says what to set (503)', async () => {
        await createUser('nokey');
        const token = (await login('nokey')).body.data.access_token;
        const key = config.TWO_FACTOR.ENCRYPTION_KEY;
        config.TWO_FACTOR.ENCRYPTION_KEY = '';
        try {
            const res = await api().post('/auth/2fa/setup').set(bearer(token));
            expect(res.status).toBe(503);
            expect(res.body.info).toMatch(/TWO_FACTOR\.ENCRYPTION_KEY/);
        } finally {
            config.TWO_FACTOR.ENCRYPTION_KEY = key;
        }
        expect((await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: '123456' })).status).toBe(409);
        expect((await api().post('/auth/2fa/setup')).status).toBe(401);
    });

    it('the audit has the 2FA changes and the failed codes; the secret is never in it', async () => {
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).findOne({ where: { email: emailOf('login') } });
        const rows = await ds.getRepository(AuditLog).find({ where: { entity_id: String(user!.id) } });
        expect(rows.map(row => row.action)).toEqual(expect.arrayContaining(['user.two_factor_enabled', 'user.login_failed', 'user.logged_in']));
        expect(rows.find(row => row.action === 'user.login_failed' && row.changes?.includes('wrong_two_factor_code'))).toBeDefined();
        expect(JSON.stringify(rows)).not.toContain(String(user!.two_factor_secret));
    });
});

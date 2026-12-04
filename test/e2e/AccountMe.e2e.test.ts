import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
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
    end to end: the account of the user itself. GET/PUT /me/profile (any JWT, only the fields of the
    profile; the email, the role and the status are never read) and POST /me/password (the current
    password, the policy, the lock, the other sessions end and this one goes on).
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const NEXT_PASSWORD = 'Brand#New2Pass';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: /me/profile and /me/password', () => {
    let app: Express;
    let sendEmail: jest.SpyInstance;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const withToken = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });

    async function login(who: string, password: string = PASSWORD) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password });
        return { status: res.status, access: res.body.data?.access_token as string, refresh: res.body.data?.refresh_token as string };
    }
    async function openSession(who: string, password: string = PASSWORD) {
        const pair = await login(who, password);
        expect(pair.status).toBe(200);
        return pair;
    }
    const rowOf = async (who: string) => (await Database.getInstance()).getRepository(User).findOneByOrFail({ id: ids[who] as any });

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ana', 'other', 'swap', 'locked', 'social']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, language: 'es',
            }));
            ids[who] = String(user.id);
        }
    });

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

    //*************************************** */
    //   Profile
    //*************************************** */
    describe('profile', () => {
        let token: string;
        beforeAll(async () => { token = (await openSession('ana')).access; });

        it('a client (no permission of the user module) reads its profile: the editable and the read only fields, never secrets', async () => {
            // The admin route of the same data is closed to it
            expect((await api().put('/user/edit').set(withToken(token)).send({ first_name: 'Nope' })).status).toBe(403);

            const res = await api().get('/me/profile').set(withToken(token));
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({
                id: ids.ana, first_name: 'Ana', last_name: 'Ejemplo ana', full_name: 'Ana Ejemplo ana', email: emailOf('ana'), user_name: null,
                phone_number: null, language: 'es', profile_picture_url: null, role: 'CUSTOMER', account_status: 'active', pending_email: null, email_status: 'ok', news_emails: true,
            });
            expect(JSON.stringify(res.body)).not.toMatch(/password|token|secret/i);
        });

        it('needs a JWT', async () => {
            expect((await api().get('/me/profile').set('x-api-key', apiKey)).status).toBe(400);
            expect((await api().get('/me/profile').set({ authorization: 'Bearer garbage', 'x-api-key': apiKey })).status).toBe(401);
            expect((await api().put('/me/profile').set({ authorization: 'Bearer garbage', 'x-api-key': apiKey }).send({ first_name: 'x' })).status).toBe(401);
        });

        it('PUT edits the fields of the profile and answers the profile after the change', async () => {
            const res = await api().put('/me/profile').set(withToken(token)).send({
                first_name: '  Bea ', last_name: 'Nueva', phone_number: '+506 5555 0000', language: 'en', profile_picture_url: 'https://example.com/avatars/bea.png',
            });
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual(expect.objectContaining({
                id: ids.ana, first_name: 'Bea', last_name: 'Nueva', full_name: 'Bea Nueva', phone_number: '+506 5555 0000', language: 'en',
                profile_picture_url: 'https://example.com/avatars/bea.png', email: emailOf('ana'), role: 'CUSTOMER',
            }));
            const again = await api().get('/me/profile').set(withToken(token));
            expect(again.body.data.first_name).toBe('Bea');
            expect(again.body.data.language).toBe('en');
            // Only some fields: the others stay; an empty text clears the optional ones
            const partial = await api().put('/me/profile').set(withToken(token)).send({ last_name: 'Otra', phone_number: '' });
            expect(partial.status).toBe(200);
            expect(partial.body.data).toEqual(expect.objectContaining({ first_name: 'Bea', last_name: 'Otra', phone_number: null, language: 'en' }));
        });

        it('the email, the role, the status, the id and the security fields are ignored; ?id= does not reach another account', async () => {
            const before = await rowOf('other');
            const res = await api().put(`/me/profile?id=${ids.other}`).set(withToken(token)).send({
                id: ids.other, first_name: 'Carla', email: emailOf('hijack'), role_code: 'ADMIN', account_status: 'closed', is_deleted: true,
                is_active_from_email: false, two_factor_enabled: true, password: 'Hack#Pass1xx', fail_login_number: 9, user_name: 'carla',
            });
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual(expect.objectContaining({ id: ids.ana, first_name: 'Carla', email: emailOf('ana'), role: 'CUSTOMER', account_status: 'active', user_name: null }));

            const mine = await rowOf('ana');
            expect(mine).toEqual(expect.objectContaining({ email: emailOf('ana'), role_code: 'CUSTOMER', account_status: 'active', is_deleted: false,
                is_active_from_email: true, two_factor_enabled: false, fail_login_number: 0, user_name: null }));
            // The same password still works
            expect((await login('ana')).status).toBe(200);
            const untouched = await rowOf('other');
            expect(untouched.first_name).toBe(before.first_name);
            expect(untouched.updated_date).toEqual(before.updated_date);
        });

        it('a body with none of the fields of the profile answers 400, so does an invalid field (with its name)', async () => {
            for (const body of [{}, { email: emailOf('x'), role_code: 'ADMIN' }]) {
                const none = await api().put('/me/profile').set(withToken(token)).send(body);
                expect(none.status).toBe(400);
                expect(none.body.info).toMatch(/at least one/i);
            }
            const cases: Array<[string, unknown]> = [
                ['first_name', ''], ['last_name', 12], ['language', 'not a language!!'], ['phone_number', 'x'.repeat(251)],
                ['profile_picture_url', 'javascript:alert(1)'],
            ];
            for (const [field, value] of cases) {
                const res = await api().put('/me/profile').set(withToken(token)).send({ first_name: 'Valid', [field]: value });
                expect([field, res.status, res.body.data.field]).toEqual([field, 400, field]);
                // The same field, in the list every error carries (stable code for the client)
                expect(res.body.data.errors.map((error: { field: string }) => error.field)).toContain(field);
            }
            // Nothing of the invalid bodies was saved (not even the valid field next to the invalid one)
            expect((await rowOf('ana')).first_name).toBe('Carla');
        });

        it('the edit is audited with the names of the fields, never their values', async () => {
            const rows = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'user.profile_updated', entity_id: ids.ana }, order: { id: 'ASC' } });
            expect(rows.length).toBeGreaterThanOrEqual(3);
            expect(rows[0].actor_id).toBe(ids.ana);
            expect(JSON.parse(String(rows[0].changes))).toEqual({ fields: ['first_name', 'last_name', 'phone_number', 'language', 'profile_picture_url'] });
            expect(JSON.stringify(rows.map(row => row.changes))).not.toContain('Bea');
        });
    });

    //*************************************** */
    //   Password
    //*************************************** */
    describe('password', () => {
        const change = (token: string, body: unknown) => api().post('/me/password').set(withToken(token)).send(body as any);

        it('needs a JWT and both passwords', async () => {
            const { access } = await openSession('swap');
            expect((await api().post('/me/password').set('x-api-key', apiKey).send({ current_password: PASSWORD, new_password: NEXT_PASSWORD })).status).toBe(400);
            expect((await api().post('/me/password').set({ authorization: 'Bearer garbage', 'x-api-key': apiKey }).send({})).status).toBe(401);
            for (const body of [{}, { current_password: PASSWORD }, { new_password: NEXT_PASSWORD }, { current_password: '', new_password: NEXT_PASSWORD }]) {
                expect((await change(access, body)).status).toBe(400);
            }
            expect((await rowOf('swap')).fail_login_number).toBe(0);
        });

        it('a wrong current password answers 400 without hints and counts as a failed attempt; the policy and the same password answer 400', async () => {
            const { access } = await openSession('swap');
            const wrong = await change(access, { current_password: 'Wrong#Pass1', new_password: NEXT_PASSWORD });
            expect(wrong.status).toBe(400);
            expect(wrong.body.info).toBe('The current password is not correct');
            expect(wrong.body.data).toEqual({ reason: 'current_password_wrong' });
            expect((await rowOf('swap')).fail_login_number).toBe(1);

            const weak = await change(access, { current_password: PASSWORD, new_password: 'short' });
            expect(weak.status).toBe(400);
            expect(weak.body.data).toEqual({ field: 'password', rules: expect.arrayContaining(['too_short']) });
            const personal = await change(access, { current_password: PASSWORD, new_password: `Ana#Ejemplo2pass` });
            expect(personal.body.data.rules).toContain('contains_personal_info');
            const same = await change(access, { current_password: PASSWORD, new_password: PASSWORD });
            expect(same.status).toBe(400);
            expect(same.body.info).toBe('The new password must be different from the current one');
            expect(same.body.data).toEqual({ reason: 'same_as_current' });
            // The policy is checked after the current password: a wrong one never learns the rules
            const both = await change(access, { current_password: 'Wrong#Pass1', new_password: 'short' });
            expect(both.body.info).toBe('The current password is not correct');
            expect(both.body.data).toEqual({ reason: 'current_password_wrong' });

            // Nothing changed: the old password still logs in
            expect((await login('swap')).status).toBe(200);
            expect(sendEmail).not.toHaveBeenCalledWith(expect.objectContaining({ toMail: emailOf('swap') }));
        });

        it('too many wrong current passwords lock the account like the login does (429; the login too)', async () => {
            const { access } = await openSession('locked');
            const max = Number(config.SERVER.FAIL_LOGIN_MAX_NUMBER);
            for (let i = 0; i < max; i++) {
                expect((await change(access, { current_password: 'Wrong#Pass1', new_password: NEXT_PASSWORD })).status).toBe(400);
            }
            // Locked: even the right password is refused now
            const locked = await change(access, { current_password: PASSWORD, new_password: NEXT_PASSWORD });
            expect(locked.status).toBe(429);
            expect(locked.headers['retry-after']).toMatch(/^\d+$/);
            expect(locked.body.data).toEqual({ reason: 'account_locked' });
            expect((await login('locked')).status).toBe(401);
            expect((await rowOf('locked')).locked_until).not.toBeNull();
        });

        it('a social account without a password cannot prove a current one (it uses the forgot password flow)', async () => {
            const { access } = await openSession('social');
            const ds = await Database.getInstance();
            await ds.getRepository(User).update({ id: ids.social as any }, { password: '', has_password: false });
            const res = await change(access, { current_password: PASSWORD, new_password: NEXT_PASSWORD });
            expect(res.status).toBe(400);
            expect(res.body.info).toBe('The current password is not correct');
        });

        it('changes the password: the other sessions end at once, this one goes on, an email tells the owner, the event is a security one', async () => {
            const here = await openSession('swap');
            const there = await openSession('swap');
            const third = await openSession('swap');
            // A link of "forgot password" sent before stops working
            const ds = await Database.getInstance();
            await ds.getRepository(User).update({ id: ids.swap as any }, { forgot_password_token: 'old-link-token' });
            sendEmail.mockClear();

            const res = await change(here.access, { current_password: PASSWORD, new_password: NEXT_PASSWORD });
            expect(res.status).toBe(200);
            expect(res.body.info).toBe('Your password was changed. Your other sessions were closed');
            expect(res.body.data).toBeNull();

            // The other sessions: their access tokens and their refresh tokens stop
            for (const closed of [there, third]) {
                expect((await api().get('/me/profile').set(withToken(closed.access))).status).toBe(401);
                expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: closed.refresh })).status).toBe(401);
            }
            // This one goes on, and so does its refresh token
            expect((await api().get('/me/profile').set(withToken(here.access))).status).toBe(200);
            expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: here.refresh })).status).toBe(200);

            // The password is the new one
            expect((await login('swap', PASSWORD)).status).toBe(401);
            expect((await login('swap', NEXT_PASSWORD)).status).toBe(200);
            const row = await rowOf('swap');
            expect(row.forgot_password_token).toBeNull();
            expect(row.fail_login_number).toBe(0);
            expect(row.password).not.toContain(NEXT_PASSWORD);

            // Every other open session of the user ended (the ones of the earlier tests too), by the user itself; this one is open
            const state = async (token: string) =>
                (await ds.query('SELECT ended_at, end_reason, ended_by FROM user_sessions WHERE id = ?', [(jsonwebtoken.decode(token) as any).sid]))[0];
            for (const closed of [there, third]) {
                expect(await state(closed.access)).toEqual(expect.objectContaining({ end_reason: 'password_changed', ended_by: ids.swap }));
            }
            expect((await state(here.access)).ended_at).toBeNull();
            const open = await ds.query('SELECT id FROM user_sessions WHERE user_id = ? AND ended_at IS NULL AND created_date >= ?', [ids.swap, startedAt]);
            // This session, and the ones the logins after the change opened (checked above)
            expect(open.map((row: any) => row.id)).toContain((jsonwebtoken.decode(here.access) as any).sid);

            // The email: to the owner, in its language, without the password
            const mails = sendEmail.mock.calls.map(call => call[0]).filter(mail => mail.toMail === emailOf('swap'));
            expect(mails).toHaveLength(1);
            expect(mails[0].subject).toBe('Tu contraseña cambió');
            expect(JSON.stringify(mails[0])).not.toContain(NEXT_PASSWORD);

            // The security event (always audited), with how it happened and no password
            const audit = await ds.getRepository(AuditLog).find({ where: { action: 'user.password_changed', entity_id: ids.swap } });
            expect(audit).toHaveLength(1);
            expect(JSON.parse(String(audit[0].changes))).toEqual({ via: 'change' });
            expect(audit[0].is_security).toBeTruthy();
        });

        it('the new password can be changed again with the same session (the counters of failed attempts are clear)', async () => {
            const { access } = await openSession('swap', NEXT_PASSWORD);
            const res = await change(access, { current_password: NEXT_PASSWORD, new_password: PASSWORD });
            expect(res.status).toBe(200);
            expect((await login('swap', PASSWORD)).status).toBe(200);
        });
    });
});

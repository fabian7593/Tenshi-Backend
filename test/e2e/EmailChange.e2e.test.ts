import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { sha256Hex } from '@TenshiJS/security/randomTokens';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: POST /me/email and the link GET /me/email/confirm/:token. The email changes only when the link of the
    NEW address is opened; the old address is told; every session ends; the link works once and expires.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: change of email with confirmation', () => {
    let app: Express;
    let sendEmail: jest.SpyInstance;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const login = (email: string, password: string = PASSWORD) => api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
    const ask = (token: string, body: unknown) => api().post('/me/email').set(bearer(token)).send(body as any);
    const rowOf = async (who: string) => (await Database.getInstance()).getRepository(User).findOneByOrFail({ id: ids[who] as any });
    const mailsTo = (email: string) => sendEmail.mock.calls.map(call => call[0]).filter(mail => mail.toMail === email);
    /** The token of the last link sent to [email] */
    const tokenSentTo = (email: string) => {
        // The button leads to the front end (EMAIL.LINKS, default /confirm-email/{token}); the front end calls GET /me/email/confirm/:token
        const last = mailsTo(email).filter(mail => /confirm-email\//.test(mail.message)).pop();
        return /confirm-email\/([A-Za-z0-9_-]+)/.exec(last?.message ?? '')?.[1] ?? '';
    };
    async function open(who: string, email: string = emailOf(who)) {
        const res = await login(email);
        expect(res.status).toBe(200);
        return res.body.data.access_token as string;
    }

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ana', 'other', 'late', 'race', 'twice', 'cancel']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, language: 'en',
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

    it('refuses what it must, with a stable data.reason', async () => {
        const token = await open('ana');
        expect((await api().post('/me/email').set('x-api-key', apiKey).send({})).status).toBe(401);
        expect((await ask(token, {})).status).toBe(400);
        expect((await ask(token, { new_email: emailOf('x') })).status).toBe(400);

        const wrong = await ask(token, { new_email: emailOf('fresh'), current_password: 'Wrong#Pass9' });
        expect(wrong.status).toBe(400);
        expect(wrong.body.data).toEqual({ reason: 'current_password_wrong' });
        expect((await rowOf('ana')).fail_login_number).toBe(1);

        const invalid = await ask(token, { new_email: 'not-an-email', current_password: PASSWORD });
        expect(invalid.status).toBe(400);
        expect(invalid.body.data).toEqual({ field: 'new_email', reason: 'invalid_email' });

        const same = await ask(token, { new_email: emailOf('ana').toUpperCase(), current_password: PASSWORD });
        expect(same.status).toBe(400);
        expect(same.body.data).toEqual({ reason: 'same_as_current_email' });

        const taken = await ask(token, { new_email: emailOf('other'), current_password: PASSWORD });
        expect(taken.status).toBe(409);
        expect(taken.body.data).toEqual({ reason: 'email_in_use' });
        expect((await rowOf('ana')).pending_email).toBeNull();
        expect(mailsTo(emailOf('other'))).toHaveLength(0);
    });

    it('asks, then the link changes the email, closes every session, tells the old address and works once', async () => {
        const phone = await open('ana');
        const laptop = await open('ana');
        const newEmail = emailOf('ana-new');

        const asked = await ask(phone, { new_email: newEmail, current_password: PASSWORD });
        expect(asked.status).toBe(200);
        expect(asked.body.data).toEqual({ pending_email: newEmail });

        // The email did not change; the old one still logs in; the profile shows what waits
        const row = await rowOf('ana');
        expect(row.email).toBe(emailOf('ana'));
        expect(row.pending_email).toBe(newEmail);
        expect((await api().get('/me/profile').set(bearer(phone))).body.data).toEqual(expect.objectContaining({ email: emailOf('ana'), pending_email: newEmail }));

        // The link goes to the NEW address, a notice to the OLD one (with the new address, never the link)
        const token = tokenSentTo(newEmail);
        expect(token.length).toBeGreaterThan(30);
        const notice = mailsTo(emailOf('ana')).pop();
        expect(notice.message).toContain(newEmail);
        expect(notice.message).not.toContain(token);
        // Only the hash of the token is stored
        expect(row.pending_email_token_hash).toBe(sha256Hex(token));
        expect(JSON.stringify(row)).not.toContain(token);
        expect(new Date(row.pending_email_expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);

        // A wrong token does nothing
        const wrong = await api().get('/me/email/confirm/not-the-token');
        expect(wrong.status).toBe(401);
        expect(wrong.body.data).toEqual({ reason: 'link_invalid' });

        // The link is public: no JWT and no API key
        const confirmed = await api().get(`/me/email/confirm/${token}`);
        expect(confirmed.status).toBe(200);
        expect(confirmed.body.info).toMatch(/email was changed/);
        const after = await rowOf('ana');
        expect(after.email).toBe(newEmail);
        expect(after.pending_email).toBeNull();
        expect(after.pending_email_token_hash).toBeNull();
        expect(after.pending_email_expires_at).toBeNull();
        expect(after.forgot_password_token).toBeNull();

        // Every session ended (the link has no session to keep)
        for (const old of [phone, laptop]) {
            expect((await api().get('/me/profile').set(bearer(old))).status).toBe(401);
        }
        const ds = await Database.getInstance();
        const ended = await ds.query('SELECT end_reason FROM user_sessions WHERE user_id = ? AND ended_at IS NOT NULL', [ids.ana]);
        expect(ended.length).toBeGreaterThanOrEqual(2);
        expect(ended.every((session: any) => session.end_reason === 'email_changed')).toBe(true);
        expect((await login(emailOf('ana'))).status).toBe(401);
        expect((await login(newEmail)).status).toBe(200);

        // The old address is told it changed
        expect(mailsTo(emailOf('ana')).pop().message).toContain(newEmail);
        // The link works once
        expect((await api().get(`/me/email/confirm/${token}`)).status).toBe(401);
        // A security event
        const audit = await ds.getRepository(AuditLog).find({ where: { action: 'user.email_changed', entity_id: ids.ana } });
        expect(audit).toHaveLength(1);
        expect(audit[0].is_security).toBeTruthy();
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'user.email_change_requested', entity_id: ids.ana } })).toBe(1);
    });

    it('a link that expired does not work', async () => {
        const token = await open('late');
        expect((await ask(token, { new_email: emailOf('late-new'), current_password: PASSWORD })).status).toBe(200);
        const link = tokenSentTo(emailOf('late-new'));
        const ds = await Database.getInstance();
        await ds.getRepository(User).update({ id: ids.late as any }, { pending_email_expires_at: new Date(Date.now() - 1000) });
        // An expired address is not shown as pending either
        expect((await api().get('/me/profile').set(bearer(token))).body.data.pending_email).toBeNull();
        expect((await api().get(`/me/email/confirm/${link}`)).status).toBe(401);
        expect((await rowOf('late')).email).toBe(emailOf('late'));
    });

    it('an address taken between the request and the link answers 409 and the change is dropped', async () => {
        const token = await open('race');
        expect((await ask(token, { new_email: emailOf('race-new'), current_password: PASSWORD })).status).toBe(200);
        const link = tokenSentTo(emailOf('race-new'));
        const ds = await Database.getInstance();
        await ds.getRepository(User).update({ id: ids.other as any }, { email: emailOf('race-new') });
        const res = await api().get(`/me/email/confirm/${link}`);
        expect(res.status).toBe(409);
        expect(res.body.data).toEqual({ reason: 'email_in_use' });
        const row = await rowOf('race');
        expect(row.email).toBe(emailOf('race'));
        expect(row.pending_email).toBeNull();
        await ds.getRepository(User).update({ id: ids.other as any }, { email: emailOf('other') });
    });

    it('DELETE /me/email cancels the pending change: the address and its link are gone', async () => {
        const token = await open('cancel');
        // Nothing pending: the same 200 (and nothing to clear)
        const nothing = await api().delete('/me/email').set(bearer(token));
        expect(nothing.status).toBe(200);
        expect(nothing.body.data).toEqual({ pending_email: null });
        // It needs a JWT
        expect((await api().delete('/me/email').set('x-api-key', apiKey)).status).toBe(401);

        expect((await ask(token, { new_email: emailOf('cancel-new'), current_password: PASSWORD })).status).toBe(200);
        const link = tokenSentTo(emailOf('cancel-new'));
        expect((await rowOf('cancel')).pending_email).toBe(emailOf('cancel-new'));

        const canceled = await api().delete('/me/email').set(bearer(token));
        expect(canceled.status).toBe(200);
        expect(canceled.body.info).toMatch(/canceled/);
        const row = await rowOf('cancel');
        expect(row.pending_email).toBeNull();
        expect(row.pending_email_token_hash).toBeNull();
        expect(row.pending_email_expires_at).toBeNull();
        expect((await api().get(`/me/email/confirm/${link}`)).status).toBe(401);
        expect((await rowOf('cancel')).email).toBe(emailOf('cancel'));
    });

    it('a second request replaces the first: only the last link works', async () => {
        const token = await open('twice');
        expect((await ask(token, { new_email: emailOf('twice-1'), current_password: PASSWORD })).status).toBe(200);
        const first = tokenSentTo(emailOf('twice-1'));
        expect((await ask(token, { new_email: emailOf('twice-2'), current_password: PASSWORD })).status).toBe(200);
        const second = tokenSentTo(emailOf('twice-2'));
        expect((await api().get(`/me/email/confirm/${first}`)).status).toBe(401);
        expect((await api().get(`/me/email/confirm/${second}`)).status).toBe(200);
        expect((await rowOf('twice')).email).toBe(emailOf('twice-2'));
    });
});

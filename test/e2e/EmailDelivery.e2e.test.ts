import request from 'supertest';
import { createHmac } from 'crypto';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { emailMetrics } from '@TenshiJS/services/EmailServices/EmailDelivery';
import { unsubscribeToken } from '@TenshiJS/services/EmailServices/Unsubscribe';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { UserEmailService } from '@TenshiJS/builtin/email/services/UserEmailService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: the delivery state of the emails. EmailService does not send what the state of the address does not allow
    (and counts it), the emails of news carry the one-click unsubscribe, the link unsubscribes and subscribes again, the switch
    of the profile does the same, and the webhook of Resend (signed here with Svix, no network) marks bounces and complaints.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const KEY = Buffer.from('a-test-signing-key-of-32-bytes!!');

describeWithDb('e2e: delivery state, news, unsubscribe and webhooks', () => {
    let app: Express;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const sent: IEmailOptions[] = [];
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const statusOf = async (who: string) => (await (await Database.getInstance()).getRepository(User).findOneByOrFail({ id: ids[who] as any })).email_status;
    const setStatus = async (who: string, status: string) => (await Database.getInstance()).getRepository(User).update({ id: ids[who] as any }, { email_status: status as any });
    const sentTo = (who: string) => sent.filter(mail => mail.toMail === emailOf(who));
    const originalSecret = config.EMAIL.RESEND_WEBHOOK_SECRET;

    function webhook(body: unknown, options: { secret?: Buffer; at?: Date; provider?: string } = {}) {
        const text = JSON.stringify(body);
        const id = `msg_${Math.random().toString(36).slice(2)}`;
        const timestamp = String(Math.floor((options.at ?? new Date()).getTime() / 1000));
        const signature = createHmac('sha256', options.secret ?? KEY).update(`${id}.${timestamp}.${text}`).digest('base64');
        // The route has no JWT and no API key: the signature is the proof
        return api().post(`/email/webhooks/${options.provider ?? 'resend'}`).set('content-type', 'application/json')
            .set({ 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` }).send(text);
    }

    beforeAll(async () => {
        app = await createApp();
        EmailService.useTransporter({ name: 'capture', sendMail: async (options: IEmailOptions) => { sent.push(options); return true; } });
        const ds = await Database.getInstance();
        for (const who of ['ok', 'unsub', 'bounced', 'complained', 'link', 'hook', 'hook2', 'switch', 'blocked']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, language: who === 'link' ? 'es' : 'en',
            }));
            ids[who] = String(user.id);
        }
        await setStatus('unsub', 'unsubscribed');
        await setStatus('bounced', 'bounced');
        await setStatus('complained', 'complained');
        await setStatus('blocked', 'bounced');
        config.EMAIL.RESEND_WEBHOOK_SECRET = `whsec_${KEY.toString('base64')}`;
    });

    afterAll(async () => {
        config.EMAIL.RESEND_WEBHOOK_SECRET = originalSecret;
        EmailService.resetInstance();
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

    describe('EmailService checks the state before it sends', () => {
        it('transactional goes to everybody but a bounced address; news only to an ok one; the rest is counted', async () => {
            emailMetrics.reset();
            const service = EmailService.getInstance();
            const mail = (who: string, category?: 'news' | 'transactional'): IEmailOptions => ({ toMail: emailOf(who), subject: `${category ?? 'default'}-${who}`, message: '<p>x</p>', category });
            const expected: Array<[string, 'news' | 'transactional' | undefined, boolean]> = [
                ['ok', undefined, true], ['ok', 'news', true], ['ok', 'transactional', true],
                ['unsub', undefined, true], ['unsub', 'news', false],
                ['complained', 'transactional', true], ['complained', 'news', false],
                ['bounced', undefined, false], ['bounced', 'transactional', false], ['bounced', 'news', false],
            ];
            for (const [who, category, delivered] of expected) {
                expect(await service.sendEmail(mail(who, category))).toBe(delivered);
            }
            expect(sentTo('ok')).toHaveLength(3);
            expect(sentTo('bounced')).toHaveLength(0);
            expect(sentTo('unsub').map(m => m.subject)).toEqual(['default-unsub']);
            // An address that is not an account is not suppressed
            expect(await service.sendEmail({ toMail: `${run}-nobody@example.com`, subject: 'x', message: 'x', category: 'news' })).toBe(true);

            const metrics = EmailService.metrics();
            expect(metrics.suppressed).toBe(5);
            expect(metrics.suppressedByReason).toEqual({ unsubscribed: 1, complained: 1, bounced: 3 });
            expect(metrics.suppressedByCategory).toEqual({ news: 3, transactional: 2 });
            expect(metrics.sent).toBe(6);
        });

        it('a message to many users is news: it skips who unsubscribed and carries the one-click headers', async () => {
            sent.length = 0;
            const users = new UserEmailService();
            const result = await users.sendToMatching(false, { where: { email: Like(`${run}-%`), account_status: 'active' } }, { subject: 'Hello', body: 'News' });
            expect(result.recipients).toBe(9);
            // ok, link, hook, hook2, switch are "ok"; the others do not receive news
            expect(result.sent).toBe(5);
            const mail = sentTo('ok')[0];
            expect(mail.category).toBe('news');
            expect(mail.headers?.['List-Unsubscribe']).toContain(`/email/unsubscribe/${unsubscribeToken(ids.ok)}`);
            expect(mail.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
            expect(sentTo('unsub')).toHaveLength(0);
            expect(sentTo('complained')).toHaveLength(0);
            expect(sentTo('bounced')).toHaveLength(0);
        });

        it('an email of the queue that is suppressed is a final answer, not a failure to retry', async () => {
            const handlers: Record<string, (payload: any) => Promise<void>> = {};
            EmailService.registerQueueHandler({ register: (type, handler) => { handlers[type] = handler as any; } });
            await expect(handlers['email.send']({ toMail: emailOf('bounced'), subject: 'q', message: 'q', category: 'news', attachments: [] })).resolves.toBeUndefined();
            await expect(handlers['email.send']({ toMail: emailOf('ok'), subject: 'q2', message: 'q', attachments: [] })).resolves.toBeUndefined();
            expect(sentTo('ok').some(m => m.subject === 'q2')).toBe(true);
            EmailService.useTransporter({ name: 'failing', sendMail: async () => false });
            await expect(handlers['email.send']({ toMail: emailOf('ok'), subject: 'q3', message: 'q', attachments: [] })).rejects.toThrow('did not send');
            EmailService.useTransporter({ name: 'capture', sendMail: async (options: IEmailOptions) => { sent.push(options); return true; } });
        });
    });

    describe('the link of unsubscribe (RFC 8058)', () => {
        const token = () => unsubscribeToken(ids.link);

        it('GET shows the page of the state and changes nothing (a scanner that opens the link unsubscribes nobody)', async () => {
            const page = await api().get(`/email/unsubscribe/${token()}`);
            expect(page.status).toBe(200);
            expect(page.headers['content-type']).toMatch(/text\/html/);
            expect(page.text).toContain('lang="es"');
            expect(page.text).toContain(`action="/email/unsubscribe/${token()}"`);
            expect(page.text).not.toContain(emailOf('link'));
            expect(await statusOf('link')).toBe('ok');

            const json = await api().get(`/email/unsubscribe/${token()}`).set('accept', 'application/json');
            expect(json.status).toBe(200);
            expect(json.body.data).toEqual({ email_status: 'ok', subscribed: true, language: 'es' });
        });

        it('POST (what the mail client sends: List-Unsubscribe=One-Click) unsubscribes at once, with no JWT and no API key', async () => {
            const res = await api().post(`/email/unsubscribe/${token()}`).type('form').send('List-Unsubscribe=One-Click');
            expect(res.status).toBe(200);
            expect(res.headers['content-type']).toMatch(/text\/html/);
            expect(res.text).toContain('action="/email/resubscribe/');
            expect(await statusOf('link')).toBe('unsubscribed');
            // The audit knows (not a security event)
            const audit = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'user.email_status_changed', entity_id: ids.link } });
            expect(audit).toHaveLength(1);
            expect(audit[0].is_security).toBeFalsy();
            expect(JSON.stringify(audit[0].changes)).toContain('unsubscribe');
        });

        it('the same click twice changes nothing more; JSON clients get JSON; subscribe again works', async () => {
            const again = await api().post(`/email/unsubscribe/${token()}`).set('accept', 'application/json').send({});
            expect(again.status).toBe(200);
            expect(again.body.data).toEqual({ email_status: 'unsubscribed', subscribed: false, language: 'es' });
            const back = await api().post(`/email/resubscribe/${token()}`).set('accept', 'application/json').send({});
            expect(back.body.data).toEqual({ email_status: 'ok', subscribed: true, language: 'es' });
            expect(await statusOf('link')).toBe('ok');
            const twice = await api().post(`/email/resubscribe/${token()}`).set('accept', 'application/json').send({});
            expect(twice.body.data.email_status).toBe('ok');
        });

        it('a link cannot undo what the provider said (bounced, complained) nor unsubscribe it again', async () => {
            for (const who of ['bounced', 'complained']) {
                const link = unsubscribeToken(ids[who]);
                const page = await api().get(`/email/unsubscribe/${link}`);
                expect(page.text).not.toContain('<form');
                expect((await api().post(`/email/unsubscribe/${link}`).set('accept', 'application/json').send({})).body.data.email_status).toBe(who);
                expect((await api().post(`/email/resubscribe/${link}`).set('accept', 'application/json').send({})).body.data.email_status).toBe(who);
                expect(await statusOf(who)).toBe(who);
            }
        });

        it('a link that is not ours answers 401 (a page, or JSON with data.reason)', async () => {
            const [, signature] = token().split('.');
            const forged = `${Buffer.from(ids.ok).toString('base64url')}.${signature}`;
            const page = await api().post(`/email/unsubscribe/${forged}`);
            expect(page.status).toBe(401);
            expect(page.text).toContain('not valid');
            const json = await api().post(`/email/unsubscribe/${forged}`).set('accept', 'application/json').send({});
            expect(json.status).toBe(401);
            expect(json.body.data).toEqual({ reason: 'link_invalid' });
            expect((await api().get('/email/unsubscribe/garbage').set('accept', 'application/json')).status).toBe(401);
            expect(await statusOf('ok')).toBe('ok');
        });
    });

    describe('the switch of the profile (news_emails)', () => {
        let access: string;
        beforeAll(async () => {
            const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('switch'), password: PASSWORD });
            access = res.body.data.access_token;
        });

        it('GET shows it, PUT turns it off and on, and the state follows', async () => {
            const profile = await api().get('/me/profile').set(bearer(access));
            expect(profile.body.data).toEqual(expect.objectContaining({ email_status: 'ok', news_emails: true }));
            const off = await api().put('/me/profile').set(bearer(access)).send({ news_emails: false });
            expect(off.status).toBe(200);
            expect(off.body.data).toEqual(expect.objectContaining({ email_status: 'unsubscribed', news_emails: false }));
            expect(await statusOf('switch')).toBe('unsubscribed');
            // Off again: nothing changes
            expect((await api().put('/me/profile').set(bearer(access)).send({ news_emails: false })).body.data.news_emails).toBe(false);
            const on = await api().put('/me/profile').set(bearer(access)).send({ news_emails: true, first_name: 'Bea' });
            expect(on.body.data).toEqual(expect.objectContaining({ email_status: 'ok', news_emails: true, first_name: 'Bea' }));
            expect((await api().put('/me/profile').set(bearer(access)).send({ news_emails: true })).body.data.news_emails).toBe(true);
        });

        it('only a boolean; on an address that bounced it cannot be turned on', async () => {
            const bad = await api().put('/me/profile').set(bearer(access)).send({ news_emails: 'yes' });
            expect(bad.status).toBe(400);
            expect(bad.body.data).toEqual({ field: 'news_emails', errors: [{ field: 'news_emails', code: 'invalid' }] });

            await setStatus('switch', 'bounced');
            const refused = await api().put('/me/profile').set(bearer(access)).send({ news_emails: true });
            expect(refused.status).toBe(409);
            expect(refused.body.data).toEqual({ reason: 'email_undeliverable' });
            // Turning it off on a bounced address is already the case: nothing changes
            expect((await api().put('/me/profile').set(bearer(access)).send({ news_emails: false })).body.data.email_status).toBe('bounced');
            await setStatus('switch', 'ok');
        });
    });

    describe('POST /email/webhooks/resend (signed with Svix)', () => {
        it('a hard bounce marks the address "bounced" and a complaint "complained"; the audit has them', async () => {
            const bounce = await webhook({ type: 'email.bounced', data: { to: [emailOf('hook')], bounce: { type: 'Permanent' } } });
            expect(bounce.status).toBe(200);
            expect(bounce.body.data).toEqual({ events: 1, updated: 1 });
            expect(await statusOf('hook')).toBe('bounced');
            const complaint = await webhook({ type: 'email.complained', data: { to: [emailOf('hook2'), `${run}-nobody@example.com`] } });
            expect(complaint.body.data).toEqual({ events: 2, updated: 1 });
            expect(await statusOf('hook2')).toBe('complained');
            const audit = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'user.email_status_changed', entity_id: ids.hook } });
            expect(JSON.stringify(audit[0].changes)).toContain('webhook');
        });

        it('what is not a hard bounce changes nothing, and a complaint is never lowered to a bounce', async () => {
            expect((await webhook({ type: 'email.bounced', data: { to: [emailOf('ok')], bounce: { type: 'Transient' } } })).body.data).toEqual({ events: 0, updated: 0 });
            expect((await webhook({ type: 'email.delivered', data: { to: [emailOf('ok')] } })).body.data).toEqual({ events: 0, updated: 0 });
            expect(await statusOf('ok')).toBe('ok');
            const lowered = await webhook({ type: 'email.bounced', data: { to: [emailOf('hook2')], bounce: { type: 'Permanent' } } });
            expect(lowered.body.data).toEqual({ events: 1, updated: 0 });
            expect(await statusOf('hook2')).toBe('complained');
        });

        it('refuses a wrong signature, an old request and a body that is not JSON; the state does not change', async () => {
            const body = { type: 'email.complained', data: { to: [emailOf('ok')] } };
            const wrong = await webhook(body, { secret: Buffer.from('another-signing-key-of-32-bytes!') });
            expect(wrong.status).toBe(401);
            expect(wrong.body.data).toEqual({ reason: 'invalid_signature' });
            expect((await webhook(body, { at: new Date(Date.now() - 3600_000) })).status).toBe(401);
            expect((await api().post('/email/webhooks/resend').set('content-type', 'application/json').send(JSON.stringify(body))).status).toBe(401);
            expect(await statusOf('ok')).toBe('ok');

            const text = 'not json';
            const id = 'msg_x'; const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', KEY).update(`${id}.${timestamp}.${text}`).digest('base64');
            const invalid = await api().post('/email/webhooks/resend').set('content-type', 'application/json')
                .set({ 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` }).send(text);
            expect(invalid.status).toBe(400);
            expect(invalid.body.data).toEqual({ reason: 'invalid_body' });
        });

        it('an unknown provider is 404 and a provider without its secret is 503', async () => {
            expect((await webhook({}, { provider: 'nobody' })).status).toBe(404);
            config.EMAIL.RESEND_WEBHOOK_SECRET = '';
            try {
                expect((await webhook({ type: 'email.complained', data: { to: [emailOf('ok')] } })).status).toBe(503);
            } finally {
                config.EMAIL.RESEND_WEBHOOK_SECRET = `whsec_${KEY.toString('base64')}`;
            }
            expect(await statusOf('ok')).toBe('ok');
        });
    });

    it('turning the email of a bounced account does not reach it: a bounced address gets no reset link either', async () => {
        sent.length = 0;
        const res = await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('blocked') });
        // The answer is the same as for any account; nothing was sent to an address that bounced
        expect(res.status).toBe(200);
        expect(sentTo('blocked')).toHaveLength(0);
        const ok = await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('ok') });
        expect(ok.status).toBe(200);
        expect(sentTo('ok')).toHaveLength(1);
    });
});

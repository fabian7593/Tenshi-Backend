import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { createApp } from '@TenshiJS/app/App';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import { noticeUsers } from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.2.1, choosing which notices to receive, end to end (single mode): each person sees only the topics that may reach them, what they turn
    off is respected, and what is about money never leaves the bell. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: each person chooses the notices they receive (3.2.1)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string, language = 'en') => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey, 'accept-language': language });
    const sent: IEmailOptions[] = [];
    const roles: Record<string, string> = { person: config.ROLES.CLIENT_ROLE, boss: config.SERVER.SUPER_ADMIN_ROLE };
    const topics = async (who: string, language = 'en') => (await api().get('/me/notices').set(as(who, language))).body.data.topics as Array<Record<string, any>>;
    const choose = (who: string, body: unknown) => api().put('/me/notices').set(as(who)).send({ topics: body });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of Object.keys(roles)) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: roles[who], account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        for (const id of Object.values(ids)) {
            await ds.query('DELETE FROM user_notifications WHERE user_receive = ?', [id]);
            await ds.query('DELETE FROM user_preferences WHERE user_id = ?', [id]);
            await ds.query('DELETE FROM user_sessions WHERE user_id = ?', [id]);
        }
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('2.2: without the module preferences the notices are still sent, and there is nothing to choose', async () => {
        const isActive = moduleRegistry.isActive.bind(moduleRegistry);
        const off = jest.spyOn(moduleRegistry, 'isActive').mockImplementation(name => name !== 'preferences' && isActive(name));
        try {
            const before = sent.length;
            const links = { billing: '', plans: '', companies: '', brand: '', reviewPayment: '', credits: '', conversation: '' };
            const plan = noticePreviews(links as never).map(preview => preview.notice).find(notice => notice.code === 'SUBSCRIPTION_ACTIVATED')!;
            expect(await noticeUsers([ids.person], plan)).toBe(1);
            expect(sent.length).toBe(before + 1);
            const mine = await topics('person');
            expect(mine.length).toBeGreaterThan(0);
            expect(mine.flatMap(topic => [topic.email, topic.in_app]).filter(Boolean).every(channel => channel.on && channel.fixed)).toBe(true);
            const refused = await choose('person', { payments: { email: false } });
            expect(refused.status).toBe(400);
            expect(JSON.stringify(refused.body)).toContain('module preferences');
        } finally { off.mockRestore(); }
    });

    it('shows each person only what may reach them, in their language', async () => {
        const person = await topics('person', 'es');
        expect(person.map(topic => topic.key)).toEqual(expect.arrayContaining(['security', 'payments', 'plan', 'messages']));
        expect(person.map(topic => topic.key)).not.toEqual(expect.arrayContaining(['platform_payments']));
        expect(person.find(topic => topic.key === 'companies')).toBeUndefined();
        expect(person.find(topic => topic.key === 'payments')).toMatchObject({ name: 'Pagos', email: { on: true, fixed: false }, in_app: { on: true, fixed: true } });
        expect(person.find(topic => topic.key === 'security')).toMatchObject({ email: { on: true, fixed: true }, in_app: null });

        const boss = (await topics('boss')).map(topic => topic.key);
        expect(boss).toContain('platform_payments');
        expect(boss).not.toContain('payments');
    });

    it('respects what a person turned off: the email of the payments stops and the bell stays', async () => {
        const res = await choose('person', { payments: { email: false } });
        expect(res.status).toBe(200);
        expect(res.body.data.topics.find((topic: any) => topic.key === 'payments')).toMatchObject({ email: { on: false }, in_app: { on: true } });

        const links = { billing: '', plans: '', companies: '', brand: '', reviewPayment: '', credits: '', conversation: '' };
        const failed = noticePreviews(links as never).map(preview => preview.notice).find(notice => notice.code === 'SUBSCRIPTION_PAYMENT_FAILED')!;
        const plan = noticePreviews(links as never).map(preview => preview.notice).find(notice => notice.code === 'SUBSCRIPTION_ACTIVATED')!;
        sent.length = 0;
        expect(await noticeUsers([ids.person], failed)).toBe(1);
        expect(sent).toHaveLength(0);
        expect(await noticeUsers([ids.person], plan)).toBe(1);
        expect(sent.map(email => email.toMail)).toEqual([emailOf('person')]);
    });

    it('lets a person turn off all the messages, and nothing else changes', async () => {
        expect((await choose('person', { messages: { email: false, in_app: false } })).status).toBe(200);
        const now = await topics('person');
        expect(now.find(topic => topic.key === 'messages')).toMatchObject({ email: { on: false }, in_app: { on: false } });
        expect(now.find(topic => topic.key === 'plan')).toMatchObject({ email: { on: true }, in_app: { on: true } });
    });

    it('the screen wins over what was said code by code before', async () => {
        await api().put('/me/preferences').set(as('person')).send({ notification_channels: { SUBSCRIPTION_CHANGED: ['in_app'], WELCOME: ['in_app'] } });
        expect((await choose('person', { plan: { email: true } })).status).toBe(200);
        const stored = (await api().get('/me/preferences').set(as('person'))).body.data.preferences.notification_channels;
        expect(stored).toEqual({ WELCOME: ['in_app'], 'topic.plan': ['email', 'in_app'] });
    });

    it.each([
        ['a channel nobody can turn off', { payments: { in_app: false } }],
        ['the emails of security', { security: { email: false } }],
        ['a topic of the platform', { platform_payments: { email: false } }],
        ['a channel the topic does not use', { security: { in_app: true } }],
        ['a value that is not true or false', { payments: { email: 'no' } }],
        ['nothing', {}],
    ])('refuses %s', async (_what, body) => {
        expect((await choose('person', body)).status).toBe(400);
    });
});

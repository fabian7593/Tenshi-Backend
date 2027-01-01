import request from 'supertest';
import { createHmac } from 'crypto';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { unsubscribeToken } from '@TenshiJS/services/EmailServices/Unsubscribe';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { Consent } from '@TenshiJS/entity/Consent';
import { User } from '@TenshiJS/entity/User';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { requiredConsents } from '../support/consents';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: the newsletter (EMAIL.NEWSLETTER.ENABLED). The box of the sign-up gives the consent or leaves the account without news;
    an account nobody asked (a social login, or one from before) gets none and GET /me/context says so, once; the switch of the
    profile, the page of privacy, the link of an email and a complaint always leave the same state; and an email of news goes out only to
    who said yes. With the setting off everything is as before.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const KEY = Buffer.from('a-test-signing-key-of-32-bytes!!');

describeWithDb('e2e: the newsletter, only for who says yes', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const sent: IEmailOptions[] = [];
    const before = { newsletter: config.EMAIL.NEWSLETTER, consent: config.EMAIL.ANNOUNCEMENT_CONSENT, secret: config.EMAIL.RESEND_WEBHOOK_SECRET };
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const users = async () => (await Database.getInstance()).getRepository(User);
    const consents = async () => (await Database.getInstance()).getRepository(Consent);
    const accountOf = async (who: string) => (await users()).findOneByOrFail({ email: emailOf(who) });
    const loginOf = async (email: string, password: string) =>
        (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;

    /** What every place says about [who]: the profile, the consent that is given, the state of the address, the context and the link. */
    async function everyPlace(who: string) {
        const user = await accountOf(who);
        const given = await (await consents()).find({ where: { user_id: String(user.id), type: 'marketing' } });
        const link = (await api().get(`/email/unsubscribe/${unsubscribeToken(String(user.id))}`).set('accept', 'application/json')).body.data;
        return {
            profile: (await api().get('/me/profile').set(as(who))).body.data.news_emails,
            consent: given.some(row => row.revoked_at === null),
            address: user.email_status,
            context: (await api().get('/me/context').set(as(who))).body.data.newsletter,
            link: link.subscribed,
        };
    }
    const YES = { profile: true, consent: true, address: 'ok', context: { subscribed: true, answered: true }, link: true };
    const NO = { profile: false, consent: false, address: 'unsubscribed', context: { subscribed: false, answered: true }, link: false };

    /** POST /auth/register with [extra]; the account is confirmed and logged in. */
    async function register(who: string, extra: object = {}) {
        const res = await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'Ana', last_name: who, email: emailOf(who), password: PASSWORD, consents: requiredConsents(), ...extra });
        if (res.status !== 200) return res;
        await (await users()).update({ email: emailOf(who) }, { account_status: 'active' as any, is_active_from_email: true });
        tokens[who] = await loginOf(emailOf(who), PASSWORD);
        return res;
    }

    /** An account nobody asked: as a social login, or a version from before, leaves it. */
    async function unasked(who: string) {
        await (await users()).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD), role_code: config.ROLES.CLIENT_ROLE,
            account_status: 'active', is_active_from_email: true, language: 'en',
        }));
        tokens[who] = await loginOf(emailOf(who), PASSWORD);
    }

    /** Whether an email of news reaches [who]. */
    async function getsNews(who: string): Promise<boolean> {
        sent.length = 0;
        const accepted = await EmailService.getInstance().sendNow({ toMail: emailOf(who), subject: 'News', message: 'x', attachments: [], category: 'news' });
        expect(accepted).toBe(sent.length === 1);
        return accepted;
    }

    beforeAll(async () => {
        config.EMAIL.NEWSLETTER = { ENABLED: true, CONSENT_VERSION: '2026-12' };
        config.EMAIL.ANNOUNCEMENT_CONSENT = '';
        config.EMAIL.RESEND_WEBHOOK_SECRET = `whsec_${KEY.toString('base64')}`;
        resetCapabilitiesCacheForTests();
        app = await createApp();
        EmailService.useTransporter({ name: 'capture', sendMail: async (options: IEmailOptions) => { sent.push(options); return true; } });
        tokens.admin = await loginOf(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
    });

    afterAll(async () => {
        config.EMAIL.NEWSLETTER = before.newsletter;
        config.EMAIL.ANNOUNCEMENT_CONSENT = before.consent;
        config.EMAIL.RESEND_WEBHOOK_SECRET = before.secret;
        resetCapabilitiesCacheForTests();
        const ids = (await (await users()).find({ where: { email: Like(`${run}-%`) } })).map(user => String(user.id));
        const ds = await Database.getInstance();
        if (ids.length > 0) {
            await ds.query('DELETE FROM consents WHERE user_id IN (?)', [ids]);
            await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [ids]);
        }
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        EmailService.resetInstance();
        resetRateLimitForTests();
        await Database.closeConnection();
    });

    it('the sign-up knows it has to show the box', async () => {
        expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.newsletter).toBe(true);
    });

    it('the box ticked subscribes, with the version of the server as the proof', async () => {
        expect((await register('yes', { news_emails: true })).status).toBe(200);
        expect(await everyPlace('yes')).toEqual(YES);
        const row = await (await consents()).findOneByOrFail({ user_id: String((await accountOf('yes')).id), type: 'marketing' });
        expect(row.version).toBe('2026-12');
        expect(await getsNews('yes')).toBe(true);
    });

    it('the box left alone subscribes nobody, and nobody asks again', async () => {
        expect((await register('no', { news_emails: false })).status).toBe(200);
        expect(await everyPlace('no')).toEqual(NO);
        expect(await getsNews('no')).toBe(false);
    });

    it('a value that is not true or false is refused and creates nothing', async () => {
        const res = await register('odd', { news_emails: 'yes' });
        expect(res.status).toBe(400);
        expect(res.body.data.field).toBe('news_emails');
        expect(await (await users()).countBy({ email: emailOf('odd') })).toBe(0);
    });

    it('an account nobody asked gets no news, and the context says to ask it; its answer is for good', async () => {
        await unasked('google');
        expect(await everyPlace('google')).toEqual({ profile: false, consent: false, address: 'ok', context: { subscribed: false, answered: false }, link: false });
        expect(await getsNews('google')).toBe(false);
        // "No, thanks" is an answer too
        expect((await api().put('/me/profile').set(as('google')).send({ news_emails: false })).body.data.news_emails).toBe(false);
        expect(await everyPlace('google')).toEqual(NO);
        expect((await api().put('/me/profile').set(as('google')).send({ news_emails: true })).body.data.news_emails).toBe(true);
        expect(await everyPlace('google')).toEqual(YES);
    });

    it('the switch, the page of privacy and the link of an email leave the same state', async () => {
        await register('same', { news_emails: true });
        const link = `/${unsubscribeToken(String((await accountOf('same')).id))}`;
        const steps: Array<[string, () => request.Test, object]> = [
            ['the one click of the mail client', () => api().post(`/email/unsubscribe${link}`).send('List-Unsubscribe=One-Click'), NO],
            ['subscribe again from the link', () => api().post(`/email/resubscribe${link}`), YES],
            ['the switch of the profile', () => api().put('/me/profile').set(as('same')).send({ news_emails: false }), NO],
            ['the consent given on the page of privacy', () => api().post('/privacy/consents').set(as('same')).send({ type: 'marketing', version: '2026-12' }), YES],
            ['the consent taken back there', () => api().delete('/privacy/consents/marketing').set(as('same')), NO],
            ['the consent given with others', () => api().post('/privacy/consents/batch').set(as('same')).send({ consents: [...requiredConsents(), { type: 'marketing', version: '2026-12' }] }), YES],
        ];
        for (const [name, step, expected] of steps) {
            const res = await step();
            expect([name, res.status]).toEqual([name, 200]);
            expect([name, await everyPlace('same')]).toEqual([name, expected]);
        }
        // The history keeps every yes and every no
        const history = await (await consents()).find({ where: { user_id: String((await accountOf('same')).id), type: 'marketing' } });
        expect(history.length).toBe(4);
        expect(history.filter(row => row.revoked_at === null)).toHaveLength(1);
    });

    it('marking an email as spam takes the yes back, and it cannot be given again', async () => {
        await register('spam', { news_emails: true });
        const text = JSON.stringify({ type: 'email.complained', data: { to: [emailOf('spam')] } });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac('sha256', KEY).update(`msg_1.${timestamp}.${text}`).digest('base64');
        const res = await api().post('/email/webhooks/resend').set('content-type', 'application/json')
            .set({ 'svix-id': 'msg_1', 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` }).send(text);
        expect(res.status).toBe(200);
        expect(await everyPlace('spam')).toEqual({ ...NO, address: 'complained' });
        expect((await api().put('/me/profile').set(as('spam')).send({ news_emails: true })).status).toBe(409);
    });

    it('an announcement goes only to who said yes, and the Email screen says how many they are', async () => {
        const settings = (await api().get('/email/settings').set(as('admin'))).body.data;
        expect(settings.newsletter).toBe(true);
        expect(settings.announcement_consent).toBe('marketing');
        const preview = (await api().post('/email/announcements/preview').set(as('admin'))
            .send({ audience: { kind: 'everyone' }, texts: { en: { subject: 'News', body: 'Reports.' } } })).body.data;
        expect(preview.recipients).toBe(settings.people.subscribed);
        expect(settings.people.subscribed).toBeGreaterThanOrEqual(3);
        // The super admin writes the news: nobody asks them
        expect((await api().get('/me/context').set(as('admin'))).body.data.newsletter).toBeNull();
    });

    it('with the setting off everything is as before: no question, and the news go to who did not unsubscribe', async () => {
        config.EMAIL.NEWSLETTER = { ...config.EMAIL.NEWSLETTER, ENABLED: false };
        try {
            await unasked('before');
            expect((await api().get('/me/context').set(as('before'))).body.data.newsletter).toBeNull();
            expect((await api().get('/me/profile').set(as('before'))).body.data.news_emails).toBe(true);
            expect(await getsNews('before')).toBe(true);
            expect(await getsNews('no')).toBe(false);
        } finally {
            config.EMAIL.NEWSLETTER = { ...config.EMAIL.NEWSLETTER, ENABLED: true };
        }
    });
});

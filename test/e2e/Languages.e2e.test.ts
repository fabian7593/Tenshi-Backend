import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { eventBus } from '@TenshiJS/events/EventBus';
import { extractText } from '@TenshiJS/extraction/TextExtractor';
import { textsOf, translate } from '@TenshiJS/i18n/Texts';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { sendEmailAndUserNotification } from '@TenshiJS/builtin/notification/utils/NotificationUtils';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { requiredConsents } from '../support/consents';
import { WESTERN_CHARACTERS, testFont } from '../support/testFont';

/*
    2.1s end to end: each person gets everything in its language. The account takes the language of the browser and the preference
    changes it; the notice of a plan in Japanese, the emails in Brazilian Portuguese (text and lang), the receipt in Chinese with a
    font and without one, the templates of the super admin with a version per language (the person's, else the default one, else the
    only one there is), the permissions in the language of the request, and the messages of the API always in English.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE: Record<string, string> = { ana: 'en', japanese: 'ja', brazilian: 'pt-BR', chinese: 'zh-CN', spanish: 'es' };

describeWithDb('e2e: everything a person sees is in its language (2.1s)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sent: IEmailOptions[] = [];
    const saved = { updates: config.NOTIFICATIONS.BILLING_UPDATES_ENABLED, receiptEmail: config.PAYMENTS.RECEIPTS.EMAIL, fonts: config.PAYMENTS.RECEIPTS.FONTS };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-e2e-fonts-'));
    let plan: { id: number; code: string };
    let keySequence = 0;

    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    const login = async (email: string, password: string) =>
        (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
    /** What [read] answers once it has something (the notices and the emails go out in the background). */
    const eventually = async <T>(read: () => Promise<T | undefined> | T | undefined): Promise<T> => {
        for (let attempt = 0; attempt < 60; attempt++) {
            const value = await read();
            if (value !== undefined && value !== null) return value;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error('it never arrived');
    };
    const mailTo = (who: string, matches: (mail: IEmailOptions) => boolean) => eventually(() => sent.find(mail => mail.toMail === emailOf(who) && matches(mail)));
    const buy = async (who: string) => {
        const res = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', `${run}-key-${++keySequence}`)
            .send({ plan_code: plan.code, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(res.status).toBe(200);
        return res.body.data;
    };
    const pdfText = async (who: string, id: number): Promise<string> => {
        const res = await api().get(`/me/receipts/pdf?id=${id}`).set(as(who)).buffer(true).parse((response, done) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => done(null, Buffer.concat(chunks)));
        });
        expect(res.status).toBe(200);
        return (await extractText(res.body as Buffer, 'pdf')).text;
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        config.PAYMENTS.RECEIPTS.EMAIL = true;
        config.PAYMENTS.RECEIPTS.FONTS = {};
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [who, language] of Object.entries(PEOPLE)) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language,
            }));
            ids[who] = String(user.id);
            tokens[who] = await login(emailOf(who), PASSWORD);
        }
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const added = await api().post('/plan/add').set(as('admin')).send({ code: `languages-${run}`, name: 'Pro' });
        expect(added.status).toBe(200);
        plan = { id: added.body.data.id, code: added.body.data.code };
        expect((await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.id, amount: 1234, currency: 'USD', interval: 'month' })).status).toBe(200);
    });

    afterAll(async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = saved.updates;
        config.PAYMENTS.RECEIPTS.EMAIL = saved.receiptEmail;
        config.PAYMENTS.RECEIPTS.FONTS = saved.fonts;
        fs.rmSync(folder, { recursive: true, force: true });
        await eventBus.drain();
        const ds = await Database.getInstance();
        const users: string[] = (await ds.query('SELECT id FROM users WHERE email LIKE ?', [`${run}-%`])).map((row: any) => String(row.id));
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.query('DELETE FROM user_notifications WHERE notification LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM notifications WHERE code LIKE ?', [`${run}%`]);
        await deleteBillingRecordsOf(ds, users);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(users) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]);
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(users) });
        await ds.getRepository(Subscription).delete({ user_id: In(users) });
        if (plan) {
            await ds.query('DELETE FROM plan_features WHERE plan_id = ?', [plan.id]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id = ?', [plan.id]);
            await ds.query('DELETE FROM plan_limits WHERE plan_id = ?', [plan.id]);
            await ds.getRepository(PlanPrice).delete({ plan_id: plan.id });
            await ds.getRepository(Plan).delete({ id: plan.id });
        }
        getPlanCatalog().invalidate();
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM user_preferences WHERE user_id IN (?)', [users]);
        await ds.query('DELETE FROM consents WHERE user_id IN (?)', [users]).catch(() => undefined);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   The language of each person
    //*************************************** */

    it('an account takes the language of the browser, its emails come in it (text and lang), and the preference changes the account', async () => {
        const res = await api().post('/auth/register').set('x-api-key', apiKey).set('Accept-Language', 'pt-BR,pt;q=0.9,en;q=0.8')
            .send({ email: emailOf('new'), password: PASSWORD, first_name: 'Bia', last_name: 'Nova', consents: requiredConsents() });
        expect(res.status).toBe(200);
        expect((await sql('SELECT language FROM users WHERE email = ?', [emailOf('new')]))[0].language).toBe('pt-BR');
        const portuguese = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tenshi/data/json/emailMessages/emailMessages.pt-BR.json'), 'utf8'));
        const mail = await mailTo('new', item => item.subject === portuguese.registerEmailSubject);
        expect(mail.message).toContain('lang="pt-BR"');
        expect(mail.message).toContain(portuguese.registerEmailButton);

        // The same for an account that exists: the recovery of the password
        expect((await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('brazilian') })).status).toBe(200);
        const forgot = await mailTo('brazilian', item => item.subject === portuguese.forgotPasswordEmailSubject);
        expect(forgot.message).toContain('lang="pt-BR"');

        // One language per account: what the preference says is what the account says, in both ways
        const ana = async () => ({ stored: (await sql('SELECT language FROM users WHERE id = ?', [ids.ana]))[0].language,
            preference: (await api().get('/me/preferences').set(as('ana'))).body.data.preferences.language,
            context: (await api().get('/me/context').set(as('ana'))).body.data.preferences.locale });
        expect((await api().put('/me/preferences').set(as('ana')).send({ language: 'ja' })).body.data.preferences.language).toBe('ja');
        expect(await ana()).toEqual({ stored: 'ja', preference: 'ja', context: 'ja' });
        expect((await api().put('/me/profile').set(as('ana')).send({ language: 'en' })).status).toBe(200);
        expect(await ana()).toEqual({ stored: 'en', preference: 'en', context: 'en' });
        // A language that is not one of Tenshi is refused and changes nothing
        expect((await api().put('/me/preferences').set(as('ana')).send({ language: 'zh-TW' })).status).toBe(400);
        expect(await ana()).toEqual({ stored: 'en', preference: 'en', context: 'en' });
    });

    it('a notice of the system in Japanese: in the app and by email, with its date and its amount', async () => {
        await buy('japanese');
        const subject = translate('ja', 'notices', 'activated.subject', { plan: 'Pro' });
        const notice = await eventually(async () => (await sql(
            "SELECT subject, email_message AS message FROM user_notifications WHERE user_receive = ? AND notification = 'SUBSCRIPTION_ACTIVATED'", [ids.japanese]))[0] as any);
        expect(notice.subject).toBe(subject);
        expect(notice.message).toMatch(/\d{4}年\d{1,2}月\d{1,2}日/);
        expect(notice.message).toContain('$12.34');
        const mail = await mailTo('japanese', item => item.subject === subject);
        expect(mail.message).toContain('lang="ja"');
        expect((await api().get('/usernotification/mine').set(as('japanese'))).body.data[0].subject).toBe(subject);
    });

    it('a receipt in Chinese: without a font the PDF is in the default language and the email in Chinese; with one the PDF is in Chinese', async () => {
        await buy('chinese');
        const receipt = (await api().get('/me/receipts').set(as('chinese'))).body.data[0];
        expect(receipt.language).toBe('zh-CN');
        const mail = await mailTo('chinese', item => String(item.subject).includes(receipt.number));
        expect(mail.message).toContain('lang="zh-CN"');
        expect(mail.subject).toContain('收据');
        const without = await pdfText('chinese', receipt.id);
        expect(without).toContain('Receipt');
        expect(without).toContain('Pro (monthly)');
        expect(without).not.toContain('?');

        const file = path.join(folder, 'zh.ttf');
        fs.writeFileSync(file, testFont(WESTERN_CHARACTERS + Object.values(textsOf('receipts', 'zh-CN')).join('') + '年月日'));
        config.PAYMENTS.RECEIPTS.FONTS = { 'zh-CN': file };
        const chinese = await pdfText('chinese', receipt.id);
        expect(chinese).toContain(`收据编号：${receipt.number}`);
        expect(chinese).toContain('Pro（月付）');
        expect(chinese).toContain('US$12.34');
        expect(chinese).toMatch(/\d{4}年\d{1,2}月\d{1,2}日/);
    });

    //*************************************** */
    //   The notification templates
    //*************************************** */

    describe('a notification template with versions', () => {
        const code = `${run}OFFER`;
        const versions: Record<string, number> = {};
        const add = (body: Record<string, unknown>) => api().post('/notification/add').set(as('admin')).send({ code, ...body });
        /** What [who] gets when a project sends the notification [of]: the row of the bell and the email. */
        const sendTo = async (who: string, of: string = code) => {
            sent.length = 0;
            expect(await sendEmailAndUserNotification({ notification: of, user_receive: ids[who] }, {})).not.toBeNull();
            const bell = (await api().get('/usernotification/mine').set(as(who))).body.data.find((item: any) => item.notification_code === of);
            return { bell: bell.notification_message as string, mail: await mailTo(who, () => true) };
        };

        it('is written in one language and then in others; the same language twice is a 409 and a language that is not active a 400', async () => {
            const first = await add({ language: 'en', subject: 'Offer', email_message: 'Offer for you', notification_message: 'Offer bell', required_send_email: true, type: 'GENERAL' });
            expect(first.status).toBe(200);
            versions.en = first.body.data.id;
            const second = await add({ language: 'ja', subject: 'オファー', email_message: 'あなたへのオファー', notification_message: 'ベル', required_send_email: false, type: 'SECURITY' });
            expect(second.status).toBe(200);
            versions.ja = second.body.data.id;
            // The type and the channels belong to the notification, not to a version
            expect(second.body.data).toEqual(expect.objectContaining({ code, language: 'ja', type: 'GENERAL', required_send_email: true }));

            const repeated = await add({ language: 'ja', subject: 'x', email_message: 'x' });
            expect(repeated.status).toBe(409);
            expect(repeated.body.data).toEqual({ reason: 'version_exists', field: 'language' });
            const unknown = await add({ language: 'fr', subject: 'x', email_message: 'x' });
            expect(unknown.status).toBe(400);
            expect(unknown.body.data).toEqual({ reason: 'invalid_language', field: 'language' });

            const list = await api().get('/notification/versions').query({ code }).set(as('admin'));
            expect(list.status).toBe(200);
            expect(list.body.data.map((item: any) => [item.id, item.language])).toEqual([[versions.en, 'en'], [versions.ja, 'ja']]);
            expect((await api().get('/notification/versions').query({ code: 'NOPE-NOPE' }).set(as('admin'))).status).toBe(404);
            expect((await api().get('/notification/versions').query({ code }).set(as('ana'))).status).toBe(403);
            expect((await api().get('/notification/get_by_code').query({ code }).set(as('admin'))).body.data.language).toBe('en');
            expect((await api().get('/notification/get_by_code').query({ code, language: 'ja' }).set(as('admin'))).body.data.id).toBe(versions.ja);
            expect((await api().get('/notification/get_by_code').query({ code, language: 'es' }).set(as('admin'))).status).toBe(404);
        });

        it('each person gets its version, in the bell and by email; without one, the version of the default language', async () => {
            const japanese = await sendTo('japanese');
            expect(japanese.bell).toBe('ベル');
            expect(japanese.mail.subject).toBe('オファー');
            expect(japanese.mail.message).toContain('あなたへのオファー');
            expect(japanese.mail.message).toContain('lang="ja"');
            const brazilian = await sendTo('brazilian');
            expect(brazilian.bell).toBe('Offer bell');
            expect(brazilian.mail.subject).toBe('Offer');
            // The same when the super admin adds it to one user by hand
            const byHand = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.japanese, notification_code: code });
            expect(byHand.status).toBe(200);
            expect((await api().get('/usernotification/mine').set(as('japanese'))).body.data[0]).toEqual(expect.objectContaining({ subject: 'オファー', notification_message: 'ベル' }));
        });

        it('a notification written only in Spanish reaches everybody in Spanish', async () => {
            const only = `${run}ONLYES`;
            expect((await api().post('/notification/add').set(as('admin')).send({ code: only, language: 'es', subject: 'Aviso', email_message: 'Solo en español',
                notification_message: 'Campana', required_send_email: true })).status).toBe(200);
            const received = await sendTo('chinese', only);
            expect(received.bell).toBe('Campana');
            expect(received.mail.subject).toBe('Aviso');
        });

        it('an edit of what is not a text changes every version; a test can be asked in one language', async () => {
            expect((await api().put('/notification/edit').query({ id: versions.ja }).set(as('admin')).send({ subject: '新しいオファー', type: 'SYSTEM' })).status).toBe(200);
            const list = (await api().get('/notification/versions').query({ code }).set(as('admin'))).body.data;
            expect(list.map((item: any) => [item.language, item.subject, item.type])).toEqual([['en', 'Offer', 'SYSTEM'], ['ja', '新しいオファー', 'SYSTEM']]);
            const test = await api().post('/notification/send_test').set(as('admin')).send({ code, language: 'ja' });
            expect(test.status).toBe(200);
            expect(test.body.data).toEqual({ code, language: 'ja', channels: ['email', 'in_app'] });
            expect((await api().post('/notification/send_test').set(as('admin')).send({ code, language: 'es' })).status).toBe(404);
        });

        it('deleting a version leaves the others; deleting the last one deletes the template; a version comes back when it is written again', async () => {
            expect((await api().delete('/notification/delete').query({ id: versions.ja }).set(as('admin'))).status).toBe(200);
            expect((await sendTo('japanese')).bell).toBe('Offer bell');
            const again = await add({ language: 'ja', subject: '再', email_message: '再び', notification_message: '再ベル' });
            expect(again.status).toBe(200);
            expect(again.body.data.id).toBe(versions.ja);
            expect((await sendTo('japanese')).bell).toBe('再ベル');

            for (const id of [versions.ja, versions.en]) expect((await api().delete('/notification/delete').query({ id }).set(as('admin'))).status).toBe(200);
            expect((await api().get('/notification/versions').query({ code }).set(as('admin'))).status).toBe(404);
            // What people already got is still in their bell, and the rows are only marked as deleted
            expect((await api().get('/usernotification/mine').set(as('japanese'))).body.data.some((item: any) => item.notification_code === code)).toBe(true);
            expect(await sql('SELECT id FROM notifications WHERE code = ? AND is_deleted = 1', [code])).toHaveLength(2);
        });
    });

    //*************************************** */
    //   The requests
    //*************************************** */

    it('GET /permissions answers the names in the language of Accept-Language, and in the default one when Tenshi does not have it', async () => {
        const nameIn = async (header: string) => {
            const res = await api().get('/permissions').set(as('admin')).set('Accept-Language', header);
            expect(res.status).toBe(200);
            return res.body.data.find((item: any) => item.key === KEY) as { name: string; description: string };
        };
        const KEY = 'organization.billing';
        const japanese = textsOf('permissions', 'ja');
        expect(japanese[`${KEY}.name`]).toMatch(/[ぁ-んァ-ン一-龥]/);
        expect(await nameIn('ja-JP,ja;q=0.9,en;q=0.5')).toEqual(expect.objectContaining({ name: japanese[`${KEY}.name`], description: japanese[`${KEY}.description`] }));
        expect((await nameIn('pt')).name).toBe(textsOf('permissions', 'pt-BR')[`${KEY}.name`]);
        expect((await nameIn('fr-FR')).name).toBe('Manage billing');
    });

    it('the messages of the API are the same in English whatever Accept-Language says: the front end translates the codes', async () => {
        const asks: Array<[string, (header: string) => Promise<any>]> = [
            ['a login that fails', header => api().post('/auth/login').set('x-api-key', apiKey).set('Accept-Language', header).send({ email: emailOf('ana'), password: 'wrong' })],
            ['a field that does not fit', header => api().put('/me/profile').set(as('ana')).set('Accept-Language', header).send({ first_name: '' })],
            ['a preference that does not exist', header => api().put('/me/preferences').set(as('ana')).set('Accept-Language', header).send({ nope: 1 })],
            ['a page that does not exist', header => api().get('/notification/get').query({ id: 999999999 }).set(as('admin')).set('Accept-Language', header)],
            ['no permission', header => api().get('/permissions').set(as('ana')).set('Accept-Language', header)],
            ['a coupon that does not exist', header => api().post('/me/coupons/redeem').set(as('ana')).set('Idempotency-Key', `${run}-coupon`).set('Accept-Language', header).send({ code: 'NOPE' })],
        ];
        for (const [name, ask] of asks) {
            const answers = [];
            for (const header of ['en', 'es-CR', 'pt-BR', 'zh-CN', 'ja']) {
                const { info, message, data, code } = (await ask(header)).body;
                answers.push(JSON.stringify({ info, message, data, code }));
            }
            expect([name, new Set(answers).size]).toEqual([name, 1]);
            expect(answers[0]).not.toMatch(/[^\x00-\x7F]/);
        }
    });
});

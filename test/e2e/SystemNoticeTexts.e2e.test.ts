import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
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
import { noticeUsers, inEveryLanguage } from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { seedSystemNotices } from '@TenshiJS/builtin/notification/utils/NoticeTexts';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    2.1r.2 end to end (single mode): the system notices say what the owner of the SaaS wrote. Nobody touched it: the text of Tenshi, with the
    name of the plan in the language of the person. Edited in Spanish: a person who reads Spanish gets that text with its data, in the app
    and by email, and one who reads Japanese keeps the one of Tenshi. A variable the notice does not have is a 400 with the valid ones, and
    so is a field that the code decides. "Restore" brings the original text back; the start never touches a text somebody wrote. A notice of
    the code that nobody declared says editable: false and refuses the edit. It restores what it edited and only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = { before: 'ja', spanish: 'es', japanese: 'ja', after: 'es' } as const;
type Person = keyof typeof PEOPLE;
const CODE = 'SUBSCRIPTION_ACTIVATED';

describeWithDb('e2e: the text of the system notices (2.1r.2)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sent: IEmailOptions[] = [];
    const planCode = `notice-words-${run}`;
    const NAMES = { en: `Team ${run}`, es: `Equipo ${run}`, ja: `チーム ${run}` };
    const undeclared = `${run}_SHIPPED`;
    let planId = 0;
    let keySequence = 0;
    const updates = config.NOTIFICATIONS.BILLING_UPDATES_ENABLED;

    /** Every version of a notice by its language. */
    const versionsOf = async (code: string): Promise<Record<string, any>> => {
        const res = await api().get(`/Notification/versions?code=${code}`).set(as('admin'));
        expect(res.status).toBe(200);
        return Object.fromEntries(res.body.data.map((version: any) => [version.language, version]));
    };
    const edit = (id: number, body: object) => api().put(`/Notification/edit?id=${id}`).set(as('admin')).send(body);
    const restore = (id: number) => api().post(`/Notification/restore?id=${id}`).set(as('admin'));
    /** [who] buys the plan: the notice "your plan is active" it gets in the app and its email. */
    const activatedFor = async (who: Person): Promise<{ subject: string; message: string; short: string; email: IEmailOptions }> => {
        const bought = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', `${run}-key-${++keySequence}`)
            .send({ plan_code: planCode, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const ds = await Database.getInstance();
        const read = () => ds.query('SELECT subject, email_message AS message, notification_message AS short FROM user_notifications WHERE user_receive = ? AND notification = ?', [ids[who], CODE]);
        const email = (subject: string) => sent.find(mail => mail.toMail === emailOf(who) && mail.subject === subject);
        for (let attempt = 0; attempt < 60; attempt++) {
            const rows = await read();
            if (rows.length > 0 && email(rows[0].subject)) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        const [row] = await read();
        expect(row).toBeDefined();
        expect(email(row.subject)).toBeDefined();
        return { ...row, email: email(row.subject)! };
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [who, language] of Object.entries(PEOPLE)) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of Object.keys(PEOPLE)) tokens[who] = await login(emailOf(who), PASSWORD);
        const plan = await api().post('/plan/add').set(as('admin')).send({ code: planCode, name: NAMES.en, translations: { es: { name: NAMES.es }, ja: { name: NAMES.ja } } });
        expect(plan.status).toBe(200);
        planId = plan.body.data.id;
        expect((await api().post('/plan_price/add').set(as('admin')).send({ plan_id: planId, amount: 1000, currency: 'USD', interval: 'month' })).status).toBe(200);
    });

    afterAll(async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = updates;
        await eventBus.drain();
        const ds = await Database.getInstance();
        // A test that failed half way leaves no text of its own behind: the next start writes the one of Tenshi
        await ds.query('UPDATE notifications SET customized = 0 WHERE code = ? AND customized = 1 AND subject LIKE ?', [CODE, '%¡Listo!%']);
        await seedSystemNotices(ds);
        await ds.query('DELETE FROM notifications WHERE code = ?', [undeclared]);
        const userIds = Object.values(ids);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]);
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (planId > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id = ?', [planId]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id = ?', [planId]);
            await ds.query('DELETE FROM plan_limits WHERE plan_id = ?', [planId]);
            await ds.getRepository(PlanPrice).delete({ plan_id: planId });
            await ds.getRepository(Plan).delete({ id: planId });
        }
        getPlanCatalog().invalidate();
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the start leaves one version per language, with its variables; nobody changed it: the text of Tenshi, with the plan in the language of the person', async () => {
        const versions = await versionsOf(CODE);
        expect(Object.keys(versions).sort()).toEqual(['en', 'es', 'ja', 'pt-BR', 'zh-CN']);
        expect(versions.es).toEqual(expect.objectContaining({ is_system: true, customized: false, editable: true, subject: '{title}', email_message: '{details}', notification_message: '{short}' }));
        expect(versions.es.variables.map((variable: any) => variable.name)).toEqual(['plan', 'title', 'details', 'short']);
        expect(versions.es.variables.find((variable: any) => variable.name === 'title').example).toBe('Tu plan Pro está activo');

        const notice = await activatedFor('before');
        expect(notice.subject).toContain(NAMES.ja);
        expect(notice.subject).not.toContain('{');
        expect(notice.message).toContain(NAMES.ja);
        expect(notice.email.message).toContain(NAMES.ja);
    });

    it('a variable it does not have is a 400 with the valid ones, and so is a field the code decides: nothing is saved', async () => {
        const { es } = await versionsOf(CODE);
        const refused = await edit(es.id, { subject: '¡Listo! {nombre}', email_message: 'Hola {', type: 'SECURITY' });
        expect(refused.status).toBe(400);
        expect(refused.body.data.errors).toEqual([
            { field: 'type', code: 'invalid', params: { reason: 'not_editable' } },
            { field: 'subject', code: 'invalid', params: { reason: 'unknown_variable', variable: '{nombre}', allowed: 'plan, title, details, short' } },
            { field: 'email_message', code: 'invalid', params: { reason: 'unknown_variable', variable: '{', allowed: 'plan, title, details, short' } },
        ]);
        expect((await versionsOf(CODE)).es).toEqual(es);
    });

    it('the form saved without a change stays the one of Tenshi', async () => {
        const { es } = await versionsOf(CODE);
        const { subject, email_message, notification_message, another_message, action_text, action_url, type, required_send_email, text_from_email_message_json, email_template, language } = es;
        const res = await edit(es.id, { subject, email_message, notification_message, another_message, action_text: action_text ?? '', action_url: action_url ?? '', type, required_send_email,
            text_from_email_message_json, email_template, language });
        expect(res.status).toBe(200);
        expect(res.body.data.customized).toBe(false);
    });

    it('edited in Spanish: Spanish readers get that text with their data, Japanese readers keep the one of Tenshi', async () => {
        const { es } = await versionsOf(CODE);
        const saved = await edit(es.id, { subject: '¡Listo! {plan} es tuyo', email_message: 'Gracias por confiar en nosotros. {details}', notification_message: 'Ya tienes {plan}' });
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({ customized: true, subject: '¡Listo! {plan} es tuyo' }));
        expect((await versionsOf(CODE)).ja.customized).toBe(false);
        // A new start never writes over it
        await seedSystemNotices(await Database.getInstance());
        expect((await versionsOf(CODE)).es.subject).toBe('¡Listo! {plan} es tuyo');

        const spanish = await activatedFor('spanish');
        expect(spanish.subject).toBe(`¡Listo! ${NAMES.es} es tuyo`);
        expect(spanish.short).toBe(`Ya tienes ${NAMES.es}`);
        expect(spanish.message).toMatch(new RegExp(`^Gracias por confiar en nosotros\\. .*${NAMES.es}.*Tu próximo pago, USD\\s10\\.00`));
        expect(spanish.email.message).toContain('Gracias por confiar en nosotros.');

        const japanese = await activatedFor('japanese');
        expect(japanese.subject).toContain(NAMES.ja);
        expect(japanese.subject + japanese.message).not.toMatch(/Listo|Gracias|\{/);
    });

    it('"send me a test" sends the notice with sample data and the text of today', async () => {
        sent.length = 0;
        const res = await api().post('/Notification/send_test').set(as('admin')).send({ code: CODE, language: 'es' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ code: CODE, language: 'es', channels: ['email', 'in_app'] });
        expect(sent.map(mail => mail.subject)).toEqual(['¡Listo! Pro es tuyo']);
    });

    it('a notice is never deleted nor added by hand; restore brings the text of Tenshi back', async () => {
        const { es } = await versionsOf(CODE);
        const deleted = await api().delete(`/Notification/delete?id=${es.id}`).set(as('admin'));
        expect([deleted.status, deleted.body.data.reason]).toEqual([400, 'system_notification']);
        const repeated = await api().post('/Notification/add').set(as('admin')).send({ code: CODE, subject: 'x', email_message: 'x', language: 'es' });
        expect([repeated.status, repeated.body.data.reason]).toEqual([409, 'version_exists']);
        const raw = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.after, notification_code: CODE });
        expect([raw.status, raw.body.data.reason]).toEqual([400, 'system_notification']);

        const restored = await restore(es.id);
        expect(restored.status).toBe(200);
        expect(restored.body.data).toEqual(expect.objectContaining({ id: es.id, customized: false, subject: '{title}', email_message: '{details}', notification_message: '{short}' }));
        const notice = await activatedFor('after');
        expect(notice.subject).toBe(`Tu plan ${NAMES.es} está activo`);

        expect((await restore(999999999)).status).toBe(404);
        const welcome = await versionsOf('WELCOME');
        const template = await restore(welcome.en.id);
        expect([template.status, template.body.data.reason]).toEqual([400, 'no_original_text']);
        expect(welcome.en).toEqual(expect.objectContaining({ customized: null, editable: true, variables: [] }));
        expect((await api().post(`/Notification/restore?id=${es.id}`).set(as('before'))).status).toBe(403);
    });

    it('a notice of the code that nobody declared goes out as the code wrote it, and its edit is refused', async () => {
        expect(await noticeUsers([ids.after], { code: undeclared, type: 'GENERAL', texts: inEveryLanguage(() => ({ subject: 'Order 12', message: 'On its way.' })) })).toBe(1);
        const { en } = await versionsOf(undeclared);
        expect(en).toEqual(expect.objectContaining({ customized: false, editable: false, variables: [] }));
        for (const res of [await edit(en.id, { subject: 'Mine' }), await restore(en.id), await api().post('/Notification/send_test').set(as('admin')).send({ code: undeclared })]) {
            expect([res.status, res.body.data.reason]).toEqual([400, 'not_editable']);
        }
    });
});

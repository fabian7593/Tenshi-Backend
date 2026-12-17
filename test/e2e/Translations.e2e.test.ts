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
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { CreditActionPrice } from '@TenshiJS/entity/CreditActionPrice';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { creditService } from '@TenshiJS/credits/CreditService';
import { userOwner } from '@TenshiJS/credits/CreditOwner';
import { creditActionPrices } from '@TenshiJS/credits/CreditActions';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    2.1r.2 end to end (single mode): what the owner of the SaaS writes in each language and a customer reads. A plan, a pack of credits and
    an action that costs credits answer in the language of each request (Accept-Language), text by text, with the original when there is no
    translation; the console always gets the original and the translations apart; an edit changes only what it sends, "" removes one text and
    null a language; a wrong language, text or length is a 400 with its field. The receipt and its email speak the language of the person,
    not the one of the request, and a receipt keeps what it said. It restores what it edited and only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = { reader: 'ja', other: 'en' } as const;

describeWithDb('e2e: the texts of the plans, the packs and the actions in each language (2.1r.2)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string, language?: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey, ...(language ? { 'accept-language': language } : {}) });
    const sent: IEmailOptions[] = [];
    const planCode = `words-${run}`;
    const ORIGINAL = { name: `Team ${run}`, description: 'For teams that grow.' };
    const JAPANESE = { name: `チーム ${run}`, description: '成長するチーム向けのプランです。' };
    let planId = 0;
    let packId = 0;
    let action: CreditActionPrice;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const savedReceipts = JSON.parse(JSON.stringify(config.PAYMENTS.RECEIPTS));

    const waitFor = async (check: () => boolean | Promise<boolean>) => {
        for (let attempt = 0; attempt < 60 && !(await check()); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    };
    /** The plan of this test as GET /plans answers it to [language], with the header Vary. */
    const planIn = async (language: string) => {
        const res = await api().get('/plans').set({ 'x-api-key': apiKey, 'accept-language': language });
        expect(res.status).toBe(200);
        expect(String(res.headers.vary)).toMatch(/accept-language/i);
        const plan = res.body.data.plans.find((item: any) => item.code === planCode);
        expect(plan).not.toHaveProperty('translations');
        return { name: plan.name, description: plan.description };
    };
    const editPlan = (body: object) => api().put(`/plan/edit?id=${planId}`).set(as('admin', 'ja')).send(body);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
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
        Object.assign(config.PAYMENTS.RECEIPTS, { EMAIL: true, FONTS: {} });
        action = await ds.getRepository(CreditActionPrice).findOneByOrFail({ code: 'product_description' });
    });

    afterAll(async () => {
        Object.assign(config.PAYMENTS.RECEIPTS, savedReceipts);
        await eventBus.drain();
        const ds = await Database.getInstance();
        if (action) {
            await ds.getRepository(CreditActionPrice).update({ id: action.id },
                { credits: action.credits, name: action.name, description: action.description, translations: action.translations as any, is_active: action.is_active });
            await creditActionPrices().invalidate();
        }
        const userIds = Object.values(ids);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await deleteBillingRecordsOf(ds, userIds);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]);
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (packId > 0) await ds.getRepository(CreditPack).delete({ id: packId });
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

    it('GET /plans answers each text in the language of the request, and the original when there is no translation', async () => {
        const created = await api().post('/plan/add').set(as('admin')).send({ code: planCode, ...ORIGINAL, translations: { ja: JAPANESE, es: { name: `Equipo ${run}` } } });
        expect(created.status).toBe(200);
        planId = created.body.data.id;
        expect((await api().post('/plan_price/add').set(as('admin')).send({ plan_id: planId, amount: 1000, currency: 'USD', interval: 'month' })).status).toBe(200);

        expect(await planIn('ja')).toEqual(JAPANESE);
        // One of the two is missing: only that one is the original
        expect(await planIn('es-CR')).toEqual({ name: `Equipo ${run}`, description: ORIGINAL.description });
        // Nobody wrote it in Portuguese: the original, never a third language
        expect(await planIn('pt-BR')).toEqual(ORIGINAL);
        expect(await planIn('en')).toEqual(ORIGINAL);
    });

    it('the console gets the original and the translations apart, whatever its language', async () => {
        const one = (await api().get(`/plan/get?id=${planId}`).set(as('admin', 'ja'))).body.data;
        expect(one).toEqual(expect.objectContaining({ ...ORIGINAL, translations: { es: { name: `Equipo ${run}` }, ja: JAPANESE } }));
        const listed = (await api().get(`/plan/get_all?search=${encodeURIComponent(run)}`).set(as('admin', 'ja'))).body.data;
        expect((Array.isArray(listed) ? listed : listed.rows).find((item: any) => item.code === planCode)).toEqual(expect.objectContaining({ ...ORIGINAL, translations: one.translations }));
    });

    it('an edit changes only what it sends: "" removes one text, null a language, and GET /plans follows at once', async () => {
        const added = await editPlan({ translations: { es: { description: 'Para equipos que crecen.' } } });
        expect(added.status).toBe(200);
        expect(added.body.data.translations).toEqual({ es: { name: `Equipo ${run}`, description: 'Para equipos que crecen.' }, ja: JAPANESE });
        expect(await planIn('es')).toEqual({ name: `Equipo ${run}`, description: 'Para equipos que crecen.' });

        expect((await editPlan({ translations: { es: { name: '' } } })).body.data.translations.es).toEqual({ description: 'Para equipos que crecen.' });
        expect(await planIn('es')).toEqual({ name: ORIGINAL.name, description: 'Para equipos que crecen.' });

        expect((await editPlan({ translations: { es: null } })).body.data.translations).toEqual({ ja: JAPANESE });
        expect(await planIn('es')).toEqual(ORIGINAL);
        // An edit without translations leaves them as they are
        expect((await editPlan({ sort_order: 7 })).body.data.translations).toEqual({ ja: JAPANESE });
        expect(await planIn('ja')).toEqual(JAPANESE);
    });

    it('a language that is not on, an unknown text and a text that is too long are a 400 with their fields, and nothing changes', async () => {
        const res = await editPlan({ translations: { fr: { name: 'Équipe' }, es: { title: 'Equipo', name: 'x'.repeat(151) } } });
        expect(res.status).toBe(400);
        expect(res.body.data.errors).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'translations.fr', code: 'invalid' }),
            expect.objectContaining({ field: 'translations.es.title', code: 'invalid' }),
            expect.objectContaining({ field: 'translations.es.name', code: 'too_long', params: expect.objectContaining({ max: 150 }) }),
        ]));
        expect((await api().get(`/plan/get?id=${planId}`).set(as('admin'))).body.data.translations).toEqual({ ja: JAPANESE });
    });

    it('a pack of credits and the price of an action: the same rule for who buys and for the console', async () => {
        const created = await api().post('/credit_pack/add').set(as('admin')).send({ name: `Starter ${run}`, credits: 100, price: 500, currency: 'USD', translations: { ja: { name: `スターター ${run}` } } });
        expect(created.status).toBe(200);
        packId = created.body.data.id;
        expect(created.body.data.translations).toEqual({ ja: { name: `スターター ${run}` } });
        const packName = async (language: string) => {
            const res = await api().get('/me/credits/packs').set(as('other', language));
            expect(String(res.headers.vary)).toMatch(/accept-language/i);
            return res.body.data.find((item: any) => item.id === packId).name;
        };
        expect([await packName('ja'), await packName('es')]).toEqual([`スターター ${run}`, `Starter ${run}`]);
        // A pack has no description, so a translation of it is refused
        expect((await api().put(`/credit_pack/edit?id=${packId}`).set(as('admin')).send({ translations: { es: { description: 'x' } } })).status).toBe(400);
        expect((await api().put(`/credit_pack/edit?id=${packId}`).set(as('admin')).send({ translations: { ja: { name: '' } } })).body.data.translations).toEqual({});
        expect(await packName('ja')).toBe(`Starter ${run}`);

        const edited = await api().put(`/credit_action_price/edit?id=${action.id}`).set(as('admin')).send({
            name: `Export ${run}`, credits: 2, is_active: true, translations: { es: { name: `Exportar ${run}` }, ja: { name: `書き出し ${run}`, description: null } },
        });
        expect(edited.status).toBe(200);
        const actionIn = async (language: string) =>
            (await api().get('/me/credits/prices').set(as('other', language))).body.data.find((item: any) => item.code === 'product_description');
        expect((await actionIn('es')).name).toBe(`Exportar ${run}`);
        expect((await actionIn('en')).name).toBe(edited.body.data.translations.en?.name ?? `Export ${run}`);

        // The history names the action in the language of who reads it, and the console what was written
        await creditService().grant(userOwner(ids.other), { type: 'grant', credits: 10, reason: 'test', reference: null, key: newKey(), expiresAt: null, paymentId: null, createdBy: null });
        expect((await api().post('/examples/credits/product-description').set(as('other'))).status).toBe(200);
        const consumed = async (language: string) =>
            (await api().get('/me/credits/history').set(as('other', language))).body.data.rows.find((entry: any) => entry.type === 'consume');
        await waitFor(async () => (await consumed('es')) !== undefined);
        expect((await consumed('es')).reason).toBe(`Exportar ${run}`);
        expect((await consumed('ja')).reason).toBe(`書き出し ${run}`);
    });

    it('the receipt and its email speak the language of the person, not the one of the request, and the receipt never changes', async () => {
        const bought = await api().post('/me/subscription').set({ ...as('reader', 'es'), 'Idempotency-Key': newKey() })
            .send({ plan_code: planCode, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const lines = async () => {
            const [listed] = (await api().get('/me/receipts').set(as('reader', 'es'))).body.data;
            return { language: listed.language, lines: (await api().get(`/me/receipts/get?id=${listed.id}`).set(as('reader', 'es'))).body.data.lines.map((line: any) => line.description) };
        };
        const issued = await lines();
        expect(issued).toEqual({ language: 'ja', lines: [`${JAPANESE.name}（月払い）`] });
        // The email of the receipt goes out in the background
        const receiptEmail = () => sent.find(mail => mail.toMail === emailOf('reader') && (mail.attachments ?? []).length > 0);
        await waitFor(() => receiptEmail() !== undefined);
        expect(receiptEmail()?.subject).toMatch(/[぀-ヿ一-鿿]/);

        // The plan of the person follows the request; what was issued does not follow the plan
        const mine = (await api().get('/me/subscription').set(as('reader', 'ja'))).body.data;
        expect(JSON.stringify(mine)).toContain(JAPANESE.name);
        expect((await editPlan({ name: `Renamed ${run}`, translations: { ja: { name: `変更後 ${run}` } } })).status).toBe(200);
        expect(await lines()).toEqual(issued);
        expect((await planIn('ja')).name).toBe(`変更後 ${run}`);
    });
});

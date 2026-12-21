import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Job } from '@TenshiJS/entity/Job';
import { Payment } from '@TenshiJS/entity/Payment';
import { PaymentEvent } from '@TenshiJS/entity/PaymentEvent';
import { Refund } from '@TenshiJS/entity/Refund';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { AiConversation } from '@TenshiJS/ai/entities/AiConversation';
import { AiMessage } from '@TenshiJS/ai/entities/AiMessage';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { FakeProvider, FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { runPaymentReconciliation } from '@TenshiJS/payments';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    end to end (single mode): the admin of packs and rates (403 for a client, always
    audited), the AI that answers 402 without credits and charges what a call used, the adjustments
    of an admin, a pack bought once whatever confirms it (answer, webhook, reconciliation) and its
    refund, the credits of a period of the plan through the durable queue, and the module turned off
    (the AI works as before). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const SECRET = String(config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET);
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['buyer', 'poor', 'free'];

describeWithDb('e2e: AI credits (packs, rates, 402, adjustments, purchases once, periods, module off)', () => {
    let app: Express;
    const api = () => request(app);
    const fake = new FakeAI();
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const created: { packs: number[]; plans: number[] } = { packs: [], plans: [] };
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        await worker.stop(2000);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        if (created.packs.length > 0) await ds.getRepository(CreditPack).delete({ id: In(created.packs) });
        await ds.query('DELETE FROM ai_credit_rates WHERE provider LIKE ?', [`%${run}%`]);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(p => p.id);
        if (paymentIds.length > 0) {
            await ds.getRepository(PaymentEvent).delete({ payment_id: In(paymentIds) });
            await ds.getRepository(Refund).delete({ payment_id: In(paymentIds) });
        }
        await ds.getRepository(PaymentEvent).delete({ provider_event_id: Like(`${run}%`) });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (created.plans.length > 0) {
            for (const table of ['plan_credits', 'plan_prices', 'plan_limits', 'plan_features']) {
                await ds.query(`DELETE FROM ${table} WHERE plan_id IN (?)`, [created.plans]);
            }
            await ds.query('DELETE FROM plans WHERE id IN (?)', [created.plans]);
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(Job).delete({ created_date: MoreThanOrEqual(startedAt),
            type: In(['event:credits:period-grant', 'payments.process_event', 'billing.charge_renewal', 'webhook.deliver']) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const post = (path: string, who: string, body: Record<string, unknown>, key: string | null = null) => {
        const call = api().post(path).set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send(body);
    };
    const myCredits = async (who: string) => (await api().get('/me/credits').set(as(who))).body.data;
    const auditOf = async (action: string) => (await (await Database.getInstance()).getRepository(AuditLog)
        .find({ where: { created_date: MoreThanOrEqual(startedAt), action } })).length;
    const webhook = (event: { id: string; type: string; data: Record<string, unknown> }) => {
        const { body, headers } = FakeProvider.signedWebhook(SECRET, event);
        return api().post('/payments/webhooks/fake').set(headers).send(body);
    };

    let pack: any;

    it('the admin manages the packs and the rates: 403 for a client, 400, 404, 409, every change audited', async () => {
        expect((await post('/credit_pack/add', 'buyer', { name: 'Small', credits: 1000, price: 700, currency: 'USD' })).status).toBe(403);
        expect((await api().get('/ai_credit_rate/get_all').set(as('buyer'))).status).toBe(403);
        const added = await post('/credit_pack/add', 'admin', { name: `Small ${run}`, credits: 1000, price: 700, currency: 'USD' });
        expect(added.status).toBe(200);
        pack = added.body.data;
        created.packs.push(pack.id);
        expect(pack).toEqual(expect.objectContaining({ credits: 1000, price: 700, currency: 'USD', is_active: true }));
        expect((await post('/credit_pack/add', 'admin', { name: 'Bad', credits: 10, price: 1.5, currency: 'USD' })).status).toBe(400);
        expect((await api().put(`/credit_pack/edit?id=${pack.id}`).set(as('admin')).send({ price: 1 })).status).toBe(409);
        const renamed = await api().put(`/credit_pack/edit?id=${pack.id}`).set(as('admin')).send({ name: `Starter ${run}`, sort_order: 1 });
        expect(renamed.body.data).toEqual(expect.objectContaining({ name: `Starter ${run}`, price: 700 }));
        expect((await api().get('/credit_pack/get?id=999999999').set(as('admin'))).status).toBe(404);
        expect((await api().get('/credit_pack/get?id=abc').set(as('admin'))).status).toBe(400);
        expect((await api().get('/credit_pack/get_all').set(as('admin'))).body.data.map((item: any) => item.id)).toContain(pack.id);
        const gone = (await post('/credit_pack/add', 'admin', { name: `Old ${run}`, credits: 5, price: 100, currency: 'USD', is_active: false })).body.data;
        created.packs.push(gone.id);
        expect((await api().get(`/credit_pack/get?id=${gone.id}`).set(as('admin'))).body.data.is_active).toBe(false);
        expect((await api().delete(`/credit_pack/delete?id=${gone.id}`).set(as('admin'))).status).toBe(200);
        expect((await api().get(`/credit_pack/get?id=${gone.id}`).set(as('admin'))).status).toBe(404);

        const rateBody = { provider: `p-${run}`, model: '*', input_per_million: 1, output_per_million: 2 };
        const rate = (await post('/ai_credit_rate/add', 'admin', rateBody)).body.data;
        expect(rate).toEqual(expect.objectContaining({ provider: `p-${run}`, model: '*', cached_input_per_million: null }));
        expect((await post('/ai_credit_rate/add', 'admin', rateBody)).status).toBe(409);
        expect((await api().put(`/ai_credit_rate/edit?id=${rate.id}`).set(as('admin')).send({ output_per_million: 3, cached_input_per_million: 0 })).body.data)
            .toEqual(expect.objectContaining({ output_per_million: 3, cached_input_per_million: 0 }));
        expect((await api().put(`/ai_credit_rate/edit?id=${rate.id}`).set(as('admin')).send({ model: 'x' })).status).toBe(400);
        expect((await api().get(`/ai_credit_rate/get?id=${rate.id}`).set(as('admin'))).status).toBe(200);
        expect((await api().delete(`/ai_credit_rate/delete?id=${rate.id}`).set(as('admin'))).status).toBe(200);
        // Added again: the same row comes back with the new numbers
        expect((await post('/ai_credit_rate/add', 'admin', { ...rateBody, input_per_million: 7 })).body.data).toEqual(expect.objectContaining({ id: rate.id, input_per_million: 7 }));
        // The editor chooses from lists: the provider of a rate is offered, "*" never is (the screen says it in words)
        const options = await api().get('/ai_credit_rate/options').set(as('admin'));
        expect(options.status).toBe(200);
        const providers = options.body.data.providers.map((item: any) => item.provider);
        expect(providers).toEqual(expect.arrayContaining([`p-${run}`, 'openai', 'anthropic', 'ollama']));
        expect(providers).not.toContain('*');
        expect((await api().get('/ai_credit_rate/options').set(as('buyer'))).status).toBe(403);
        const rates = (await api().get('/ai_credit_rate/get_all').set(as('admin'))).body.data;
        const fallback = rates.find((item: any) => item.provider === '*' && item.model === '*');
        expect((await api().delete(`/ai_credit_rate/delete?id=${fallback.id}`).set(as('admin'))).status).toBe(409);

        for (const action of ['credit_pack.created', 'credit_pack.updated', 'credit_pack.deleted', 'ai_credit_rate.created', 'ai_credit_rate.updated', 'ai_credit_rate.deleted']) {
            expect(await auditOf(action)).toBeGreaterThanOrEqual(1);
        }
    });

    it('without credits the AI answers 402 and the model is never called; with credits a call is charged what it used', async () => {
        expect(await myCredits('poor')).toEqual({ owner: { type: 'user', id: ids.poor }, balance: 0, reserved: 0, available: 0, total: 0, low: false, paid_by_agency: null, expiring_soon: [] });
        const calls = fake.requests.length;
        const refused = await post('/ai/chat', 'poor', { message: 'Hello' });
        expect(refused.status).toBe(402);
        expect(refused.body.info).toMatch(/AI credits/);
        expect(refused.body.data).toEqual({ reason: 'insufficient_credits' });
        expect(fake.requests.length).toBe(calls);

        const wallet = `/credits/wallets/user/${ids.poor}`;
        expect((await post(`${wallet}/adjust`, 'admin', { amount: 50, reason: 'welcome' })).status).toBe(400);
        expect((await post(`${wallet}/adjust`, 'poor', { amount: 50, reason: 'welcome' }, newKey())).status).toBe(403);
        expect((await api().get(wallet).set(as('poor'))).status).toBe(403);
        const key = newKey();
        const adjusted = await post(`${wallet}/adjust`, 'admin', { amount: 50, reason: 'welcome' }, key);
        expect(adjusted.status).toBe(200);
        expect(adjusted.body.data.entry).toEqual(expect.objectContaining({ type: 'adjust', amount: 50, available_after: 50 }));
        expect((await post(`${wallet}/adjust`, 'admin', { amount: 50, reason: 'welcome' }, key)).body.data.credits.available).toBe(50);
        expect((await post(`${wallet}/adjust`, 'admin', { amount: 60, reason: 'welcome' }, key)).status).toBe(422);
        expect((await post(`${wallet}/adjust`, 'admin', { amount: -500, reason: 'too much' }, newKey())).status).toBe(409);
        expect((await post(`${wallet}/adjust`, 'admin', { amount: 0, reason: 'nothing' }, newKey())).status).toBe(400);
        expect((await api().get('/credits/wallets/team/x').set(as('admin'))).status).toBe(400);
        expect(await auditOf('credits.adjusted')).toBe(1);

        const answered = await post('/ai/chat', 'poor', { message: 'Hello' });
        expect(answered.status).toBe(200);
        const after = await myCredits('poor');
        expect(after.reserved).toBe(0);
        expect(after.available).toBeLessThan(50);
        // 3.1.15: the answer says what it cost, and its conversation keeps it
        expect(answered.body.data.credits).toBe(50 - after.available);
        const kept = (await api().get(`/ai/conversations/${answered.body.data.conversation_id}`).set(as('poor'))).body.data.messages;
        expect(kept.map((m: any) => [m.role, m.credits])).toEqual([['user', 0], ['assistant', 50 - after.available]]);
        const history = (await api().get('/me/credits/history?size=1').set(as('poor'))).body.data;
        expect(history.pagination).toEqual(expect.objectContaining({ total: 4, size: 1 }));
        expect(history.rows[0]).toEqual(expect.objectContaining({ type: 'consume', amount: after.available - 50, reference: expect.stringMatching(/^ai_usage:\d+$/) }));
        const admin = (await api().get(`${wallet}?size=10`).set(as('admin'))).body.data;
        expect(admin).toEqual(expect.objectContaining({ available: after.available }));
        expect(admin.history.rows.map((row: any) => row.type)).toEqual(['consume', 'release', 'reserve', 'adjust']);
    });

    it('a pack confirmed by the answer, a webhook and the reconciliation gives its credits once; a refund takes back what was not used', async () => {
        expect((await api().get('/me/credits/packs').set(as('buyer'))).body.data.map((item: any) => item.id)).toContain(pack.id);
        const buy = (key: string | null, body: Record<string, unknown>) => post(`/me/credits/packs/${pack.id}/purchase`, 'buyer', { provider: 'fake', ...body }, key);
        expect((await buy(null, { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS })).status).toBe(400);
        const key = newKey();
        const direct = await buy(key, { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(direct.status).toBe(200);
        expect(direct.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 700, purpose: 'credit_pack' }));
        expect(direct.body.data.credits.available).toBe(1000);
        // The same request again: the same payment, nothing more
        expect((await buy(key, { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS })).body.data.payment.id).toBe(direct.body.data.payment.id);
        expect((await buy(key, { flow: 'redirect' })).status).toBe(422);

        // A redirect: the webhook confirms it, then the answer of the provider and the reconciliation confirm it again
        const redirect = (await buy(newKey(), { flow: 'redirect' })).body.data.payment;
        expect(redirect.status).toBe('pending');
        expect((await myCredits('buyer')).available).toBe(1000);
        await webhook({ id: `${run}-evt-pack`, type: 'payment.succeeded', data: { payment_id: redirect.provider_payment_id, reference: redirect.reference } });
        await webhook({ id: `${run}-evt-pack-again`, type: 'payment.succeeded', data: { payment_id: redirect.provider_payment_id, reference: redirect.reference } });
        await worker.runUntilIdle();
        expect((await api().post(`/me/payments/${redirect.id}/confirm`).set(as('buyer'))).body.data.status).toBe('succeeded');
        await runPaymentReconciliation();
        expect((await myCredits('buyer')).available).toBe(2000);
        const ds = await Database.getInstance();
        const purchases = await ds.getRepository(CreditLedgerEntry).find({ where: { reference: In([`payment:${direct.body.data.payment.id}`, `payment:${redirect.id}`]) } });
        expect(purchases.map(row => row.type)).toEqual(['purchase', 'purchase']);

        // 1500 are used: the first pack is left with 0 and the second with 500. A full refund of the second takes those 500
        await post(`/credits/wallets/user/${ids.buyer}/adjust`, 'admin', { amount: -1500, reason: 'used' }, newKey());
        const refund = await post(`/payments/${redirect.id}/refund`, 'admin', {}, newKey());
        expect(refund.status).toBe(200);
        expect((await myCredits('buyer')).available).toBe(0);
        expect((await ds.getRepository(CreditLedgerEntry).findOneByOrFail({ reference: `payment:${redirect.id}`, type: 'refund' })).amount).toBe(-500);

        // Not on sale, or not a pack: 404
        await api().put(`/credit_pack/edit?id=${pack.id}`).set(as('admin')).send({ is_active: false });
        expect((await buy(newKey(), { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS })).status).toBe(404);
        expect((await post('/me/credits/packs/abc/purchase', 'buyer', {}, newKey())).status).toBe(404);
        await api().put(`/credit_pack/edit?id=${pack.id}`).set(as('admin')).send({ is_active: true });
    });

    it('a period of a plan with credits gives them once, through the durable queue', async () => {
        // 3.1.3: credits_rollover only for credits the plan gives
        expect((await post('/plan/add', 'admin', { code: `bad-${run}`, name: 'Bad', credits: { ai: 300 }, credits_rollover: { other: 10 } })).status).toBe(400);
        const plan = (await post('/plan/add', 'admin', { code: `ai-${run}`, name: 'AI plan', credits: { ai: 300 }, credits_rollover: { ai: 300 } })).body.data;
        created.plans.push(plan.id);
        const shown = (await api().get(`/plan/get?id=${plan.id}`).set(as('admin'))).body.data;
        expect(shown.credits).toEqual([{ type: 'ai', name: 'AI credits', credits: 300, rollover_max: 300, overage_max: 0 }]);
        expect((await api().put(`/plan/edit?id=${plan.id}`).set(as('admin')).send({ credits_rollover: {} })).status).toBe(200);
        expect((await api().get(`/plan/get?id=${plan.id}`).set(as('admin'))).body.data.credits).toEqual([{ type: 'ai', name: 'AI credits', credits: 300, rollover_max: 0, overage_max: 0 }]);
        const price = (await post('/plan_price/add', 'admin', { plan_id: plan.id, amount: 900, currency: 'USD', interval: 'month' })).body.data;
        const subscribed = await post('/me/subscription', 'free', { plan_code: `ai-${run}`, price_id: price.id, provider: 'fake', flow: 'direct',
                                                                    payment_method_token: FAKE_TOKENS.SUCCESS }, newKey());
        expect(subscribed.status).toBe(200);
        await worker.runUntilIdle();
        await worker.runUntilIdle();
        config.CREDITS.EXPIRING_SOON_DAYS = 40;
        try {
            const credits = await myCredits('free');
            expect(credits).toEqual(expect.objectContaining({ balance: 300, available: 300 }));
            expect(credits.expiring_soon).toEqual([{ credits: 300, expires_at: expect.any(String) }]);
        } finally {
            config.CREDITS.EXPIRING_SOON_DAYS = 7;
        }
        const rows = (await api().get('/me/credits/history').set(as('free'))).body.data.rows;
        expect(rows).toEqual([expect.objectContaining({ type: 'grant', amount: 300, reference: expect.stringMatching(/^period:\d+$/) })]);
    });

    it('with MODULES.credits false the AI works as before (no credits asked) and the routes of the credits answer 404; the data stays', async () => {
        config.MODULES.credits = false;
        try {
            const chat = await post('/ai/chat', 'buyer', { message: 'Hello' });
            expect(chat.status).toBe(200);
            const off = await api().get('/me/credits').set(as('buyer'));
            expect(off.status).toBe(404);
            expect(off.body.info).toContain('MODULES.credits');
        } finally {
            config.MODULES.credits = true;
        }
        expect((await myCredits('buyer')).available).toBe(0);
        expect((await myCredits('free')).available).toBe(300);
    });
});

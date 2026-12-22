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
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PROOF_CONTENT_TYPES } from '@TenshiJS/payments/ProofTypes';
import { CANCEL_REASONS } from 'tenshi/events/TenshiEvents';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    B6 part 2: real answers of billing against the typed schemas of openapi.json (single mode): the public plans, the subscription
    of the user with its dates, the usage, subscribe, change, its quote, cancel and resume, the admin routes of plans, prices and
    subscriptions. Same idea as ContractResponsesOrganizations.e2e.test.ts.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['payer', 'other', 'trialend', 'trialstart'];

describeWithDb('e2e B6: the answers of billing keep the typed contract', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const planIds: number[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const fits = (body: unknown, path: string, method: string) => expect(responseProblems(body, path, method)).toEqual([]);
    const admin = (method: 'post' | 'put' | 'delete' | 'get', path: string, body: object = {}) => (api() as any)[method](path).set(as('admin')).send(body);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(new FakeAI());
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.query('DELETE FROM credit_caps WHERE wallet_id IN (?)', [wallets]);
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM receipts WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM billing_details WHERE owner_id IN (?)', [userIds]);
        await ds.query('DELETE FROM coupon_redemptions WHERE coupon_id IN (?)', [extraCoupons.length > 0 ? extraCoupons : [0]]);
        if (extraCoupons.length > 0) await ds.getRepository(Coupon).delete({ id: In(extraCoupons) });
        if (extraPacks.length > 0) await ds.getRepository(CreditPack).delete({ id: In(extraPacks) });
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (planIds.length > 0) {
            await ds.getRepository(PlanLimit).delete({ plan_id: In(planIds) });
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
            await ds.getRepository(Plan).delete({ id: In(planIds) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetAI();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const extraCoupons: number[] = [];
    const extraPacks: number[] = [];
    let basicCode = '';
    let bigPrice = 0;
    let basicId = 0;

    it('the admin routes of plans and prices fit the contract', async () => {
        basicCode = `cbasic-${run}`;
        const basic = await admin('post', '/plan/add', { code: basicCode, name: 'Basic', limits: { exports_per_month: 10 }, features: ['exports'], credits: { ai: 300 } });
        expect(basic.status).toBe(200);
        fits(basic.body, '/plan/add', 'post');
        basicId = basic.body.data.id;
        planIds.push(basicId);
        const big = await admin('post', '/plan/add', { code: `cbig-${run}`, name: 'Big' });
        planIds.push(big.body.data.id);

        const small = await admin('post', '/plan_price/add', { plan_id: basicId, amount: 1000, currency: 'USD', interval: 'month' });
        expect(small.status).toBe(200);
        fits(small.body, '/plan_price/add', 'post');
        bigPrice = (await admin('post', '/plan_price/add', { plan_id: big.body.data.id, amount: 3000, currency: 'USD', interval: 'month' })).body.data.id;

        const list = await admin('get', '/plan/get_all?q=' + run);
        expect(list.status).toBe(200);
        expect(list.body.data[0]).toEqual(expect.objectContaining({ active_subscribers: expect.any(Number), trial_subscribers: expect.any(Number) }));
        fits(list.body, '/plan/get_all', 'get');
        const one = await admin('get', `/plan/get?id=${basicId}`);
        fits(one.body, '/plan/get', 'get');
        const edited = await admin('put', `/plan/edit?id=${basicId}`, { name: 'Basic plan' });
        expect(edited.status).toBe(200);
        fits(edited.body, '/plan/edit', 'put');

        const temp = await admin('post', '/plan/add', { code: `ctemp-${run}`, name: 'Temp' });
        planIds.push(temp.body.data.id);
        const tempPrice = await admin('post', '/plan_price/add', { plan_id: temp.body.data.id, amount: 500, currency: 'USD', interval: 'month' });
        const priceEdit = await admin('put', `/plan_price/edit?id=${tempPrice.body.data.id}`, { amount: 600, currency: 'USD', interval: 'month' });
        expect(priceEdit.status).toBe(200);
        fits(priceEdit.body, '/plan_price/edit', 'put');
        const archivedPrice = await admin('post', `/plan_price/archive?id=${tempPrice.body.data.id}`);
        fits(archivedPrice.body, '/plan_price/archive', 'post');
        const deletedPrice = await admin('delete', `/plan_price/delete?id=${tempPrice.body.data.id}`);
        expect(deletedPrice.status).toBe(200);
        fits(deletedPrice.body, '/plan_price/delete', 'delete');
        const archived = await admin('post', `/plan/archive?id=${temp.body.data.id}`);
        fits(archived.body, '/plan/archive', 'post');
        const deleted = await admin('delete', `/plan/delete?id=${temp.body.data.id}`);
        expect(deleted.status).toBe(200);
        fits(deleted.body, '/plan/delete', 'delete');
    });

    it('plans, the subscription with its dates, the usage, subscribe, quote, change, cancel and resume fit the contract', async () => {
        const plans = await api().get('/plans').set('x-api-key', apiKey);
        expect(plans.status).toBe(200);
        expect(plans.body.data.plans.find((plan: any) => plan.code === basicCode)).toBeDefined();
        fits(plans.body, '/plans', 'get');

        const before = await api().get('/me/subscription').set(as('payer'));
        expect(before.body.data.subscription).toBeNull();
        fits(before.body, '/me/subscription', 'get');

        const bought = await api().post('/me/subscription').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ plan_code: basicCode, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        fits(bought.body, '/me/subscription', 'post');

        const mine = await api().get('/me/subscription').set(as('payer'));
        expect(mine.body.data.subscription).toEqual(expect.objectContaining({ status: 'active', trial_ends_at: null, next_retry_at: null, grace_ends_at: null, renewal_attempts: 0 }));
        fits(mine.body, '/me/subscription', 'get');
        const usage = await api().get('/me/usage').set(as('payer'));
        expect(usage.status).toBe(200);
        expect(usage.body.data.metrics.length).toBeGreaterThan(0);
        fits(usage.body, '/me/usage', 'get');

        const ds = await Database.getInstance();
        await ds.query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE user_id = ? AND current_owner IS NOT NULL',
            [new Date(Date.now() - 10 * 86_400_000), new Date(Date.now() + 20 * 86_400_000), ids.payer]);
        const quote = await api().get('/me/subscription/change/quote').query({ price_id: bigPrice }).set(as('payer'));
        expect(quote.status).toBe(200);
        fits(quote.body, '/me/subscription/change/quote', 'get');
        const changed = await api().post('/me/subscription/change').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ price_id: bigPrice, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change.charge).toBe(quote.body.data.charge_now);
        fits(changed.body, '/me/subscription/change', 'post');

        const canceled = await api().post('/me/subscription/cancel').set(as('payer'));
        expect(canceled.status).toBe(200);
        fits(canceled.body, '/me/subscription/cancel', 'post');
        const resumed = await api().post('/me/subscription/resume').set(as('payer'));
        expect(resumed.status).toBe(200);
        expect(resumed.body.data.resumed).toBe(true);
        fits(resumed.body, '/me/subscription/resume', 'post');

        // The downgrade that waits shows in the subscription (scheduled_change typed), and POST /me/subscription/change/cancel undoes it
        const basicPrice = plans.body.data.plans.find((plan: any) => plan.code === basicCode).prices[0].id;
        const down = await api().post('/me/subscription/change').set(as('payer')).set('Idempotency-Key', newKey()).send({ price_id: basicPrice });
        expect(down.body.data.change.status).toBe('scheduled');
        const waiting = await api().get('/me/subscription').set(as('payer'));
        expect(waiting.body.data.subscription.scheduled_change).toEqual(expect.objectContaining({ price_id: basicPrice, plan_code: basicCode }));
        expect(waiting.body.data.subscription.payment_method).toEqual({ type: 'card', brand: 'visa', last4: '4242', wallet: null, expired: false });
        fits(waiting.body, '/me/subscription', 'get');
        const undone = await api().post('/me/subscription/change/cancel').set(as('payer'));
        expect(undone.status).toBe(200);
        expect(undone.body.data.scheduled_change).toBeNull();
        fits(undone.body, '/me/subscription/change/cancel', 'post');
        const nothing = await api().post('/me/subscription/change/cancel').set(as('payer'));
        expect(nothing.status).toBe(409);
        // A cancel with its reason fits the contract too
        const why = await api().post('/me/subscription/cancel').set(as('payer')).send({ reason: 'switching', comment: 'Moving to another tool' });
        expect(why.status).toBe(200);
        fits(why.body, '/me/subscription/cancel', 'post');
        expect((await api().post('/me/subscription/resume').set(as('payer'))).status).toBe(200);
    });

    it('the admin routes of the subscriptions fit the contract', async () => {
        const list = await admin('get', `/subscriptions?user_id=${ids.payer}`);
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThan(0);
        fits(list.body, '/subscriptions', 'get');
        expect(list.body.data[0]).toEqual(expect.objectContaining({ organization_id: null, organization_name: null, plan_name: expect.any(String),
                                                                    owner: expect.objectContaining({ id: ids.payer }) }));
        const assigned = await admin('post', '/subscriptions', { user_id: ids.other, plan_code: basicCode });
        expect(assigned.status).toBe(200);
        fits(assigned.body, '/subscriptions', 'post');
        const updated = await admin('put', `/subscriptions/${assigned.body.data.id}`, { cancel_at_period_end: true });
        expect(updated.status).toBe(200);
        fits(updated.body, '/subscriptions/{id}', 'put');
        // 2.1o: the business metrics of the platform (a range of its own, so the module cache never answers another one)
        const metrics = await admin('get', `/subscriptions/metrics?from=2026-01-01&to=2026-06-0${1 + (Date.now() % 9)}`);
        expect(metrics.status).toBe(200);
        fits(metrics.body, '/subscriptions/metrics', 'get');
    });

    it('the trial in both modes, the payments (mine and admin) and the capabilities fit the contract', async () => {
        const saved = config.PLANS.TRIAL_PAYMENT_METHOD;
        try {
            const trialPlan = await admin('post', '/plan/add', { code: `ctrial-${run}`, name: 'Trial plan' });
            planIds.push(trialPlan.body.data.id);
            await admin('post', '/plan_price/add', { plan_id: trialPlan.body.data.id, amount: 1500, currency: 'USD', interval: 'month', trial_days: 7 });
            for (const mode of ['end', 'start'] as const) {
                config.PLANS.TRIAL_PAYMENT_METHOD = mode;
                resetCapabilitiesCacheForTests();
                const caps = await api().get('/app/capabilities').set('x-api-key', apiKey);
                expect(caps.body.data.billing).toEqual({ currency: config.PAYMENTS.CURRENCY, timezone: config.PLANS.TIMEZONE, trial_payment_method: mode, renewal_notice_days: config.PLANS.RENEWAL_NOTICE_DAYS, paypal_renewal: null, cancel_reasons: [...CANCEL_REASONS],
                    proof_max_bytes: Math.round(config.PAYMENTS.PROOF_MAX_MB * 1024 * 1024), proof_types: [...PROOF_CONTENT_TYPES], payment_methods: true, wallets: [] });
                fits(caps.body, '/app/capabilities', 'get');
                const who = mode === 'end' ? 'trialend' : 'trialstart';
                const trial = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
                    .send({ plan_code: `ctrial-${run}`, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
                expect(trial.status).toBe(200);
                expect(trial.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
                if (mode === 'start') expect(trial.body.data.payment).toEqual(expect.objectContaining({ purpose: 'trial_setup', amount: 0 }));
                else expect(trial.body.data.payment).toBeNull();
                fits(trial.body, '/me/subscription', 'post');
                fits((await api().get('/me/subscription').set(as(who))).body, '/me/subscription', 'get');
            }
        } finally {
            config.PLANS.TRIAL_PAYMENT_METHOD = saved;
            resetCapabilitiesCacheForTests();
        }

        const mine = await api().get('/me/payments').set(as('payer'));
        expect(mine.body.data.length).toBeGreaterThan(0);
        fits(mine.body, '/me/payments', 'get');
        const paid = mine.body.data.find((item: any) => item.status === 'succeeded' && item.amount > 0);
        const detail = await api().get(`/me/payments/${paid.id}`).set(as('payer'));
        expect(detail.status).toBe(200);
        fits(detail.body, '/me/payments/{id}', 'get');
        const confirmed = await api().post(`/me/payments/${paid.id}/confirm`).set(as('payer'));
        expect(confirmed.status).toBe(200);
        fits(confirmed.body, '/me/payments/{id}/confirm', 'post');

        // A redirect payment that is not finished can be canceled
        const redirect = await api().post('/me/subscription/change').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ price_id: bigPrice, provider: 'fake', flow: 'redirect' });
        const pending = redirect.body.data?.payment ?? (await api().get('/me/payments').set(as('payer'))).body.data.find((item: any) => item.status === 'pending');
        if (pending && pending.status === 'pending') {
            const canceled = await api().post(`/me/payments/${pending.id}/cancel`).set(as('payer'));
            expect(canceled.status).toBe(200);
            fits(canceled.body, '/me/payments/{id}/cancel', 'post');
        }

        const all = await admin('get', `/payments?user_id=${ids.payer}`);
        expect(all.status).toBe(200);
        fits(all.body, '/payments', 'get');
        const adminDetail = await admin('get', `/payments/${paid.id}`);
        expect(adminDetail.status).toBe(200);
        fits(adminDetail.body, '/payments/{id}', 'get');
        const refund = await api().post(`/payments/${paid.id}/refund`).set(as('admin')).set('Idempotency-Key', newKey()).send({ amount: 100, reason: 'contract' });
        expect(refund.status).toBe(200);
        fits(refund.body, '/payments/{id}/refund', 'post');
    });

    it('the billing details, the coupons and their quote fit the contract', async () => {
        const empty = await api().get('/me/billing_details').set(as('other'));
        fits(empty.body, '/me/billing_details', 'get');
        const saved = await api().put('/me/billing_details').set(as('payer')).send({ legal_name: 'Compañía Peña', tax_id: 'B-1', address_line1: 'Calle 1', city: 'Sevilla', country: 'ES', email: 'cuentas@example.com' });
        expect(saved.status).toBe(200);
        fits(saved.body, '/me/billing_details', 'put');
        fits((await api().get('/me/billing_details').set(as('payer'))).body, '/me/billing_details', 'get');

        const coupon = await admin('post', '/coupon/add', { code: `CC${run}`.toUpperCase(), name: 'Contract', discount_type: 'percent', percent_off: 10 });
        expect(coupon.status).toBe(200);
        extraCoupons.push(coupon.body.data.id);
        const quote = await api().get(`/me/coupons/quote?code=${coupon.body.data.code}&price_id=${bigPrice}`).set(as('other'));
        expect(quote.status).toBe(200);
        fits(quote.body, '/me/coupons/quote', 'get');
        const redeemed = await api().post('/me/coupons/redeem').set(as('other')).set('Idempotency-Key', newKey()).send({ code: coupon.body.data.code });
        expect(redeemed.status).toBe(200);
        fits(redeemed.body, '/me/coupons/redeem', 'post');
        const list = await api().get('/me/coupons').set(as('other'));
        expect(list.body.data.length).toBe(1);
        fits(list.body, '/me/coupons', 'get');
    });

    it('the AI credits routes fit the contract', async () => {
        const pack = await admin('post', '/credit_pack/add', { name: `Pack ${run}`, credits: 500, price: 300, currency: 'USD' });
        expect(pack.status).toBe(200);
        extraPacks.push(pack.body.data.id);
        const empty = await api().get('/me/credits').set(as('payer'));
        fits(empty.body, '/me/credits', 'get');
        const packs = await api().get('/me/credits/packs').set(as('payer'));
        expect(packs.body.data.map((item: any) => item.id)).toContain(pack.body.data.id);
        fits(packs.body, '/me/credits/packs', 'get');
        const bought = await api().post(`/me/credits/packs/${pack.body.data.id}/purchase`).set(as('payer')).set('Idempotency-Key', newKey())
            .send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        expect(bought.body.data.credits.available).toBe(500);
        fits(bought.body, '/me/credits/packs/{id}/purchase', 'post');
        const history = await api().get('/me/credits/history').set(as('payer'));
        expect(history.body.data.rows.length).toBeGreaterThan(0);
        fits(history.body, '/me/credits/history', 'get');
        const wallet = await admin('get', `/credits/wallets/user/${ids.payer}`);
        expect(wallet.status).toBe(200);
        fits(wallet.body, '/credits/wallets/{ownerType}/{ownerId}', 'get');
        const adjusted = await api().post(`/credits/wallets/user/${ids.payer}/adjust`).set(as('admin')).set('Idempotency-Key', newKey()).send({ amount: 10, reason: 'contract' });
        expect(adjusted.status).toBe(200);
        fits(adjusted.body, '/credits/wallets/{ownerType}/{ownerId}/adjust', 'post');
        // 3.1.5: the monthly caps
        const caps = await api().get('/me/credits/caps').set(as('payer'));
        expect(caps.status).toBe(200);
        fits(caps.body, '/me/credits/caps', 'get');
        const capped = await api().put('/me/credits/caps').set(as('payer')).send({ scope: 'wallet', monthly_credits: 1000 });
        expect(capped.status).toBe(200);
        expect(capped.body.data.wallet.limit).toBe(1000);
        fits(capped.body, '/me/credits/caps', 'put');
    });

    it('the receipts (list, one, PDF, and the platform route) fit the contract', async () => {
        const list = await api().get('/me/receipts').set(as('payer'));
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThan(0);
        fits(list.body, '/me/receipts', 'get');
        // The newest one: the purchase of the pack, paid after the billing details were saved (a receipt keeps the details it had when it was issued)
        const id = list.body.data[0].id;
        const one = await api().get(`/me/receipts/get?id=${id}`).set(as('payer'));
        expect(one.status).toBe(200);
        expect(one.body.data.buyer).toEqual(expect.objectContaining({ name: 'Compañía Peña', tax_id: 'B-1' }));
        fits(one.body, '/me/receipts/get', 'get');
        const pdf = await api().get(`/me/receipts/pdf?id=${id}`).set(as('payer')).buffer(true).parse((res, done) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => done(null, Buffer.concat(chunks)));
        });
        expect(pdf.status).toBe(200);
        expect(pdf.headers['content-type']).toMatch(/^application\/pdf/);
        expect(pdf.headers['content-disposition']).toContain(`${one.body.data.number}.pdf`);
        expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
        const platform = await admin('get', `/payments/${one.body.data.payment_id}/receipt`);
        expect(platform.status).toBe(200);
        fits(platform.body, '/payments/{id}/receipt', 'get');
        const document: any = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../../openapi.json'), 'utf8'));
        for (const path of ['/me/receipts/pdf', '/payments/{id}/receipt/pdf']) {
            expect(Object.keys(document.paths[path].get.responses['200'].content)).toEqual(['application/pdf']);
        }
    });

    it('every billing, payments, credits, coupons, receipts and billing-details route of the web has a typed answer in openapi.json', () => {
        const document: any = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../../openapi.json'), 'utf8'));
        const typed: Array<[string, string]> = [
            ['get', '/plans'], ['get', '/me/subscription'], ['post', '/me/subscription'], ['post', '/me/subscription/cancel'], ['post', '/me/subscription/resume'], ['post', '/me/subscription/change/cancel'],
            ['post', '/me/subscription/change'], ['get', '/me/subscription/change/quote'], ['post', '/me/subscription/seats'], ['get', '/me/subscription/seats/quote'], ['get', '/me/usage'],
            ['get', '/me/coupons'], ['get', '/me/coupons/quote'], ['post', '/me/coupons/redeem'],
            ['get', '/me/billing_details'], ['put', '/me/billing_details'],
            ['get', '/me/payments'], ['get', '/me/payments/{id}'], ['post', '/me/payments/{id}/confirm'], ['post', '/me/payments/{id}/cancel'], ['post', '/me/payments/{id}/proof'],
            ['get', '/payments'], ['get', '/payments/{id}'], ['post', '/payments/{id}/refund'],
            ['get', '/me/receipts'], ['get', '/me/receipts/get'], ['get', '/payments/{id}/receipt'],
            ['get', '/me/credits'], ['get', '/me/credits/history'], ['get', '/me/credits/packs'], ['post', '/me/credits/packs/{id}/purchase'],
            ['get', '/credits/wallets/{ownerType}/{ownerId}'], ['post', '/credits/wallets/{ownerType}/{ownerId}/adjust'],
            ['get', '/me/credits/caps'], ['put', '/me/credits/caps'],
        ];
        const untyped = typed.filter(([method, path]) => {
            const data = document.paths?.[path]?.[method]?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data;
            return !data || Object.keys(data).length === 0;
        });
        expect(untyped).toEqual([]);
        for (const path of ['/me/receipts/pdf', '/payments/{id}/receipt/pdf']) {
            expect(document.paths[path].get.responses['200'].content['application/pdf']).toBeDefined();
        }
    });
});

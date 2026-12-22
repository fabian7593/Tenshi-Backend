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
import { Coupon, CouponRedemption } from '@TenshiJS/entity/Coupon';
import { SubscriptionChange, SubscriptionPeriod } from '@TenshiJS/entity/BillingRecords';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf, periodWasPaid } from '../support/billing';

/*
    end to end (single mode): the admin of plans, prices and coupons (403 for a customer,
    always audited, a used price is never edited), the coupons redeemed at the same moment (a limit of
    3 lets exactly 3 in), the free trial once, a change of plan (10 identical requests give 1 change,
    the prorated charge exact), a downgrade at the end of the period, and one billing.period_started
    per period. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['buyer', 'changer', 'trial', 'sched', ...Array.from({ length: 10 }, (_, i) => `coupon${i}`)];

describeWithDb('e2e: plans, prices and coupons in the database; trials, changes of plan and periods', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const periods: any[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const created: { plans: number[]; coupons: number[] } = { plans: [], coupons: [] };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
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
        eventBus.on('billing.period_started', (event) => { if (Object.values(ids).includes(event.userId)) periods.push(event); }, { name: 'test:b1-periods' });
    });

    afterAll(async () => {
        eventBus.off('billing.period_started', 'test:b1-periods');
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (created.coupons.length > 0) {
            await ds.getRepository(CouponRedemption).delete({ coupon_id: In(created.coupons) });
            await ds.getRepository(Coupon).delete({ id: In(created.coupons) });
        }
        if (created.plans.length > 0) {
            await ds.getRepository(PlanLimit).delete({ plan_id: In(created.plans) });
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [created.plans]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [created.plans]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(created.plans) });
            await ds.getRepository(Plan).delete({ id: In(created.plans) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const post = (path: string, who: string, body: Record<string, unknown>, key: string | null = null) => {
        const call = api().post(path).set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send(body);
    };

    let starter: any;
    let bigPrice: number;
    let smallPrice: number;

    it('the admin creates plans and prices (a customer gets 403); every change is audited; a used price answers 409', async () => {
        expect((await post('/plan/add', 'buyer', { code: `starter-${run}`, name: 'Starter' })).status).toBe(403);
        expect((await api().get('/plan/get_all').set(as('buyer'))).status).toBe(403);
        const plan = await post('/plan/add', 'admin', { code: `starter-${run}`, name: 'Starter', limits: { exports_per_month: 10 }, features: ['exports'], credits: { ai: 300 } });
        expect(plan.status).toBe(200);
        starter = plan.body.data;
        created.plans.push(starter.id);
        expect(starter).toEqual(expect.objectContaining({ code: `starter-${run}`, status: 'active', features: ['exports'], credits: [expect.objectContaining({ type: 'ai', credits: 300, rollover_max: 0, overage_max: 0 })] }));
        expect((await post('/plan/add', 'admin', { code: `starter-${run}`, name: 'Again' })).status).toBe(409);
        expect((await post('/plan/add', 'admin', { code: 'Bad Code', name: 'x' })).status).toBe(400);

        const monthly = await post('/plan_price/add', 'admin', { plan_id: starter.id, amount: 1000, currency: 'USD', interval: 'month', trial_days: 14 });
        expect(monthly.status).toBe(200);
        smallPrice = monthly.body.data.id;
        const big = await post('/plan/add', 'admin', { code: `business-${run}`, name: 'Business' });
        created.plans.push(big.body.data.id);
        // One currency for the whole project (PAYMENTS.CURRENCY): left out it is that one; another one is refused, and the answer says which one
        const business = await post('/plan_price/add', 'admin', { plan_id: big.body.data.id, amount: 3000, interval: 'month' });
        expect([business.status, business.body.data.currency]).toEqual([200, config.PAYMENTS.CURRENCY]);
        bigPrice = business.body.data.id;
        const euros = await post('/plan_price/add', 'admin', { plan_id: big.body.data.id, amount: 3000, currency: 'eur', interval: 'month' });
        expect(euros.status).toBe(400);
        expect(euros.body.data.errors).toEqual([{ field: 'currency', code: 'invalid', params: { currency: config.PAYMENTS.CURRENCY } }]);
        expect(euros.body.info).toContain('one currency');
        expect((await post('/plan_price/add', 'admin', { plan_id: starter.id, amount: 1.5, currency: 'USD', interval: 'month' })).status).toBe(400);
        expect((await api().get(`/plan/get?id=${starter.id}`).set(as('admin'))).body.data.prices.map((price: any) => price.amount)).toEqual([1000]);
        // The public list shows it, without the ids of the providers
        const plans = (await api().get('/plans').set('x-api-key', apiKey)).body.data.plans;
        expect(plans.find((item: any) => item.code === `starter-${run}`)).toEqual(expect.objectContaining({ price: 1000, trial_days: 14 }));

        const audit = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(startedAt), action: In(['plan.created', 'plan_price.created']) } });
        expect(audit.map(row => row.action).filter(action => action === 'plan.created').length).toBeGreaterThanOrEqual(2);
        expect(audit.map(row => row.action)).toContain('plan_price.created');
    });

    it('a free trial is given once per account: 10 requests at the same time give 1, and canceling does not give another', async () => {
        // The web asks before: the trial is there to use (trial_available), and it is not any more once it was used, even when nothing is current
        expect((await api().get('/me/subscription').set(as('trial'))).body.data.trial_available).toBe(true);
        const answers = await Promise.all(Array.from({ length: 10 }, (_, i) =>
            post('/me/subscription', 'trial', { plan_code: `starter-${run}`, provider: 'fake', flow: 'redirect' }, `${run}-trial-${i}`)));
        const trials = answers.filter(answer => answer.body.info && /free trial started/.test(answer.body.info));
        expect(trials).toHaveLength(1);
        const ds = await Database.getInstance();
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM billing_trials WHERE user_id = ?', [ids.trial]))[0].n)).toBe(1);
        // The others are payments (no second trial): cancel the trial and subscribe again, it must be paid
        await post('/me/subscription/cancel', 'trial', {});
        await ds.query('UPDATE subscriptions SET status = ?, current_owner = NULL WHERE user_id = ?', ['canceled', ids.trial]);
        expect((await api().get('/me/subscription').set(as('trial'))).body.data).toEqual(expect.objectContaining({ subscription: null, trial_available: false }));
        const again = await post('/me/subscription', 'trial', { plan_code: `starter-${run}`, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, newKey());
        expect(again.body.info).not.toMatch(/free trial/);
        expect(again.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 1000 }));
    });

    it('10 redemptions of a coupon with 3 places at the same moment: exactly 3 enter; the discount is taken off the charge', async () => {
        const coupon = await post('/coupon/add', 'admin', { code: `TEN${run}`.toUpperCase().slice(0, 50), name: 'Ten off', discount_type: 'percent', percent_off: 10, max_redemptions: 3 });
        expect(coupon.status).toBe(200);
        created.coupons.push(coupon.body.data.id);
        expect((await post('/coupon/add', 'buyer', { code: 'NOPE1', name: 'x', discount_type: 'percent', percent_off: 5 })).status).toBe(403);
        const code = coupon.body.data.code;
        const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => post('/me/coupons/redeem', `coupon${i}`, { code }, `${run}-redeem-${i}`)));
        expect(answers.filter(answer => answer.status === 200)).toHaveLength(3);
        expect(answers.filter(answer => answer.status === 409)).toHaveLength(7);
        const ds = await Database.getInstance();
        expect(Number((await ds.query('SELECT redeemed_count FROM coupons WHERE id = ?', [coupon.body.data.id]))[0].redeemed_count)).toBe(3);
        // Idempotent: the same key again answers the same redemption; another body with it is 422
        const index = answers.findIndex(answer => answer.status === 200);
        const winner = `coupon${index}`;
        const repeated = await post('/me/coupons/redeem', winner, { code }, `${run}-redeem-${index}`);
        expect(repeated.body.data.id).toBe(answers[index].body.data.id);
        expect((await post('/me/coupons/redeem', winner, { code: 'OTHER' }, `${run}-redeem-${index}`)).status).toBe(422);
        // Typed again with another key while it is not used yet (a payment that failed leaves it so): the same redemption, counted once
        const again = await post('/me/coupons/redeem', winner, { code }, newKey());
        expect([again.status, again.body.data.id]).toEqual([200, answers[index].body.data.id]);
        // A person without one still finds no place
        const loser = answers.findIndex(answer => answer.status === 409);
        expect((await post('/me/coupons/redeem', `coupon${loser}`, { code }, newKey())).status).toBe(409);
        expect(Number((await ds.query('SELECT redeemed_count FROM coupons WHERE id = ?', [coupon.body.data.id]))[0].redeemed_count)).toBe(3);
        expect((await api().get('/me/coupons').set(as(winner))).body.data).toEqual([expect.objectContaining({ code, uses_left: 1, status: 'active' })]);
        // Its next charge is 10 % off (rounded down) and the coupon is used once
        const paid = await post('/me/subscription', winner, { plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, newKey());
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 630 }));
        expect((await api().get('/me/coupons').set(as(winner))).body.data[0]).toEqual(expect.objectContaining({ uses_left: 0, status: 'used' }));
        // Used now: typed once more it is refused, and it gives no other place
        expect((await post('/me/coupons/redeem', winner, { code }, newKey())).status).toBe(409);
        expect(Number((await ds.query('SELECT redeemed_count FROM coupons WHERE id = ?', [coupon.body.data.id]))[0].redeemed_count)).toBe(3);
        expect((await post('/coupon/archive?id=' + coupon.body.data.id, 'admin', {})).body.data.status).toBe('archived');
        expect((await api().delete(`/coupon/delete?id=${coupon.body.data.id}`).set(as('admin'))).status).toBe(409);
    });

    it('a change of plan: 10 identical requests give 1 change and 1 payment, the prorated charge is exact; a downgrade waits for the end', async () => {
        const first = await post('/me/subscription', 'changer', { plan_code: `starter-${run}`, price_id: smallPrice, provider: 'fake', flow: 'direct',
                                                                  payment_method_token: FAKE_TOKENS.SUCCESS }, newKey());
        // The starter price has a trial: the changer gets it (a trial changes plan without money)
        expect(first.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
        const ds = await Database.getInstance();
        // Make it a paid period of 30 days that started 10 days ago (2000 of 3000 left of a price of 1000 -> credit 666)
        const now = Date.now();
        await ds.query('UPDATE subscriptions SET status = ?, current_period_start = ?, current_period_end = ? WHERE user_id = ? AND current_owner IS NOT NULL',
            ['active', new Date(now - 10 * 86_400_000), new Date(now + 20 * 86_400_000), ids.changer]);
        await periodWasPaid(ds, first.body.data.subscription.id, 1000);
        // B1: the quote changes nothing and shows what the change then charges (same code)
        const quote = await api().get(`/me/subscription/change/quote?price_id=${bigPrice}`).set(as("changer"));
        expect(quote.status).toBe(200);
        expect(quote.body.data).toEqual(expect.objectContaining({ kind: "upgrade", applies: "now", in_trial: false, to_price_id: bigPrice, charge_now: 3000 - 666, credit: 666 }));
        expect(await ds.getRepository(SubscriptionChange).count({ where: { user_id: ids.changer } })).toBe(0);
        expect(await ds.getRepository(Payment).count({ where: { user_id: ids.changer, purpose: "change" } })).toBe(0);
        expect((await api().get("/me/subscription/change/quote?price_id=0").set(as("changer"))).status).toBe(400);
        const key = `${run}-change`;
        const answers = await Promise.all(Array.from({ length: 10 }, () =>
            post('/me/subscription/change', 'changer', { price_id: bigPrice, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, key)));
        expect(answers.every(answer => answer.status === 200)).toBe(true);
        expect(new Set(answers.map(answer => answer.body.data.change.id)).size).toBe(1);
        const changes = await ds.getRepository(SubscriptionChange).find({ where: { user_id: ids.changer } });
        expect(changes).toHaveLength(1);
        expect(changes[0]).toEqual(expect.objectContaining({ kind: 'upgrade', status: 'applied', credit: 666 }));
        expect(Number(changes[0].charge)).toBe(3000 - 666);
        expect([Number(changes[0].charge), Number(changes[0].credit)]).toEqual([quote.body.data.charge_now, quote.body.data.credit]);
        const charges = await ds.getRepository(Payment).find({ where: { user_id: ids.changer, purpose: 'change' } });
        expect(charges.map(payment => [payment.amount, payment.status])).toEqual([[2334, 'succeeded']]);
        const changed = (await api().get('/me/subscription').set(as('changer'))).body.data;
        expect(changed.subscription).toEqual(expect.objectContaining({ plan_code: `business-${run}`, status: 'active' }));
        // The same key with another body is 422; to the same price is 400
        expect((await post('/me/subscription/change', 'changer', { price_id: smallPrice }, key)).status).toBe(422);
        expect((await post('/me/subscription/change', 'changer', { price_id: bigPrice }, newKey())).status).toBe(400);

        // Back to the cheaper price: scheduled for the end of the period, nothing charged now
        const downQuote = await api().get(`/me/subscription/change/quote?price_id=${smallPrice}`).set(as("changer"));
        expect(downQuote.body.data).toEqual(expect.objectContaining({ kind: "downgrade", applies: "period_end", charge_now: 0 }));
        const down = await post('/me/subscription/change', 'changer', { price_id: smallPrice }, newKey());
        expect(down.body.data.change).toEqual(expect.objectContaining({ kind: 'downgrade', status: 'scheduled', charge: 0 }));
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: changed.subscription.id })).scheduled_price_id).toBe(smallPrice);
        // At the end of the period the renewal is of the new price
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 1000), changed.subscription.id]);
        const { runSubscriptionMaintenance } = require('@TenshiJS/payments');
        await runSubscriptionMaintenance();
        const renewed = await ds.getRepository(Subscription).findOneByOrFail({ id: changed.subscription.id });
        expect(renewed).toEqual(expect.objectContaining({ price_id: smallPrice, plan_code: `starter-${run}`, scheduled_price_id: null }));
        expect((await post('/me/subscription/change', 'trial', { price_id: 'x' }, newKey())).status).toBe(400);
        expect((await post('/me/subscription/change', 'buyer', { price_id: bigPrice }, newKey())).status).toBe(404);
    });

    it('the downgrade that waits shows in GET /me/subscription and is undone; the card and the free trial are told; a cancel keeps its reason', async () => {
        const ds = await Database.getInstance();
        const mine = async () => (await api().get('/me/subscription').set(as('sched'))).body.data;
        // Nobody has used the free trial of this one yet; it is on the default plan
        expect(await mine()).toEqual(expect.objectContaining({ subscription: null, trial_available: true }));

        const paid = await post('/me/subscription', 'sched', { plan_code: `business-${run}`, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, newKey());
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 3000 }));
        let now = await mine();
        // A current subscription: no trial left to start; the fake provider says the card; nothing waits
        expect(now.trial_available).toBe(false);
        expect(now.subscription).toEqual(expect.objectContaining({ plan_code: `business-${run}`, scheduled_change: null, payment_method: { type: 'card', brand: 'visa', last4: '4242', wallet: null, expired: false } }));
        const subscriptionId = now.subscription.id;
        const bigPriceNow = (await ds.getRepository(Subscription).findOneByOrFail({ id: subscriptionId })).price_id;

        // The downgrade waits for the end of the period and the answer says what, how much and when
        const down = await post('/me/subscription/change', 'sched', { price_id: smallPrice }, newKey());
        expect(down.body.data.change.status).toBe('scheduled');
        now = await mine();
        expect(now.subscription.scheduled_change).toEqual({
            price_id: smallPrice, plan_code: `starter-${run}`, plan_name: 'Starter', quantity: null, amount: 1000, amount_display: '10.00', currency: 'USD', interval: 'month',
            applies_at: new Date(now.subscription.current_period_end).toISOString(),
        });
        // A subscription that ends at the period end has no downgrade to wait for; resumed, it shows again
        expect((await post('/me/subscription/cancel', 'sched', { reason: 'nonsense' })).status).toBe(400);
        expect((await post('/me/subscription/cancel', 'sched', { reason: 'too_expensive', comment: `  ${'x'.repeat(600)}  ` })).status).toBe(200);
        expect((await mine()).subscription.scheduled_change).toBeNull();
        expect((await post('/me/subscription/resume', 'sched', {})).status).toBe(200);
        expect((await mine()).subscription.scheduled_change).toEqual(expect.objectContaining({ price_id: smallPrice }));
        // The reason and the comment (cut at 500) are in the audit; a cancel without a body still works (the 400 above changed nothing)
        const canceled = (await ds.getRepository(AuditLog).find({ where: { action: 'subscription.canceled', entity_id: String(subscriptionId) } }))
            .map(row => JSON.parse(String(row.changes)));
        expect(canceled).toHaveLength(1);
        expect(canceled[0]).toEqual(expect.objectContaining({ reason: 'too_expensive', atPeriodEnd: true }));
        expect(canceled[0].comment).toHaveLength(500);

        // Undo it: no payment, the plan and price stay, the change row is canceled, and a second undo has nothing to undo
        const paymentsBefore = await ds.getRepository(Payment).count({ where: { user_id: ids.sched } });
        const undone = await post('/me/subscription/change/cancel', 'sched', {});
        expect(undone.status).toBe(200);
        expect(undone.body.data).toEqual(expect.objectContaining({ id: subscriptionId, plan_code: `business-${run}`, scheduled_change: null, payment_method: { type: 'card', brand: 'visa', last4: '4242', wallet: null, expired: false } }));
        const row = await ds.getRepository(Subscription).findOneByOrFail({ id: subscriptionId });
        expect(row).toEqual(expect.objectContaining({ price_id: bigPriceNow, scheduled_price_id: null }));
        expect((await ds.getRepository(SubscriptionChange).find({ where: { subscription_id: subscriptionId } })).map(change => change.status)).toEqual(['canceled']);
        expect(await ds.getRepository(Payment).count({ where: { user_id: ids.sched } })).toBe(paymentsBefore);
        const again = await post('/me/subscription/change/cancel', 'sched', {});
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual(expect.objectContaining({ reason: 'no_scheduled_change' }));
        expect((await ds.getRepository(AuditLog).find({ where: { action: 'subscription.change_canceled', entity_id: String(subscriptionId) } }))).toHaveLength(1);
        // Nothing to undo for someone with no subscription
        expect((await post('/me/subscription/change/cancel', 'buyer', {})).status).toBe(404);

        // The renewal after the undo charges the price it is on (3000), and the plan stays
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 1000), subscriptionId]);
        const { runSubscriptionMaintenance, paymentServices } = require('@TenshiJS/payments');
        await runSubscriptionMaintenance();
        await paymentServices().maintenance.chargeRenewal(subscriptionId);
        const renewal = await ds.getRepository(Payment).findOneOrFail({ where: { user_id: ids.sched, purpose: 'renewal' } });
        expect([renewal.amount, renewal.status]).toEqual([3000, 'succeeded']);
        expect(await ds.getRepository(Subscription).findOneByOrFail({ id: subscriptionId })).toEqual(expect.objectContaining({ price_id: bigPriceNow, plan_code: `business-${run}`, scheduled_price_id: null }));
    });

    it('a period publishes billing.period_started once, with its own id (gives the credits on it)', async () => {
        const ds = await Database.getInstance();
        const rows = await ds.getRepository(SubscriptionPeriod).find({ where: { owner_id: In(Object.values(ids)) } });
        expect(rows.length).toBeGreaterThanOrEqual(3);
        const byPeriod = new Map<number, number>();
        for (const event of periods) byPeriod.set(event.periodId, (byPeriod.get(event.periodId) ?? 0) + 1);
        expect([...byPeriod.values()].every(count => count === 1)).toBe(true);
        expect(periods[0]).toEqual(expect.objectContaining({ owner: { type: 'user', id: expect.any(String) }, organizationId: null, planCode: expect.any(String) }));
        // A used price is never edited (HTTP): archive it, a new one lives beside it
        const used = await api().put(`/plan_price/edit?id=${smallPrice}`).set(as('admin')).send({ amount: 1200, currency: 'USD', interval: 'month' });
        expect(used.status).toBe(409);
        expect((await post(`/plan_price/archive?id=${smallPrice}`, 'admin', {})).body.data.status).toBe('archived');
        const replacement = await post('/plan_price/add', 'admin', { plan_id: starter.id, amount: 1200, currency: 'USD', interval: 'month' });
        expect((await api().get(`/plan/get?id=${starter.id}`).set(as('admin'))).body.data.prices.map((price: any) => [price.id, price.status]))
            .toEqual([[smallPrice, 'archived'], [replacement.body.data.id, 'active']]);
        expect((await api().delete(`/plan/delete?id=${starter.id}`).set(as('admin'))).status).toBe(409);
        expect((await post(`/plan/archive?id=${starter.id}`, 'admin', {})).body.data.status).toBe('archived');
    });

    it('the admin answers: 404 and 400 for what does not exist or is badly written; a coupon nobody redeemed is edited and deleted', async () => {
        expect((await api().get('/plan/get?id=999999999').set(as('admin'))).status).toBe(404);
        expect((await api().get('/plan/get?id=abc').set(as('admin'))).status).toBe(400);
        expect((await api().put('/plan/edit?id=999999999').set(as('admin')).send({ name: 'x' })).status).toBe(404);
        expect((await post('/plan/archive?id=999999999', 'admin', {})).status).toBe(404);
        expect((await api().delete('/plan/delete?id=999999999').set(as('admin'))).status).toBe(404);
        expect((await post('/plan_price/archive?id=999999999', 'admin', {})).status).toBe(404);
        const spare = await post('/plan_price/add', 'admin', { plan_id: created.plans[1], amount: 500, currency: 'USD', interval: 'week', interval_count: 2 });
        expect((await api().put(`/plan_price/edit?id=${spare.body.data.id}`).set(as('admin')).send({ amount: 600, currency: 'USD', interval: 'week' })).body.data.amount).toBe(600);
        expect((await api().delete(`/plan_price/delete?id=${spare.body.data.id}`).set(as('admin'))).status).toBe(200);
        expect((await api().put(`/plan/edit?id=${created.plans[1]}`).set(as('admin')).send({ description: 'For teams', is_default: false })).body.data.description).toBe('For teams');

        const coupon = await post('/coupon/add', 'admin', { code: `FIVE${run}`.toUpperCase(), name: 'Five off', discount_type: 'amount', amount_off: 500, currency: 'USD' });
        created.coupons.push(coupon.body.data.id);
        expect((await post('/coupon/add', 'admin', { code: `FIVE${run}`.toUpperCase(), name: 'Again', discount_type: 'amount', amount_off: 500, currency: 'USD' })).status).toBe(409);
        expect((await api().get('/coupon/get_all').set(as('admin'))).body.data.map((item: any) => item.id)).toContain(coupon.body.data.id);
        expect((await api().get(`/coupon/get?id=${coupon.body.data.id}`).set(as('admin'))).body.data).toEqual(expect.objectContaining({ amount_off: 500, currency: 'USD', redeemed_count: 0 }));
        expect((await api().put(`/coupon/edit?id=${coupon.body.data.id}`).set(as('admin')).send({ name: 'Five', max_redemptions: 9 })).body.data).toEqual(expect.objectContaining({ name: 'Five', max_redemptions: 9 }));
        expect((await api().put(`/coupon/edit?id=${coupon.body.data.id}`).set(as('admin')).send({ amount_off: 900 })).status).toBe(400);
        expect((await api().get('/coupon/get?id=999999999').set(as('admin'))).status).toBe(404);
        expect((await post('/me/coupons/redeem', 'buyer', { code: 'NOPE-NOPE' }, newKey())).status).toBe(404);
        expect((await post('/me/coupons/redeem', 'buyer', {}, newKey())).status).toBe(400);
        expect((await api().delete(`/coupon/delete?id=${coupon.body.data.id}`).set(as('admin'))).status).toBe(200);
        expect((await post(`/coupon/archive?id=${coupon.body.data.id}`, 'admin', {})).status).toBe(404);
    });

    it('an admin resolves by hand a refund the provider did not answer (always audited)', async () => {
        const ds = await Database.getInstance();
        const paid = await ds.getRepository(Payment).findOneByOrFail({ user_id: ids.trial, status: 'succeeded' });
        const lost = await post(`/payments/${paid.id}/refund`, 'admin', { amount: 100, reason: 'fake_unreachable' }, newKey());
        expect(lost.status).toBe(200);
        expect(lost.body.info).toMatch(/being verified/);
        expect(lost.body.data.refund.status).toBe('unknown');
        const path = `/payments/${paid.id}/refunds/${lost.body.data.refund.id}/resolve`;
        expect((await post(path, 'trial', { status: 'failed' })).status).toBe(403);
        expect((await post(path, 'admin', { status: 'maybe' })).status).toBe(400);
        expect((await post(`/payments/${paid.id}/refunds/abc/resolve`, 'admin', { status: 'failed' })).status).toBe(400);
        const resolved = await post(path, 'admin', { status: 'failed', note: 'not in the dashboard' });
        expect(resolved.body.data.refund).toEqual(expect.objectContaining({ status: 'failed' }));
        expect((await post(path, 'admin', { status: 'failed' })).status).toBe(409);
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'payment.refund_resolved', entity_id: String(paid.id) } })).toBe(1);
        await ds.query('DELETE FROM refunds WHERE payment_id = ?', [paid.id]);
    });
});
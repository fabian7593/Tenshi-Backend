import fs from 'fs';
import path from 'path';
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
import { Coupon, CouponRedemption } from '@TenshiJS/entity/Coupon';
import { SubscriptionChange } from '@TenshiJS/entity/BillingRecords';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { paymentServices } from '@TenshiJS/payments';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { requiredConsents } from '../support/consents';

/*
    Paying the next period (POST /me/subscription/renew) charges what the notice says (subscription.renewal_due): the next price
    (the scheduled downgrade, if any), minus the coupon, minus the credit of the owner. One function (nextChargeOf) feeds the notice,
    the charge Tenshi makes by itself, the payment by hand and subscription.next_charge of GET /me/subscription. End to end with the
    fake provider:
      - pay early with a scheduled downgrade (another plan, and the same plan with another interval): what is charged, the plan and
        the price stay until the old end, and the job applies the downgrade then, with no charge, once, giving the credits of the new plan;
      - undoing a downgrade that is already paid answers 409 next_period_paid; one scheduled after paying early waits for the new end;
      - buying one more period of the plan it has, with a downgrade waiting, moves the downgrade to the end of what was paid;
      - /renew with credit, with a coupon, with both, with a coupon of 100 % and with credit that covers everything charges the
        same as the notice; the charge Tenshi makes by itself too;
      - next_charge in every case, null included; a repeated renewal with the same key charges once;
      - a change of plan "now" with the next period already paid: exact credit, or 409 next_period_paid when it cannot be known;
      - a body that follows the OpenAPI schema is not a 400 (/me/subscription/change, /privacy/consents/batch).
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['other', 'interval', 'undo', 'later', 'again', 'credit', 'coupon', 'free', 'covered', 'auto', 'nc', 'life', 'plain', 'idem', 'edge', 'edge2', 'contract'];
/** A date at a whole second (the columns keep no fraction). */
const whole = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);

describeWithDb('e2e: paying the next period charges what the notice says; next_charge; paid periods and changes of plan', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const planIds: number[] = [];
    const couponIds: number[] = [];
    const due: any[] = [];
    const periods: any[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = { notice: config.PLANS.RENEWAL_NOTICE_DAYS, mode: config.PLANS.TRIAL_PAYMENT_METHOD };
    const code = (name: string) => `${name}-${run}`;
    const price: Record<string, number> = {};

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
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        config.PLANS.RENEWAL_NOTICE_DAYS = 7;
        const makePlan = async (name: string, credits: Record<string, number> | null) => {
            const plan = await api().post('/plan/add').set(as('admin')).send({ code: code(name), name, ...(credits ? { credits } : {}) });
            expect(plan.status).toBe(200);
            planIds.push(plan.body.data.id);
            return plan.body.data.id as number;
        };
        const makePrice = async (key: string, planId: number, extra: Record<string, unknown>) => {
            const created = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: planId, currency: 'USD', ...extra });
            expect(created.status).toBe(200);
            price[key] = created.body.data.id;
        };
        const pro = await makePlan('pro', { ai: 500 });
        await makePrice('proMonth', pro, { amount: 2000, interval: 'month' });
        await makePrice('proYear', pro, { amount: 18000, interval: 'year' });
        const basic = await makePlan('basic', { ai: 100 });
        await makePrice('basicMonth', basic, { amount: 1000, interval: 'month' });
        const max = await makePlan('max', null);
        await makePrice('maxMonth', max, { amount: 5000, interval: 'month' });
        const life = await makePlan('life', null);
        await makePrice('lifeOnce', life, { amount: 9900, type: 'lifetime' });
        await makePlan('empty', null);
        const mine = (event: any) => Object.values(ids).includes(event.userId);
        eventBus.on('subscription.renewal_due', (event) => { if (mine(event)) due.push(event); }, { name: 'test:pay-ahead:due' });
        eventBus.on('billing.period_started', (event) => { if (mine(event)) periods.push(event); }, { name: 'test:pay-ahead:periods' });
    });

    afterAll(async () => {
        eventBus.off('subscription.renewal_due', 'test:pay-ahead:due');
        eventBus.off('billing.period_started', 'test:pay-ahead:periods');
        config.PLANS.RENEWAL_NOTICE_DAYS = saved.notice;
        config.PLANS.TRIAL_PAYMENT_METHOD = saved.mode;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]).catch(() => undefined);
            await ds.query('DELETE FROM refunds WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (couponIds.length > 0) {
            await ds.getRepository(CouponRedemption).delete({ coupon_id: In(couponIds) });
            await ds.getRepository(Coupon).delete({ id: In(couponIds) });
        }
        await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
        await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
        await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
        await ds.getRepository(Plan).delete({ id: In(planIds) });
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email', 'event:credits:period-grant']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const sql = async (query: string, params: unknown[]) => (await Database.getInstance()).query(query, params);
    const subscriptionOf = async (who: string) => (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ user_id: ids[who] });
    const mine = async (who: string) => (await api().get('/me/subscription').set(as(who))).body.data.subscription;
    const payments = async (who: string, purpose: string) => (await Database.getInstance()).getRepository(Payment).find({ where: { user_id: ids[who], purpose: purpose as any }, order: { id: 'ASC' } });
    const post = (path: string, who: string, body: Record<string, unknown>, key: string | null = newKey()) => {
        const call = api().post(path).set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send(body);
    };
    const card = { provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };
    const renew = (who: string, extra: Record<string, unknown> = {}, key: string | null = newKey()) => post('/me/subscription/renew', who, { ...card, ...extra }, key);
    const change = (who: string, priceKey: string, key: string | null = newKey()) => post('/me/subscription/change', who, { price_id: price[priceKey], ...card }, key);
    const maintenance = async () => {
        const { result, events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        return result;
    };
    /** Subscribes to [priceKey] (the fake card pays), and leaves the subscription paid by hand: no saved method. */
    const start = async (who: string, planName: string, priceKey: string) => {
        const answer = await post('/me/subscription', who, { plan_code: code(planName), price_id: price[priceKey], ...card });
        expect(answer.status).toBe(200);
        const sub = await subscriptionOf(who);
        await sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?', [sub.id]);
        return sub.id;
    };
    /** The period of [who] (and its record) started [startedAgo] ms ago and ends in [endsIn] ms. */
    const age = async (who: string, startedAgo: number, endsIn: number) => {
        const sub = await subscriptionOf(who);
        const from = whole(Date.now() - startedAgo);
        const to = whole(Date.now() + endsIn);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [from, to, sub.id]);
        await sql('UPDATE subscription_periods SET period_start = ?, period_end = ? WHERE subscription_id = ?', [from, to, sub.id]);
        return { from, to };
    };
    /** The old end arrives: the (paid) window starts [ago] ms ago and the scheduled change is due. */
    const oldEndArrives = async (id: number) => {
        const at = whole(Date.now() - 60_000);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [at, new Date(at.getTime() + 30 * DAY), id]);
        await sql("UPDATE subscription_changes SET effective_at = ? WHERE subscription_id = ? AND status = 'scheduled'", [at, id]);
        return at;
    };
    const startedOf = (who: string, filter: (event: any) => boolean) => periods.filter(event => event.userId === ids[who] && filter(event));
    const monthsMs = (from: Date, to: Date) => (new Date(to).getTime() - new Date(from).getTime()) / DAY;

    it('pay early with a scheduled downgrade to another plan: it charges the lower price, keeps the plan until the old end, and the job applies it once with the credits of the new plan', async () => {
        const id = await start('other', 'pro', 'proMonth');
        const { to: oldEnd } = await age('other', 25 * DAY, 5 * DAY);
        const down = await change('other', 'basicMonth');
        expect(down.status).toBe(200);
        expect(down.body.data.change).toEqual(expect.objectContaining({ kind: 'downgrade', status: 'scheduled', charge: 0 }));

        // What it will charge, before paying
        const next = { price_id: price.basicMonth, plan_code: code('basic'), quantity: null, amount: 1000, discount: 0, credit: 0, total: 1000, total_display: '10.00', currency: 'USD', interval: 'month', interval_count: 1, charged_by: 'customer' };
        const before = await mine('other');
        expect(before.next_charge).toEqual(next);
        expect(before.plan_code).toBe(code('pro'));

        const paid = await renew('other');
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: 1000, status: 'succeeded', purpose: 'renewal' }));
        const [payment] = await payments('other', 'renewal');
        expect(payment).toEqual(expect.objectContaining({ amount: 1000, plan_code: code('basic'), price_id: price.basicMonth, subscription_id: id, status: 'succeeded' }));

        // The plan and the price stay until the old end; the paid period starts there; the downgrade still waits and says when
        const row = await subscriptionOf('other');
        expect(row).toEqual(expect.objectContaining({ plan_code: code('pro'), price_id: price.proMonth, scheduled_price_id: price.basicMonth, status: 'active' }));
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());
        expect(monthsMs(oldEnd, row.current_period_end)).toBeGreaterThan(27);
        const shown = await mine('other');
        expect(shown).toEqual(expect.objectContaining({ plan_code: code('pro'), price: expect.objectContaining({ price_id: price.proMonth }) }));
        expect(shown.scheduled_change).toEqual(expect.objectContaining({ price_id: price.basicMonth, plan_code: code('basic'), applies_at: oldEnd.toISOString() }));
        expect(startedOf('other', event => event.planCode === code('basic'))).toHaveLength(0);

        // The old end arrives: the job applies it, with no charge, and the new plan gives its credits (one billing.period_started)
        await oldEndArrives(id);
        expect((await maintenance()).scheduledChangesApplied).toBeGreaterThanOrEqual(1);
        await maintenance();
        expect(await subscriptionOf('other')).toEqual(expect.objectContaining({ plan_code: code('basic'), price_id: price.basicMonth, scheduled_price_id: null, status: 'active' }));
        expect((await mine('other')).scheduled_change).toBeNull();
        expect((await payments('other', 'renewal')).map(item => item.amount)).toEqual([1000]);
        expect(await (await Database.getInstance()).getRepository(SubscriptionChange).find({ where: { subscription_id: id } })).toEqual([expect.objectContaining({ status: 'applied' })]);
        const started = startedOf('other', event => event.planCode === code('basic'));
        expect(started).toHaveLength(1);
        expect(started[0].priceId).toBe(price.basicMonth);
        // The next charge is the price it is on now
        expect((await mine('other')).next_charge).toEqual(expect.objectContaining({ price_id: price.basicMonth, plan_code: code('basic'), total: 1000 }));
    });

    it('pay early with a scheduled downgrade to the same plan with another interval: it charges the new interval, and the job applies it once', async () => {
        const id = await start('interval', 'pro', 'proMonth');
        const { to: oldEnd } = await age('interval', 25 * DAY, 5 * DAY);
        const quote = await api().get(`/me/subscription/change/quote?price_id=${price.proYear}`).set(as('interval'));
        expect(quote.body.data).toEqual(expect.objectContaining({ kind: 'downgrade', applies: 'period_end', charge_now: 0 }));
        expect((await change('interval', 'proYear')).status).toBe(200);
        expect((await mine('interval')).next_charge).toEqual(expect.objectContaining({ price_id: price.proYear, plan_code: code('pro'), amount: 18000, total: 18000, total_display: '180.00', interval: 'year' }));

        expect((await renew('interval')).body.data.payment).toEqual(expect.objectContaining({ amount: 18000, purpose: 'renewal' }));
        const row = await subscriptionOf('interval');
        expect(row).toEqual(expect.objectContaining({ plan_code: code('pro'), price_id: price.proMonth, scheduled_price_id: price.proYear }));
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());
        expect(monthsMs(oldEnd, row.current_period_end)).toBeGreaterThan(360);
        expect((await mine('interval')).scheduled_change).toEqual(expect.objectContaining({ price_id: price.proYear, applies_at: oldEnd.toISOString() }));

        await oldEndArrives(id);
        await maintenance();
        await maintenance();
        expect(await subscriptionOf('interval')).toEqual(expect.objectContaining({ plan_code: code('pro'), price_id: price.proYear, scheduled_price_id: null }));
        expect((await payments('interval', 'renewal')).map(item => item.amount)).toEqual([18000]);
        expect(startedOf('interval', event => event.priceId === price.proYear)).toHaveLength(1);
    });

    it('undoing a downgrade whose period is paid answers 409 next_period_paid, and so does scheduling another one; a downgrade scheduled after paying waits for the new end and is undone', async () => {
        const id = await start('undo', 'pro', 'proMonth');
        await age('undo', 25 * DAY, 5 * DAY);
        expect((await change('undo', 'basicMonth')).status).toBe(200);
        expect((await renew('undo')).status).toBe(200);
        const undone = await post('/me/subscription/change/cancel', 'undo', {});
        expect(undone.status).toBe(409);
        expect(undone.body.data).toEqual(expect.objectContaining({ reason: 'next_period_paid' }));
        expect((await subscriptionOf('undo')).scheduled_price_id).toBe(price.basicMonth);
        // Another lower price is the same: the paid period is the one of the first downgrade
        const another = await change('undo', 'proYear');
        expect(another.status).toBe(409);
        expect(another.body.data).toEqual(expect.objectContaining({ reason: 'next_period_paid' }));
        expect((await subscriptionOf('undo')).scheduled_price_id).toBe(price.basicMonth);
        expect(id).toBeGreaterThan(0);

        // Paid early with nothing waiting: the downgrade comes after, and applies at the NEW end (the paid period is the old plan's)
        await start('later', 'pro', 'proMonth');
        await age('later', 25 * DAY, 5 * DAY);
        expect((await renew('later')).status).toBe(200);
        expect((await payments('later', 'renewal')).map(item => item.amount)).toEqual([2000]);
        const afterPaying = await subscriptionOf('later');
        const down = await change('later', 'basicMonth');
        expect(down.status).toBe(200);
        expect((await mine('later')).scheduled_change).toEqual(expect.objectContaining({ price_id: price.basicMonth, applies_at: new Date(afterPaying.current_period_end).toISOString() }));
        expect((await post('/me/subscription/change/cancel', 'later', {})).status).toBe(200);
        expect((await subscriptionOf('later')).scheduled_price_id).toBeNull();
    });

    it('buying one more period of the plan it has, with a downgrade waiting: it pays that plan, and the downgrade moves to the end of what was paid', async () => {
        const id = await start('again', 'pro', 'proMonth');
        const { to: oldEnd } = await age('again', 25 * DAY, 5 * DAY);
        expect((await change('again', 'basicMonth')).status).toBe(200);
        const bought = await post('/me/subscription', 'again', { plan_code: code('pro'), price_id: price.proMonth, ...card });
        expect(bought.status).toBe(200);
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: 2000, status: 'succeeded' }));
        const row = await subscriptionOf('again');
        expect(row).toEqual(expect.objectContaining({ id, plan_code: code('pro'), price_id: price.proMonth, scheduled_price_id: price.basicMonth }));
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());
        const newEnd = new Date(row.current_period_end).toISOString();
        expect((await mine('again')).scheduled_change).toEqual(expect.objectContaining({ price_id: price.basicMonth, applies_at: newEnd }));

        // The old end arrives: the paid period of Pro starts, and the downgrade keeps waiting for its end
        await sql('UPDATE subscriptions SET current_period_start = ? WHERE id = ?', [whole(Date.now() - 60_000), id]);
        await maintenance();
        expect(await subscriptionOf('again')).toEqual(expect.objectContaining({ plan_code: code('pro'), price_id: price.proMonth, scheduled_price_id: price.basicMonth }));
        expect(startedOf('again', event => event.planCode === code('basic'))).toHaveLength(0);
        expect((await mine('again')).scheduled_change).toEqual(expect.objectContaining({ applies_at: newEnd }));
    });

    it('/renew charges the same as the notice: with credit, with a coupon, with both, and what Tenshi charges by itself is the same', async () => {
        // Credit
        await start('credit', 'pro', 'proMonth');
        await age('credit', 25 * DAY, 5 * DAY);
        await sql('UPDATE subscriptions SET credit_balance = 700 WHERE user_id = ?', [ids.credit]);
        await maintenance();
        const notice = due.filter(event => event.userId === ids.credit);
        expect(notice).toHaveLength(1);
        expect(notice[0].amount).toBe(1300);
        expect((await mine('credit')).next_charge).toEqual(expect.objectContaining({ amount: 2000, discount: 0, credit: 700, total: 1300, total_display: '13.00' }));
        const paid = await renew('credit');
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: notice[0].amount, purpose: 'renewal' }));
        expect(Number((await subscriptionOf('credit')).credit_balance)).toBe(0);

        // A coupon of 20 % for ever and a credit of 300
        const coupon = await post('/coupon/add', 'admin', { code: `PA20${run}`.toUpperCase().slice(0, 50), name: 'Twenty', discount_type: 'percent', percent_off: 20, duration: 'forever' }, null);
        expect(coupon.status).toBe(200);
        couponIds.push(coupon.body.data.id);
        const couponCode = coupon.body.data.code;
        await start('coupon', 'pro', 'proMonth');
        expect((await post('/me/coupons/redeem', 'coupon', { code: couponCode })).status).toBe(200);
        await age('coupon', 25 * DAY, 5 * DAY);
        await sql('UPDATE subscriptions SET credit_balance = 300 WHERE user_id = ?', [ids.coupon]);
        await maintenance();
        const couponNotice = due.filter(event => event.userId === ids.coupon);
        expect(couponNotice).toHaveLength(1);
        expect(couponNotice[0].amount).toBe(1300);
        expect((await mine('coupon')).next_charge).toEqual(expect.objectContaining({ amount: 2000, discount: 400, credit: 300, total: 1300 }));
        const couponPaid = await renew('coupon');
        expect(couponPaid.body.data.payment).toEqual(expect.objectContaining({ amount: 1300, purpose: 'renewal' }));
        const [couponPayment] = await payments('coupon', 'renewal');
        expect(Number(couponPayment.discount_amount)).toBe(400);
        expect(Number((await subscriptionOf('coupon')).credit_balance)).toBe(0);

        // What Tenshi charges by itself (a saved method) is the same: the downgrade that waits and the credit
        await start('auto', 'pro', 'proMonth');
        await age('auto', 31 * DAY, -1000);
        await sql('UPDATE subscriptions SET payment_method_ref = ?, credit_balance = 200, scheduled_price_id = ? WHERE user_id = ?', [FAKE_TOKENS.SUCCESS, price.basicMonth, ids.auto]);
        await sql("INSERT INTO subscription_changes (subscription_id, user_id, from_price_id, to_price_id, kind, status, credit, charge, effective_at, created_date) " +
                  "SELECT id, user_id, ?, ?, 'downgrade', 'scheduled', 0, 0, current_period_end, NOW() FROM subscriptions WHERE user_id = ?", [price.proMonth, price.basicMonth, ids.auto])
            .catch(() => undefined);
        await maintenance();
        await paymentServices().maintenance.chargeRenewal((await subscriptionOf('auto')).id);
        const [automatic] = await payments('auto', 'renewal');
        expect(automatic).toEqual(expect.objectContaining({ amount: 800, plan_code: code('basic'), status: 'succeeded' }));
    });

    it('a total of 0 (a coupon of 100 %, or credit that covers everything) renews with no payment; the credit used leaves the balance', async () => {
        const coupon = await post('/coupon/add', 'admin', { code: `PA100${run}`.toUpperCase().slice(0, 50), name: 'Free', discount_type: 'percent', percent_off: 100, duration: 'forever' }, null);
        expect(coupon.status).toBe(200);
        couponIds.push(coupon.body.data.id);
        await start('free', 'pro', 'proMonth');
        expect((await post('/me/coupons/redeem', 'free', { code: coupon.body.data.code })).status).toBe(200);
        const { to: freeEnd } = await age('free', 25 * DAY, 5 * DAY);
        expect((await mine('free')).next_charge).toEqual(expect.objectContaining({ amount: 2000, discount: 2000, total: 0, total_display: '0.00' }));
        const paidFree = await renew('free');
        expect(paidFree.status).toBe(200);
        expect(await payments('free', 'renewal')).toHaveLength(0);
        const freed = await subscriptionOf('free');
        expect(new Date(freed.current_period_start).getTime()).toBe(freeEnd.getTime());
        expect(monthsMs(freeEnd, freed.current_period_end)).toBeGreaterThan(27);

        await start('covered', 'pro', 'proMonth');
        await age('covered', 25 * DAY, 5 * DAY);
        await sql('UPDATE subscriptions SET credit_balance = 5000 WHERE user_id = ?', [ids.covered]);
        expect((await mine('covered')).next_charge).toEqual(expect.objectContaining({ amount: 2000, credit: 2000, total: 0 }));
        expect((await renew('covered')).status).toBe(200);
        expect(await payments('covered', 'renewal')).toHaveLength(0);
        expect(Number((await subscriptionOf('covered')).credit_balance)).toBe(3000);
    });

    it('next_charge: the next price in every case, who charges it, and null when cancelled at the end, on a lifetime price, or with no price', async () => {
        const id = await start('nc', 'pro', 'proMonth');
        expect((await mine('nc')).next_charge).toEqual({ price_id: price.proMonth, plan_code: code('pro'), quantity: null, amount: 2000, discount: 0, credit: 0, total: 2000, total_display: '20.00', currency: 'USD', interval: 'month', interval_count: 1, charged_by: 'customer' });
        // A scheduled downgrade is the next price
        expect((await change('nc', 'basicMonth')).status).toBe(200);
        expect((await mine('nc')).next_charge).toEqual(expect.objectContaining({ price_id: price.basicMonth, total: 1000 }));
        expect((await post('/me/subscription/change/cancel', 'nc', {})).status).toBe(200);
        // It ends at the period end: nothing more is charged
        expect((await post('/me/subscription/cancel', 'nc', {})).status).toBe(200);
        expect((await mine('nc')).next_charge).toBeNull();
        expect((await post('/me/subscription/resume', 'nc', {})).status).toBe(200);
        expect((await mine('nc')).next_charge).not.toBeNull();
        // The provider renews it (2.1v): the same number, charged by the provider; with no price of its own nobody here knows how much
        await sql('UPDATE subscriptions SET provider_subscription_id = ? WHERE id = ?', [`sub_${run}`, id]);
        expect((await mine('nc')).next_charge).toEqual(expect.objectContaining({ price_id: price.proMonth, total: 2000, charged_by: 'provider' }));
        await sql('UPDATE subscriptions SET price_id = NULL WHERE id = ?', [id]);
        expect((await mine('nc')).next_charge).toBeNull();
        await sql('UPDATE subscriptions SET price_id = ?, provider_subscription_id = NULL WHERE id = ?', [price.proMonth, id]);
        // No price at all (the plan has none)
        await sql('UPDATE subscriptions SET plan_code = ?, price_id = NULL WHERE id = ?', [code('empty'), id]);
        expect((await mine('nc')).next_charge).toBeNull();
        await sql('UPDATE subscriptions SET plan_code = ?, price_id = ? WHERE id = ?', [code('pro'), price.proMonth, id]);

        // A lifetime price is paid once
        const life = await post('/me/subscription', 'life', { plan_code: code('life'), price_id: price.lifeOnce, ...card });
        expect(life.status).toBe(200);
        expect((await mine('life')).next_charge).toBeNull();
        // Someone with no subscription has no subscription (and so no next charge)
        expect((await api().get('/me/subscription').set(as('plain'))).body.data.subscription).toBeNull();
    });

    it('a repeated renewal with the same key charges once; the same key with another body is 422', async () => {
        const id = await start('idem', 'pro', 'proMonth');
        const { to: oldEnd } = await age('idem', 25 * DAY, 5 * DAY);
        const key = `${run}-renew-once`;
        const answers = await Promise.all(Array.from({ length: 5 }, () => renew('idem', {}, key)));
        expect(answers.map(answer => answer.status)).toEqual([200, 200, 200, 200, 200]);
        expect((await renew('idem', {}, key)).status).toBe(200);
        expect((await payments('idem', 'renewal')).map(item => [item.amount, item.status])).toEqual([[2000, 'succeeded']]);
        const row = await subscriptionOf('idem');
        expect(row.id).toBe(id);
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());
        expect(monthsMs(oldEnd, row.current_period_end)).toBeLessThan(32);
        expect((await renew('idem', { payment_method_token: FAKE_TOKENS.DECLINE }, key)).status).toBe(422);
        expect((await payments('idem', 'renewal'))).toHaveLength(1);
        // No key, no charge
        expect((await renew('idem', {}, null)).status).toBe(400);
    });

    it('change the plan now with the next period already paid: the credit is exact (what is left of the period plus the paid one), or 409 next_period_paid when it cannot be known', async () => {
        await start('edge', 'pro', 'proMonth');
        const { from, to } = await age('edge', 10 * DAY, 20 * DAY);
        expect((await renew('edge')).status).toBe(200);
        const quote = await api().get(`/me/subscription/change/quote?price_id=${price.maxMonth}`).set(as('edge'));
        expect(quote.status).toBe(200);
        // 20 of 30 days of 2000 are left (1333) and the paid period (2000) is all unused
        const left = Math.floor(2000 * (to.getTime() - Date.now()) / (to.getTime() - from.getTime()));
        expect(Math.abs(quote.body.data.credit - (left + 2000))).toBeLessThanOrEqual(2);
        expect(quote.body.data).toEqual(expect.objectContaining({ kind: 'upgrade', applies: 'now', charge_now: 5000 - quote.body.data.credit }));
        const changed = await change('edge', 'maxMonth');
        expect(changed.status).toBe(200);
        const [charge] = await payments('edge', 'change');
        expect(Math.abs(charge.amount - quote.body.data.charge_now)).toBeLessThanOrEqual(2);
        expect(await subscriptionOf('edge')).toEqual(expect.objectContaining({ plan_code: code('max'), price_id: price.maxMonth }));

        // The period in course is not recorded: the credit cannot be known, so the change is refused (and nothing is charged)
        await start('edge2', 'pro', 'proMonth');
        await age('edge2', 10 * DAY, 20 * DAY);
        expect((await renew('edge2')).status).toBe(200);
        await sql('DELETE FROM subscription_periods WHERE subscription_id = ?', [(await subscriptionOf('edge2')).id]);
        const refusedQuote = await api().get(`/me/subscription/change/quote?price_id=${price.maxMonth}`).set(as('edge2'));
        expect(refusedQuote.status).toBe(409);
        expect(refusedQuote.body.data).toEqual(expect.objectContaining({ reason: 'next_period_paid' }));
        const refused = await change('edge2', 'maxMonth');
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'next_period_paid' }));
        expect(await payments('edge2', 'change')).toHaveLength(0);
        expect((await subscriptionOf('edge2')).plan_code).toBe(code('pro'));
    });

    it('a body that follows the OpenAPI schema is not a 400: /me/subscription/change and /privacy/consents/batch', async () => {
        // The generated contract of the repository (another test keeps it equal to what the code makes today)
        const document = JSON.parse(fs.readFileSync(path.join(__dirname, '../../openapi.json'), 'utf8'));
        const bodyOf = (path: string) => document.paths[path].post.requestBody.content['application/json'].schema;
        const changeSchema = bodyOf('/me/subscription/change');
        expect(changeSchema.properties.price_id.type).toBe('integer');
        expect(Object.keys(changeSchema.properties)).toEqual(expect.arrayContaining(['price_id', 'provider', 'flow', 'payment_method_token', 'manual_method']));
        const batchSchema = bodyOf('/privacy/consents/batch');
        expect(batchSchema.properties.consents).toEqual(expect.objectContaining({ type: 'array', maxItems: 20 }));
        expect(Object.keys(batchSchema.properties.consents.items.properties)).toEqual(['type', 'version']);
        // No nullable keyword anywhere in the document (OpenAPI 3.1 writes type: [..., "null"])
        expect(JSON.stringify(document)).not.toContain('"nullable"');
        expect(document.paths['/app/capabilities'].get.responses['200'].content['application/json'].schema.properties.data.properties.billing).toBeDefined();

        await start('contract', 'pro', 'proMonth');
        const compliant = await post('/me/subscription/change', 'contract', { price_id: price.basicMonth, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS, manual_method: 'bank_transfer' });
        expect(compliant.status).not.toBe(400);
        const consents = await api().post('/privacy/consents/batch').set(as('contract')).send({ consents: requiredConsents() });
        expect(consents.status).toBe(200);
        expect((await api().post('/privacy/consents/batch').set(as('contract')).send({ consents: Array.from({ length: 21 }, () => requiredConsents()[0]) })).status).toBe(400);
    });
});

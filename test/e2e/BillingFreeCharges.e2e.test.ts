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
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { paymentServices } from '@TenshiJS/payments';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    A charge of 0 (a coupon of 100 %, or credit that covers everything) answers its Idempotency-Key like a payment does, and a period
    paid before the end of the previous one starts when its date comes. End to end with the fake provider:
      - POST /me/subscription/renew with credit that covers all, or with a coupon of 100 % for ever: the same key again renews nothing
        (no second period, no payment, no second use of the credit); the same key with another body is 422; two requests at the same
        moment renew once;
      - POST /me/subscription with a coupon of 100 %, twice with the same key: one period;
      - the renewal Tenshi makes by itself when the total is 0: two runs of the job renew once;
      - a period paid ahead has no row and publishes no billing.period_started until its date; the job starts it once; a change of plan
        "now" after paying ahead leaves no row of the period that never began.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['credit', 'forever', 'body', 'sub', 'job', 'race', 'ahead', 'chg'];
/** A date at a whole second (the columns keep no fraction). */
const whole = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);

describeWithDb('e2e: charges of 0 answer their Idempotency-Key; a period paid ahead starts when its date comes', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const planIds: number[] = [];
    const couponIds: number[] = [];
    const periods: any[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = { notice: config.PLANS.RENEWAL_NOTICE_DAYS, mode: config.PLANS.TRIAL_PAYMENT_METHOD };
    const code = (name: string) => `${name}-${run}`;
    const price: Record<string, number> = {};
    let freeCoupon = '';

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
        const max = await makePlan('max', { ai: 900 });
        await makePrice('maxMonth', max, { amount: 5000, interval: 'month' });
        const coupon = await api().post('/coupon/add').set(as('admin')).set('Idempotency-Key', newKey())
            .send({ code: `FC100${run}`.toUpperCase().slice(0, 50), name: 'Free', discount_type: 'percent', percent_off: 100, duration: 'forever' });
        expect(coupon.status).toBe(200);
        couponIds.push(coupon.body.data.id);
        freeCoupon = coupon.body.data.code;
        const mine = (event: any) => Object.values(ids).includes(event.userId);
        eventBus.on('billing.period_started', (event) => { if (mine(event)) periods.push(event); }, { name: 'test:free-charges:periods' });
    });

    afterAll(async () => {
        eventBus.off('billing.period_started', 'test:free-charges:periods');
        config.PLANS.RENEWAL_NOTICE_DAYS = saved.notice;
        config.PLANS.TRIAL_PAYMENT_METHOD = saved.mode;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM subscription_free_charges WHERE user_id IN (?) OR owner_id IN (?)', [userIds, userIds]);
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
    const payments = async (who: string) => (await Database.getInstance()).getRepository(Payment).find({ where: { user_id: ids[who] }, order: { id: 'ASC' } });
    const freeRows = async (who: string) => sql('SELECT * FROM subscription_free_charges WHERE owner_id = ? ORDER BY id', [ids[who]]);
    const periodRows = async (who: string) => sql('SELECT * FROM subscription_periods WHERE subscription_id = ? ORDER BY period_start', [(await subscriptionOf(who)).id]);
    const post = (path: string, who: string, body: Record<string, unknown>, key: string | null = newKey()) => {
        const call = api().post(path).set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send(body);
    };
    const card = { provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };
    const renew = (who: string, extra: Record<string, unknown> = {}, key: string | null = newKey()) => post('/me/subscription/renew', who, { ...card, ...extra }, key);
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
    const startedOf = (who: string, filter: (event: any) => boolean = () => true) => periods.filter(event => event.userId === ids[who] && filter(event));
    const monthDays = (from: Date, to: Date) => (new Date(to).getTime() - new Date(from).getTime()) / DAY;

    it('credit that covers everything: the same key again renews nothing and starts no payment; another body with the key is 422', async () => {
        await start('credit', 'pro', 'proMonth');
        const { to: oldEnd } = await age('credit', 25 * DAY, 5 * DAY);
        await sql('UPDATE subscriptions SET credit_balance = 2000 WHERE user_id = ?', [ids.credit]);
        const key = `${run}-credit-once`;
        const first = await renew('credit', {}, key);
        expect(first.status).toBe(200);
        expect(first.body.data.payment).toBeNull();
        const renewed = await subscriptionOf('credit');
        expect(Number(renewed.credit_balance)).toBe(0);
        expect(new Date(renewed.current_period_start).getTime()).toBe(oldEnd.getTime());
        const paidEnd = new Date(renewed.current_period_end).getTime();
        expect(monthDays(oldEnd, renewed.current_period_end)).toBeGreaterThan(27);

        // The balance is 0 now: without the key it would be a payment of 2000. With the key it answers the first one
        const again = await renew('credit', {}, key);
        expect(again.status).toBe(200);
        expect(again.body.data.payment).toBeNull();
        expect(again.body.data.subscription).toEqual(expect.objectContaining({ plan_code: code('pro'), current_period_end: new Date(paidEnd).toISOString() }));
        expect(await payments('credit')).toHaveLength(1); // the payment that started the subscription
        expect(new Date((await subscriptionOf('credit')).current_period_end).getTime()).toBe(paidEnd);

        // The record of the charge of 0
        const rows = await freeRows('credit');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(expect.objectContaining({
            purpose: 'renewal', plan_code: code('pro'), price_id: price.proMonth, user_id: ids.credit, idempotency_key: `${ids.credit}:${key}`,
            subscription_id: renewed.id,
        }));
        expect([Number(rows[0].amount), Number(rows[0].discount), Number(rows[0].credit)]).toEqual([2000, 0, 2000]);
        expect(new Date(rows[0].period_start).getTime()).toBe(oldEnd.getTime());
        expect(new Date(rows[0].period_end).getTime()).toBe(paidEnd);

        // The same key with another body is refused, and nothing changes
        const other = await renew('credit', { manual_method: 'bank_transfer' }, key);
        expect(other.status).toBe(422);
        expect(new Date((await subscriptionOf('credit')).current_period_end).getTime()).toBe(paidEnd);
        expect(await freeRows('credit')).toHaveLength(1);
    });

    it('a coupon of 100 % for ever: the same key renews one period, another key renews the next', async () => {
        await start('forever', 'pro', 'proMonth');
        const { to: oldEnd } = await age('forever', 25 * DAY, 5 * DAY);
        expect((await post('/me/coupons/redeem', 'forever', { code: freeCoupon })).status).toBe(200);
        const key = `${run}-forever-once`;
        expect((await renew('forever', {}, key)).status).toBe(200);
        const first = await subscriptionOf('forever');
        expect(new Date(first.current_period_start).getTime()).toBe(oldEnd.getTime());
        expect((await renew('forever', {}, key)).status).toBe(200);
        expect((await renew('forever', {}, key)).status).toBe(200);
        const still = await subscriptionOf('forever');
        expect(new Date(still.current_period_end).getTime()).toBe(new Date(first.current_period_end).getTime());
        expect(await freeRows('forever')).toHaveLength(1);
        expect(await payments('forever')).toHaveLength(1);

        // A new key is a new renewal: one more period after the paid one
        expect((await renew('forever')).status).toBe(200);
        const next = await subscriptionOf('forever');
        expect(new Date(next.current_period_start).getTime()).toBe(new Date(first.current_period_end).getTime());
        expect(await freeRows('forever')).toHaveLength(2);
    });

    it('the same key with another body is 422 and renews nothing (coupon of 100 %)', async () => {
        await start('body', 'pro', 'proMonth');
        await age('body', 25 * DAY, 5 * DAY);
        expect((await post('/me/coupons/redeem', 'body', { code: freeCoupon })).status).toBe(200);
        const key = `${run}-body`;
        expect((await renew('body', {}, key)).status).toBe(200);
        const end = new Date((await subscriptionOf('body')).current_period_end).getTime();
        expect((await renew('body', { payment_method_token: FAKE_TOKENS.DECLINE }, key)).status).toBe(422);
        expect(new Date((await subscriptionOf('body')).current_period_end).getTime()).toBe(end);
        expect(await freeRows('body')).toHaveLength(1);
    });

    it('subscribing with a coupon of 100 % twice with the same key starts one period', async () => {
        const key = `${run}-subscribe-free`;
        const body = { plan_code: code('pro'), price_id: price.proMonth, coupon_code: freeCoupon, ...card };
        const first = await post('/me/subscription', 'sub', body, key);
        expect(first.status).toBe(200);
        expect(first.body.data.payment).toBeNull();
        const started = await subscriptionOf('sub');
        expect(started.status).toBe('active');
        const end = new Date(started.current_period_end).getTime();
        const second = await post('/me/subscription', 'sub', body, key);
        expect(second.status).toBe(200);
        expect(second.body.data.subscription).toEqual(expect.objectContaining({ plan_code: code('pro') }));
        expect(new Date((await subscriptionOf('sub')).current_period_end).getTime()).toBe(end);
        expect(await payments('sub')).toHaveLength(0);
        expect(await freeRows('sub')).toHaveLength(1);
        expect(await periodRows('sub')).toHaveLength(1);
        expect(startedOf('sub')).toHaveLength(1);
        // Another body with the same key
        expect((await post('/me/subscription', 'sub', { ...body, price_id: undefined }, key)).status).toBe(422);
        expect(new Date((await subscriptionOf('sub')).current_period_end).getTime()).toBe(end);
    });

    it('the renewal Tenshi makes by itself with a total of 0: two runs of the job renew once', async () => {
        const id = await start('job', 'pro', 'proMonth');
        const { from, to } = await age('job', 31 * DAY, -1000);
        expect((await post('/me/coupons/redeem', 'job', { code: freeCoupon })).status).toBe(200);
        await sql('UPDATE subscriptions SET payment_method_ref = ? WHERE id = ?', [FAKE_TOKENS.SUCCESS, id]);
        await paymentServices().maintenance.chargeRenewal(id);
        const renewed = await subscriptionOf('job');
        // The old end had passed: the period starts now (a late renewal)
        expect(new Date(renewed.current_period_start).getTime()).toBeGreaterThanOrEqual(to.getTime());
        const end = new Date(renewed.current_period_end).getTime();
        expect(end).toBeGreaterThan(Date.now());
        const rows = await freeRows('job');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(expect.objectContaining({ user_id: null, purpose: 'renewal', idempotency_key: `renewal:${id}:${to.toISOString()}` }));

        // A second run that still sees the old end (it read the subscription before the first one finished) renews nothing
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [from, to, id]);
        await paymentServices().maintenance.chargeRenewal(id);
        const after = await subscriptionOf('job');
        expect(new Date(after.current_period_end).getTime()).toBe(to.getTime());
        expect(await freeRows('job')).toHaveLength(1);
        expect(await payments('job')).toHaveLength(1);
    });

    it('two requests at the same moment with the same key renew once', async () => {
        await start('race', 'pro', 'proMonth');
        const { to: oldEnd } = await age('race', 25 * DAY, 5 * DAY);
        await sql('UPDATE subscriptions SET credit_balance = 2000 WHERE user_id = ?', [ids.race]);
        const key = `${run}-race`;
        const answers = await Promise.all(Array.from({ length: 4 }, () => renew('race', {}, key)));
        expect(answers.map(answer => answer.status)).toEqual([200, 200, 200, 200]);
        const row = await subscriptionOf('race');
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());
        expect(monthDays(oldEnd, row.current_period_end)).toBeLessThan(32);
        expect(Number(row.credit_balance)).toBe(0);
        expect(await freeRows('race')).toHaveLength(1);
        expect(await payments('race')).toHaveLength(1);
    });

    it('a period paid ahead has no row and no billing.period_started until its date; the job starts it once', async () => {
        const id = await start('ahead', 'pro', 'proMonth');
        const { to: oldEnd } = await age('ahead', 25 * DAY, 5 * DAY);
        expect(await periodRows('ahead')).toHaveLength(1);
        const startedBefore = startedOf('ahead').length;
        const paid = await renew('ahead');
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: 2000, status: 'succeeded' }));
        const row = await subscriptionOf('ahead');
        expect(new Date(row.current_period_start).getTime()).toBe(oldEnd.getTime());

        // Paid, but it has not begun: no row, no event, and the job has nothing to start
        expect(await periodRows('ahead')).toHaveLength(1);
        expect(startedOf('ahead')).toHaveLength(startedBefore);
        await maintenance();
        expect(await periodRows('ahead')).toHaveLength(1);
        expect(startedOf('ahead')).toHaveLength(startedBefore);

        // Its date comes
        const at = whole(Date.now() - 60_000);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [at, new Date(at.getTime() + 30 * DAY), id]);
        expect((await maintenance()).periodsStarted).toBeGreaterThanOrEqual(1);
        expect(await periodRows('ahead')).toHaveLength(2);
        const events = startedOf('ahead', event => new Date(event.periodStart).getTime() === at.getTime());
        expect(events).toHaveLength(1);
        expect(events[0]).toEqual(expect.objectContaining({ planCode: code('pro'), priceId: price.proMonth, subscriptionId: id }));

        // A second run starts nothing more
        await maintenance();
        expect(await periodRows('ahead')).toHaveLength(2);
        expect(startedOf('ahead', event => new Date(event.periodStart).getTime() === at.getTime())).toHaveLength(1);
    });

    it('paying ahead and then changing the plan now leaves no row of the period that never began, and its credits were never given', async () => {
        await start('chg', 'pro', 'proMonth');
        const { to: oldEnd } = await age('chg', 10 * DAY, 20 * DAY);
        expect((await renew('chg')).status).toBe(200);
        const changed = await post('/me/subscription/change', 'chg', { price_id: price.maxMonth, ...card });
        expect(changed.status).toBe(200);
        expect(await subscriptionOf('chg')).toEqual(expect.objectContaining({ plan_code: code('max'), price_id: price.maxMonth }));
        await maintenance();
        const rows = await periodRows('chg');
        // The first period and the one the change started now: never the one that was paid ahead (it starts where the first ended)
        expect(rows).toHaveLength(2);
        expect(rows.some((period: any) => new Date(period.period_start).getTime() === oldEnd.getTime())).toBe(false);
        expect(startedOf('chg', event => new Date(event.periodStart).getTime() === oldEnd.getTime())).toHaveLength(0);
        expect(startedOf('chg', event => event.planCode === code('max'))).toHaveLength(1);
    });
});

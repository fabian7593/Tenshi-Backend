import { eventBus } from '@TenshiJS/events/EventBus';
import { paymentServices } from '@TenshiJS/payments';
import { renewalDueNotice, trialEndingNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, TRANSFER, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: the credit or a coupon of the company covers its whole next period, so there is nothing to pay and it renews by itself (ADR 0033),
    whether it pays by hand or with a saved card: never late, never ended with its credit intact. A credit that covers a part changes nothing, and
    one its owner canceled ends. The notices before say that there is nothing to pay. It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: nothing to pay for the next period', () => {
    let world: MoneyWorld;
    const prices: Record<string, number> = {};
    const PEOPLE = ['hand', 'part', 'card', 'coupon', 'canceled', 'trial', 'late', 'queued', 'told', 'stripe'];
    const code = `FREE-${run}`.toUpperCase();
    const heard: Array<{ name: string; event: any }> = [];
    const NAMES = ['subscription.renewal_due', 'subscription.trial_ending', 'subscription.renewal_failed', 'billing.period_started', 'subscription.resumed'] as const;

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        prices.huge = await world.addPrice(await world.addPlan(`money-huge-${run}`, 'Huge'), { amount: 20000 });
        prices.teamYen = await world.inCurrency('JPY', () => world.addPrice(world.planIds[0], { amount: 900, currency: 'JPY', per_seat: true }));
        prices.bigTrial = await world.addPrice(world.planIds[1], { amount: 9000, trial_days: 14 });
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code, name: 'Always free', discount_type: 'percent', percent_off: 100, duration: 'forever' });
        expect(coupon.status).toBe(200);
        world.couponIds.push(coupon.body.data.id);
        for (const name of NAMES) eventBus.on(name, (event: any) => { heard.push({ name, event }); }, { name: `test:${run}:${name}` });
    });
    afterAll(async () => {
        for (const name of NAMES) eventBus.off(name, `test:${run}:${name}`);
        await world.close();
    });

    const huge = () => ({ plan_code: `money-huge-${run}`, price_id: prices.huge });
    const next = async (who: string) => (await world.api().get('/me/subscription').set(world.as(who))).body.data.subscription.next_charge;
    const credit = (who: string, amount: number) => world.sql('UPDATE subscriptions SET credit_balance = ? WHERE current_owner = ?', [amount, world.orgs[who]]);
    const told = (who: string, name: typeof NAMES[number]) => heard.filter(item => item.name === name && (item.event.organizationId === world.orgs[who])).map(item => item.event);
    /** The period of [who] ended an hour ago, and the job ran (twice: nothing is done again). */
    const ends = async (who: string) => {
        const [, end] = await world.age(who, 30 * DAY, -3_600_000);
        await world.maintenance();
        await world.maintenance();
        return end;
    };
    /** [who] is on its next period, that started when the job ran (like the one a card pays), once, and nothing was charged. */
    const renewed = async (who: string, end: Date, payments: number) => {
        const row = await world.lastSubscriptionOf(who);
        expect([row.status, row.past_due_since]).toEqual(['active', null]);
        const start = new Date(row.current_period_start);
        expect(start.getTime()).toBeGreaterThanOrEqual(end.getTime());
        expect(start.getTime()).toBeLessThanOrEqual(Date.now());
        expect(new Date(row.current_period_end).getTime()).toBeGreaterThan(Date.now() + 25 * DAY);
        expect(await world.paymentsOf(who)).toHaveLength(payments);
        // The first period and this one, each with the credits of its plan once
        expect(told(who, 'billing.period_started')).toHaveLength(2);
        expect(told(who, 'subscription.renewal_failed')).toHaveLength(0);
        return row;
    };

    it('paid by hand, 200.00 a month and 250.00 of credit: it renews, and 50.00 are left', async () => {
        await world.buy('hand', huge());
        await world.byHand('hand');
        await credit('hand', 25000);
        expect(await next('hand')).toEqual(expect.objectContaining({ amount: 20000, credit: 20000, total: 0, charged_by: 'none' }));
        const row = await renewed('hand', await ends('hand'), 1);
        expect(Number(row.credit_balance)).toBe(5000);
        // The 50.00 do not cover the next one: it is paid, as always
        expect(await next('hand')).toEqual(expect.objectContaining({ credit: 5000, total: 15000, charged_by: 'customer' }));
    });

    it('the credit covers a part: as before, it waits for its payment and the credit is not touched', async () => {
        await world.buy('part', huge());
        await world.byHand('part');
        await credit('part', 10000);
        expect(await next('part')).toEqual(expect.objectContaining({ total: 10000, charged_by: 'customer' }));
        await ends('part');
        expect(await world.subscriptionOf('part')).toEqual(expect.objectContaining({ status: 'past_due', credit_balance: '10000' }));
    });

    it('with a saved card: the same, and the card is not charged', async () => {
        await world.buy('card', huge());
        expect(await next('card')).toEqual(expect.objectContaining({ charged_by: 'saved_method' }));
        await credit('card', 20000);
        expect(await next('card')).toEqual(expect.objectContaining({ total: 0, charged_by: 'none' }));
        const row = await renewed('card', await ends('card'), 1);
        expect([Number(row.credit_balance), row.payment_method_ref]).toEqual([0, CARD.payment_method_token]);
        expect((await next('card')).charged_by).toBe('saved_method');
    });

    it('a coupon of 100 %, in yen, with the fewer seats that waited for the end of the period', async () => {
        await world.buy('coupon', { plan_code: world.plans.team, price_id: prices.teamYen, quantity: 3 });
        await world.byHand('coupon');
        expect((await world.post('/me/subscription/seats', 'coupon', { ...CARD, quantity: 2 })).body.data.change.status).toBe('scheduled');
        expect((await world.post('/me/coupons/redeem', 'coupon', { code })).status).toBe(200);
        expect(await next('coupon')).toEqual(expect.objectContaining({ quantity: 2, amount: 1800, discount: 1800, total: 0, currency: 'JPY', charged_by: 'none' }));
        const row = await renewed('coupon', await ends('coupon'), 1);
        expect([row.quantity, row.scheduled_price_id]).toEqual([2, null]);
    });

    it('its owner canceled it: it ends, and the credit stays his', async () => {
        await world.buy('canceled', huge());
        await world.byHand('canceled');
        await credit('canceled', 25000);
        expect((await world.api().post('/me/subscription/cancel').set(world.as('canceled'))).status).toBe(200);
        expect(await next('canceled')).toBeNull();
        await ends('canceled');
        const row = await world.lastSubscriptionOf('canceled');
        expect([row.status, Number(row.credit_balance)]).toEqual(['canceled', 25000]);
    });

    it('the end of a free trial: the plan goes on, and the notice says that there is nothing to pay', async () => {
        expect((await world.post('/me/subscription', 'trial', { plan_code: world.plans.big, price_id: prices.bigTrial, trial: true })).body.data.subscription.status).toBe('trialing');
        expect((await world.post('/me/coupons/redeem', 'trial', { code })).status).toBe(200);
        expect(await next('trial')).toEqual(expect.objectContaining({ total: 0, charged_by: 'none' }));
        await world.age('trial', 13 * DAY, DAY);
        await world.maintenance();
        expect(told('trial', 'subscription.trial_ending')).toEqual([expect.objectContaining({ cardMode: 'end', chargeAmount: 0, currency: 'USD' })]);
        await renewed('trial', await ends('trial'), 0);
    });

    it('one that is already late renews as soon as a credit covers it, and does not end with its credit intact', async () => {
        await world.buy('late', huge());
        await world.byHand('late');
        await ends('late');
        expect((await world.subscriptionOf('late')).status).toBe('past_due');
        expect((await next('late')).charged_by).toBe('customer');
        await credit('late', 20000);
        await world.maintenance();
        const row = await world.subscriptionOf('late');
        expect([row.status, Number(row.credit_balance), row.past_due_since]).toEqual(['active', 0, null]);
        // A late one its owner canceled never renews: it ends when its grace is over
        await world.age('late', 30 * DAY, -3_600_000);
        await world.maintenance();
        await credit('late', 25000);
        await world.sql("UPDATE subscriptions SET cancel_at_period_end = 1, past_due_since = past_due_since - INTERVAL 30 DAY WHERE current_owner = ?", [world.orgs.late]);
        await world.maintenance();
        const ended = await world.lastSubscriptionOf('late');
        expect([ended.status, Number(ended.credit_balance)]).toEqual(['expired', 25000]);
    });

    it('canceled while its renewal waited in the queue: the card is not charged', async () => {
        await world.buy('queued', huge());
        await world.age('queued', 30 * DAY, -60_000);
        await world.sql('UPDATE subscriptions SET cancel_at_period_end = 1 WHERE current_owner = ?', [world.orgs.queued]);
        await paymentServices().maintenance.chargeRenewal((await world.subscriptionOf('queued')).id);
        expect(await world.paymentsOf('queued')).toHaveLength(1);
    });

    it('its provider renews it: nothing changes, the provider charges', async () => {
        await world.renewedByStripe('stripe', { plan_code: world.plans.big, price_id: world.prices.big }, `sub_${run}_stripe`);
        expect(await next('stripe')).toEqual(expect.objectContaining({ total: 9000, charged_by: 'provider' }));
    });

    it('the notice of the period that ends says that there is nothing to pay, and asks for nothing', async () => {
        await world.buy('told', huge());
        await world.byHand('told');
        await credit('told', 25000);
        await world.age('told', 25 * DAY, 5 * DAY);
        await world.maintenance();
        expect(told('told', 'subscription.renewal_due')).toEqual([expect.objectContaining({ amount: 0, currency: 'USD', reminder: false })]);
        // Undoing a cancel does not ask for a payment either
        expect((await world.api().post('/me/subscription/cancel').set(world.as('told'))).status).toBe(200);
        expect((await world.api().post('/me/subscription/resume').set(world.as('told'))).status).toBe(200);
        expect(told('told', 'subscription.resumed')).toEqual([expect.objectContaining({ paidByHand: false })]);
        // Paying by hand before its end works the same (it costs nothing)
        expect((await world.post('/me/subscription/renew', 'told', TRANSFER)).body.data.payment).toBeNull();
    });

    it('the texts in the five languages: no amount, no button, nothing to pay', () => {
        const due = renewalDueNotice('Pro', '2026-06-10T12:00:00Z', 0, 'USD', false, 'https://front.example.com/billing', 'UTC', 5);
        const last = renewalDueNotice('Pro', '2026-06-10T12:00:00Z', 0, 'USD', true, 'https://front.example.com/billing', 'UTC', 5);
        const trial = trialEndingNotice('Pro', '2026-06-10T12:00:00Z', 'UTC', 5, { cardMode: 'end', chargeAmount: 0, currency: 'USD' });
        expect([due.button, last.button, trial.button]).toEqual([undefined, undefined, undefined]);
        const NOTHING = { en: 'nothing to pay', es: 'nada que pagar', 'pt-BR': 'nada a pagar', ja: 'お支払いは必要ありません', 'zh-CN': '无需付款' };
        for (const [language, words] of Object.entries(NOTHING)) {
            for (const notice of [due, last, trial]) {
                const text = (notice.texts as any)[language];
                expect(text.message).toContain(words);
                expect(`${text.subject} ${text.message} ${text.short ?? ''}`).not.toMatch(/\{|0[.,]00|\$/);
            }
        }
        expect(due.texts.en.subject).toBe('Your Pro plan renews by itself on June 10, 2026');
    });
});

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';

/*
    End to end: GET /me/subscription/quote says what POST /me/subscription charges, with the same code (ADR 0033). Each case asks for the quote,
    buys the same thing, and compares the numbers. The quote writes nothing. And next_charge says what the provider that renews by itself will
    charge. It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: the quote of a purchase is what the purchase charges', () => {
    let world: MoneyWorld;
    const PEOPLE = ['plain', 'seats', 'coupon', 'part', 'all', 'trial', 'card', 'again', 'euro', 'errors', 'provider', 'declined'];
    const CODE = `QUOTE${run}`.toUpperCase().slice(0, 40);
    let trialPrice: number;
    const team = (quantity: number) => ({ plan_code: world.plans.team, price_id: world.prices.month, quantity });
    const big = () => ({ plan_code: world.plans.big, price_id: world.prices.big });

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code: CODE, name: 'Half', discount_type: 'percent', percent_off: 50, duration: 'once' });
        world.couponIds.push(coupon.body.data.id);
        trialPrice = (await world.api().post('/plan_price/add').set(world.as('root'))
            .send({ plan_id: world.planIds[1], type: 'recurring', currency: 'USD', interval: 'month', amount: 9000, trial_days: 14 })).body.data.id;
    });
    afterAll(async () => { await world.close(); });

    const ask = (who: string, query: Record<string, unknown>) => world.api().get('/me/subscription/quote').query(query).set(world.as(who));
    const quoteOf = async (who: string, query: Record<string, unknown>) => {
        const answer = await ask(who, query);
        expect({ who, status: answer.status, message: answer.body.message }).toEqual(expect.objectContaining({ who, status: 200 }));
        return answer.body.data;
    };
    /** The owner has [amount] of credit and no subscription */
    const giveCredit = (who: string, amount: number) => world.sql(
        "INSERT INTO subscriptions (user_id, tenant_id, current_owner, plan_code, price_id, credit_balance, status, current_period_start, current_period_end, canceled_at, ended_at) " +
        "VALUES (?, ?, NULL, ?, ?, ?, 'canceled', NOW(), NOW(), NOW(), NOW())", [world.ids[who], world.orgs[who], world.plans.team, world.prices.month, amount]);
    const near = (date: string | Date, expected: string | Date | number) =>
        expect(Math.abs(new Date(date).getTime() - new Date(expected).getTime())).toBeLessThan(60_000);

    /** Asks for the quote of [what] and buys it: the total is the one of the payment (0: no payment), and the dates are the ones of the subscription. */
    async function sameAsBought(who: string, what: Record<string, unknown>, expected: Record<string, unknown>) {
        const quote = await quoteOf(who, what);
        expect(quote).toEqual(expect.objectContaining(expected));
        expect(quote.subtotal - quote.discount - quote.credit).toBe(quote.total);
        const bought = await world.buy(who, what);
        expect({ who, charged: bought.payment?.amount ?? 0, currency: bought.payment?.currency ?? quote.currency }).toEqual({ who, charged: quote.total, currency: quote.currency });
        const subscription = await world.subscriptionOf(who);
        near(quote.period_start, subscription.current_period_start);
        near(quote.period_end, subscription.current_period_end);
        return quote;
    }

    it('a plain price, 5 seats, a coupon, and a balance that covers a part or everything', async () => {
        const plain = await sameAsBought('plain', big(), {
            plan_code: world.plans.big, price_id: world.prices.big, currency: 'USD', unit_amount: 9000, unit_amount_display: '90.00', quantity: null, subtotal: 9000, subtotal_display: '90.00',
            discount: 0, discount_display: '0.00', coupon_code: null, credit: 0, credit_display: '0.00', total: 9000, total_display: '90.00', renews_current: false, trial: null,
        });
        expect(new Date(plain.period_end).getTime() - new Date(plain.period_start).getTime()).toBeGreaterThan(27 * DAY);
        await sameAsBought('seats', team(5), { unit_amount: 700, quantity: 5, subtotal: 3500, total: 3500, total_display: '35.00' });
        await sameAsBought('coupon', { ...team(4), coupon_code: CODE }, { subtotal: 2800, discount: 1400, discount_display: '14.00', coupon_code: CODE, total: 1400 });
        await giveCredit('part', 2500);
        await sameAsBought('part', big(), { subtotal: 9000, credit: 2500, credit_display: '25.00', total: 6500, total_display: '65.00' });
        await giveCredit('all', 12000);
        await sameAsBought('all', big(), { credit: 9000, total: 0, total_display: '0.00' });
        expect(await world.creditOf('all')).toBe(3000);
    });

    it('a free trial: nothing now, and what the first charge will be and when, with the coupon', async () => {
        const trial = { plan_code: world.plans.big, price_id: trialPrice, coupon_code: CODE };
        const quote = await quoteOf('trial', trial);
        expect(quote).toEqual(expect.objectContaining({ subtotal: 9000, discount: 4500, total: 0, total_display: '0.00',
            trial: { days: 14, first_charge_at: expect.any(String), first_charge: 4500, first_charge_display: '45.00' } }));
        near(quote.trial.first_charge_at, Date.now() + 14 * DAY);
        // The period this purchase pays is the first one after the trial
        expect(quote.period_start).toBe(quote.trial.first_charge_at);
        const started = await world.buy('trial', trial);
        expect(started.payment).toBeNull();
        const { subscription } = (await world.api().get('/me/subscription').set(world.as('trial'))).body.data;
        expect(subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
        near(subscription.trial_ends_at, quote.trial.first_charge_at);
        expect(subscription.next_charge.total).toBe(quote.trial.first_charge);

        // The same when the card is asked for first: its payment is of 0
        const plans = ConfigManager.getInstance().getConfig().PLANS;
        const before = plans.TRIAL_PAYMENT_METHOD;
        plans.TRIAL_PAYMENT_METHOD = 'start';
        try {
            const carded = { plan_code: world.plans.big, price_id: trialPrice };
            const asked = await quoteOf('card', carded);
            expect(asked).toEqual(expect.objectContaining({ total: 0, trial: expect.objectContaining({ days: 14, first_charge: 9000 }) }));
            expect((await world.buy('card', carded)).payment.amount).toBe(0);
        } finally {
            plans.TRIAL_PAYMENT_METHOD = before;
        }
        // It had its trial: buying now is charged, and the quote says so
        expect(await quoteOf('trial', { plan_code: world.plans.team, quantity: 1 })).toEqual(expect.objectContaining({ trial: null }));
    });

    it('the plan it has again pays the next period; in another currency it starts again, and the money of the two never mixes', async () => {
        await world.buy('again', team(2));
        const { current_period_end: end } = await world.subscriptionOf('again');
        const next = await quoteOf('again', { price_id: world.prices.month });
        expect(next).toEqual(expect.objectContaining({ renews_current: true, quantity: 2, total: 1400 }));
        near(next.period_start, end);
        await sameAsBought('again', { plan_code: world.plans.team, price_id: world.prices.month }, { renews_current: true, quantity: 2, total: 1400 });

        await world.buy('euro', big());
        const first = await world.subscriptionOf('euro');
        const euros = { plan_code: world.plans.big, price_id: world.prices.bigEuro };
        await sameAsBought('euro', euros, { currency: 'EUR', total: 8000, total_display: '80.00', credit: 0, renews_current: false });
        const second = await world.subscriptionOf('euro');
        expect(second.id).not.toBe(first.id);
        // The month of 90.00 dollars it had just paid is its credit, in dollars
        const { owner_credit: credit } = (await world.api().get('/me/subscription').set(world.as('euro'))).body.data;
        expect(credit).toEqual([expect.objectContaining({ currency: 'USD' })]);
        expect(credit[0].amount).toBeGreaterThanOrEqual(8999);
    });

    it('a coupon typed again after a card that was declined is the same one: the quote and the second payment have it, and it is counted once', async () => {
        const used = async () => (await world.sql('SELECT redeemed_count AS used, (SELECT COUNT(*) FROM coupon_redemptions WHERE coupon_id = coupons.id AND user_id = ?) AS mine FROM coupons WHERE code = ?',
            [world.ids.declined, CODE]))[0];
        const before = await used();
        const what = { ...big(), coupon_code: CODE };
        expect(await quoteOf('declined', what)).toEqual(expect.objectContaining({ discount: 4500, total: 4500 }));
        const declined = await world.post('/me/subscription', 'declined', { ...CARD, ...what, payment_method_token: FAKE_TOKENS.DECLINE });
        expect(declined.body.data?.payment?.status).toBe('failed');
        // The same screen, with the coupon still written: it was "You already redeemed this coupon" before
        expect(await quoteOf('declined', what)).toEqual(expect.objectContaining({ discount: 4500, total: 4500, coupon_code: CODE }));
        const coupon = await world.api().get('/me/coupons/quote').query({ code: CODE, price_id: world.prices.big }).set(world.as('declined'));
        expect([coupon.status, coupon.body.data?.total]).toEqual([200, 4500]);
        const paid = await world.buy('declined', what);
        expect([paid.payment.status, paid.payment.amount]).toEqual(['succeeded', 4500]);
        const after = await used();
        expect([Number(after.used) - Number(before.used), Number(after.mine)]).toEqual([1, 1]);
        // Used now: typed once more, it is refused as always
        expect((await ask('declined', what)).body.data).toEqual(expect.objectContaining({ reason: 'limit_reached' }));
    });

    it('it writes nothing, and refuses what the purchase refuses', async () => {
        const counts = async () => (await world.sql(
            'SELECT (SELECT COUNT(*) FROM payments WHERE user_id = ?) AS payments, (SELECT COUNT(*) FROM coupon_redemptions WHERE user_id = ?) AS redemptions, (SELECT COUNT(*) FROM subscriptions WHERE user_id = ?) AS subscriptions, ' +
            '(SELECT COUNT(*) FROM billing_trials WHERE user_id = ?) AS trials, (SELECT redeemed_count FROM coupons WHERE code = ?) AS used', [...Array(4).fill(world.ids.errors), CODE]))[0];
        const before = await counts();
        await quoteOf('errors', { ...team(3), coupon_code: CODE });
        await quoteOf('errors', { plan_code: world.plans.big, price_id: trialPrice });
        expect(await counts()).toEqual(before);

        const refused: Array<Record<string, unknown>> = [
            { plan_code: 'no-such-plan' }, { plan_code: world.plans.big, price_id: world.prices.month }, { ...big(), quantity: 3 }, { ...team(1), quantity: 0 }, { ...big(), coupon_code: 'NO-SUCH-CODE' },
        ];
        // Two people are in: one seat is not enough
        await world.sql('INSERT INTO organization_members (organization_id, user_id, role_code, status) VALUES (?, ?, ?, ?)',
            [world.orgs.errors, world.ids.plain, ConfigManager.getInstance().getConfig().ROLES.CLIENT_ROLE, 'active']);
        refused.push(team(1));
        for (const what of refused) {
            const quote = await ask('errors', what);
            const purchase = await world.post('/me/subscription', 'errors', { ...CARD, ...what });
            expect({ what, status: quote.status, message: quote.body.message, data: quote.body.data ?? null })
                .toEqual({ what, status: purchase.status, message: purchase.body.message, data: purchase.body.data ?? null });
            expect(quote.status).toBeGreaterThanOrEqual(400);
        }
        expect((await ask('errors', {})).status).toBe(400);
        expect((await ask('errors', { price_id: 999999999 })).status).toBe(400);
        const key = { 'x-api-key': world.as('errors')['x-api-key'] };
        // Nobody without a session, the same answer as the purchase
        const outside = await world.api().get('/me/subscription/quote').query(big()).set(key);
        const bought = await world.api().post('/me/subscription').set({ ...key, 'Idempotency-Key': `${run}-nobody` }).send({ ...CARD, ...big() });
        expect([outside.status, outside.body.message]).toEqual([bought.status, bought.body.message]);
        expect(outside.status).toBeGreaterThanOrEqual(400);
        // A person of the company with no right to pay gets the 403 of the purchase
        const inside = (await world.api().post('/me/organization').set(world.as('plain')).send({ organization_id: world.orgs.errors })).body.data.access_token;
        const member = { ...key, authorization: `Bearer ${inside}` };
        expect((await world.api().get('/me/subscription/quote').query(big()).set(member)).status).toBe(403);
        expect((await world.api().post('/me/subscription').set({ ...member, 'Idempotency-Key': `${run}-member` }).send({ ...CARD, ...big() })).status).toBe(403);
    });

    it('next_charge says what the provider that renews by itself will charge, and who charges it', async () => {
        const mine = async () => (await world.api().get('/me/subscription').set(world.as('provider'))).body.data.subscription;
        const subscriptionId = `sub_next_${run}`;
        await world.renewedByStripe('provider', team(5), subscriptionId);
        const { next_charge: next, ...subscription } = await mine();
        expect(subscription.renews_automatically).toBe(true);
        expect(next).toEqual(expect.objectContaining({ price_id: world.prices.month, quantity: 5, amount: 3500, discount: 0, credit: 0, total: 3500, total_display: '35.00', currency: 'USD', charged_by: 'provider' }));

        // What Stripe charges next is that amount
        const start = Math.floor(new Date(subscription.current_period_end).getTime() / 1000);
        await world.stripeSays('invoice.paid', { id: `in_next_${run}`, subscription: subscriptionId, amount_paid: next.total, currency: 'usd', billing_reason: 'subscription_cycle',
                                                 lines: { data: [{ period: { start, end: start + 30 * 86_400 } }] } });
        const payments = await world.paymentsOf('provider');
        expect(Number(payments[payments.length - 1].amount)).toBe(next.total);

        // One with no price of its own (older than the prices): nobody here knows what the provider charges
        await world.sql('UPDATE subscriptions SET price_id = NULL WHERE current_owner = ?', [world.orgs.provider]);
        expect((await mine()).next_charge).toBeNull();
        await world.sql('UPDATE subscriptions SET price_id = ?, cancel_at_period_end = 1 WHERE current_owner = ?', [world.prices.month, world.orgs.provider]);
        expect((await mine()).next_charge).toBeNull();

        // The others say it too: Tenshi charges the saved card, or the customer pays
        const { next_charge: byCard } = (await world.api().get('/me/subscription').set(world.as('seats'))).body.data.subscription;
        expect(byCard).toEqual(expect.objectContaining({ total: 3500, charged_by: 'saved_method' }));
        await world.sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE current_owner = ?', [world.orgs.seats]);
        const { next_charge: byHand } = (await world.api().get('/me/subscription').set(world.as('seats'))).body.data.subscription;
        expect(byHand).toEqual(expect.objectContaining({ total: 3500, charged_by: 'customer' }));
    });
});

import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, CHECKOUT, DAY, MoneyWorld, TRANSFER, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: which purchase stays when the money arrives days after it was asked (ADR 0033).
      - Another price of the plan bought during its free trial is what the company has, whenever it is approved: before the trial ends (its time starts
        then), after it, and with the first month paid in between.
      - Of two purchases the LAST ONE THAT WAS ASKED stays, in whatever order they are approved, and what is not used of the other one is a credit.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: the purchase that stays', () => {
    let world: MoneyWorld;
    const prices: Record<string, number> = {};
    const PEOPLE = ['before', 'after', 'month', 'seats', 'open', 'undone', 'raised', 'life1', 'life2', 'year1', 'year2', 'team1', 'team2', 'trial', 'free', 'change', 'given'];
    const code = `ALL-${run}`.toUpperCase();

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        const [team, big] = world.planIds;
        prices.bigTrial = await world.addPrice(big, { amount: 9000, trial_days: 14 });
        prices.bigYear = await world.addPrice(big, { amount: 90000, interval: 'year' });
        prices.life = await world.addPrice(big, { type: 'lifetime', amount: 50000, interval: undefined });
        prices.teamTrial = await world.addPrice(team, { amount: 700, per_seat: true, trial_days: 14 });
        prices.teamYenYear = await world.inCurrency('JPY', () => world.addPrice(team, { amount: 9000, currency: 'JPY', per_seat: true, interval: 'year' }));
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code, name: 'All', discount_type: 'percent', percent_off: 100, duration: 'once' });
        expect(coupon.status).toBe(200);
        world.couponIds.push(coupon.body.data.id);
    });
    afterAll(async () => { await world.close(); });

    const big = (price: number) => ({ plan_code: world.plans.big, price_id: price });
    const team = (quantity: number, price: number = world.prices.month) => ({ plan_code: world.plans.team, price_id: price, quantity });
    const mine = async (who: string) => (await world.api().get('/me/subscription').set(world.as(who))).body.data;
    const asks = async (who: string, what: Record<string, unknown>, how: Record<string, unknown> = TRANSFER) => world.paymentOf(await world.post('/me/subscription', who, { ...how, ...what }));
    const approve = async (payment: any) => expect((await world.review(payment.id, 'approve')).status).toBe(200);
    const near = (amount: number, expected: number) => expect({ amount, near: Math.abs(amount - expected) <= 1 ? expected : 'no' }).toEqual({ amount, near: expected });
    /** [payment] was asked [days] days ago. */
    const askedAgo = (payment: any, days: number) => world.sql('UPDATE payments SET created_date = created_date - INTERVAL ? DAY WHERE id = ?', [days, payment.id]);
    const startsTrial = async (who: string, what: Record<string, unknown>) => {
        const answer = await world.post('/me/subscription', who, { ...what, trial: true });
        expect([answer.status, answer.body.data?.subscription?.status]).toEqual([200, 'trialing']);
    };
    /** The 14 days of [who] are over, and the job ran. */
    const trialEnds = async (who: string) => {
        await world.age(who, 14 * DAY + 3_600_000, -3_600_000);
        await world.maintenance();
        expect((await world.subscriptionOf(who)).status).toBe('past_due');
    };
    /** [who] is on the price [price], active, until [days] days from now (a day more or less). */
    const has = async (who: string, price: number, days: number | null) => {
        const row = await world.subscriptionOf(who);
        expect({ status: row.status, price: Number(row.price_id) }).toEqual({ status: 'active', price });
        if (days !== null) expect(Math.abs((new Date(row.current_period_end).getTime() - Date.now()) / DAY - days)).toBeLessThan(3);
        return row;
    };

    describe('another price of the plan, bought during its free trial', () => {
        it('approved before the trial ends: the year starts when the trial ends', async () => {
            await startsTrial('before', big(prices.bigTrial));
            const year = await asks('before', big(prices.bigYear));
            expect(Number(year.amount)).toBe(90000);
            await approve(year);
            await has('before', prices.bigYear, 365 + 14);
            expect(await world.creditOf('before')).toBe(0);
        });

        it('approved when the trial had already ended: the year starts then, and nothing is left as a credit', async () => {
            await startsTrial('after', big(prices.bigTrial));
            const year = await asks('after', big(prices.bigYear));
            // What it has is another price: it is a purchase, not a renewal of it
            expect(year.purpose).toBe('subscription');
            await trialEnds('after');
            await approve(year);
            await has('after', prices.bigYear, 365);
            expect(await world.creditOf('after')).toBe(0);
            expect(await world.errorsWith(year.reference)).toBe(0);
        });

        it('approved after the first month was paid: the year stays, and the month not used is a credit', async () => {
            await startsTrial('month', big(prices.bigTrial));
            const year = await asks('month', big(prices.bigYear));
            await trialEnds('month');
            expect((await world.post('/me/subscription/renew', 'month', CARD)).status).toBe(200);
            await has('month', prices.bigTrial, 30);
            await approve(year);
            await has('month', prices.bigYear, 365);
            near(await world.creditOf('month'), 9000);
        });

        it('the same with seats, and in another currency with no cents', async () => {
            await startsTrial('seats', team(3, prices.teamTrial));
            const year = await asks('seats', team(3, prices.teamYenYear));
            expect([Number(year.amount), year.currency]).toEqual([27000, 'JPY']);
            await trialEnds('seats');
            await approve(year);
            expect((await has('seats', prices.teamYenYear, 365)).quantity).toBe(3);
            expect((await mine('seats')).subscription.next_charge).toEqual(expect.objectContaining({ amount: 27000, total: 27000, currency: 'JPY' }));
            expect(await world.creditOf('seats')).toBe(0);
        });

        it('one that was already open before this rule (it was written as a renewal): the same', async () => {
            await startsTrial('open', big(prices.bigTrial));
            const year = await asks('open', big(prices.bigYear));
            await world.sql("UPDATE payments SET purpose = 'renewal', subscription_id = ? WHERE id = ?", [(await world.subscriptionOf('open')).id, year.id]);
            await trialEnds('open');
            await approve(year);
            await has('open', prices.bigYear, 365);
            expect(await world.creditOf('open')).toBe(0);
        });

        it('a real renewal at the price of a downgrade that was undone since is still a credit', async () => {
            await world.buy('undone', team(3));
            await world.byHand('undone');
            await world.age('undone', 25 * DAY, 5 * DAY);
            // The year costs less for the same time: it waits for the end of the period
            expect((await world.post('/me/subscription/change', 'undone', { ...CARD, price_id: world.prices.year, quantity: 3 })).body.data.change.status).toBe('scheduled');
            const year = await world.paymentOf(await world.post('/me/subscription/renew', 'undone', TRANSFER));
            expect([year.purpose, Number(year.price_id), Number(year.amount)]).toEqual(['renewal', world.prices.year, 21000]);
            expect((await world.post('/me/subscription/change/cancel', 'undone', {})).status).toBe(200);
            await approve(year);
            await has('undone', world.prices.month, 5);
            expect(await world.creditOf('undone')).toBe(21000);
        });

        it('more seats taken during the trial after it was asked: the money of the fewer ones is a credit', async () => {
            await startsTrial('raised', team(2, prices.teamTrial));
            const year = await asks('raised', team(2, world.prices.year));
            await askedAgo(year, 1);
            expect((await world.post('/me/subscription/seats', 'raised', { ...CARD, quantity: 5 })).body.data.change.status).toBe('applied');
            await trialEnds('raised');
            await approve(year);
            expect(await world.subscriptionOf('raised')).toEqual(expect.objectContaining({ price_id: prices.teamTrial, quantity: 5 }));
            expect(await world.creditOf('raised')).toBe(14000);
        });
    });

    describe('two purchases that wait for their money', () => {
        const pairs: Array<[string, string, () => Record<string, unknown>, () => number, number]> = [
            ['life', 'for life', () => big(prices.life), () => prices.life, 50000],
            ['year', 'the year of the same plan', () => big(prices.bigYear), () => prices.bigYear, 90000],
            ['team', 'a smaller plan', () => team(3), () => world.prices.month, 2100],
        ];
        for (const [name, title, what, price, amount] of pairs) {
            for (const order of ['1', '2']) {
                it(`a month of Big asked first and ${title} the day after, approved ${order === '1' ? 'in that order' : 'the other way round'}: the last one asked stays`, async () => {
                    const who = `${name}${order}`;
                    const month = await asks(who, big(world.prices.big));
                    const last = await asks(who, what());
                    expect([Number(month.amount), Number(last.amount)]).toEqual([9000, amount]);
                    await askedAgo(month, 3);
                    await askedAgo(last, 2);
                    for (const payment of order === '1' ? [month, last] : [last, month]) await approve(payment);
                    await has(who, price(), null);
                    near(await world.creditOf(who), 9000);
                });
            }
        }

        it('a free trial that started since is not a purchase: the year that was asked before it stays', async () => {
            const year = await asks('trial', big(prices.bigYear));
            await askedAgo(year, 1);
            await startsTrial('trial', big(prices.bigTrial));
            await approve(year);
            await has('trial', prices.bigYear, 365 + 14);
            expect(await world.creditOf('trial')).toBe(0);
        });

        it('a purchase that a coupon covered (no payment) counts as the last one', async () => {
            const first = await asks('free', big(world.prices.big));
            await askedAgo(first, 1);
            await world.buy('free', { ...team(2), coupon_code: code });
            await approve(first);
            await has('free', world.prices.month, null);
            expect(await world.creditOf('free')).toBe(9000);
        });

        it('a change asked before the purchase and paid before it does not take its place', async () => {
            await world.buy('change', team(2));
            await world.byHand('change');
            const change = await world.paymentOf(await world.post('/me/subscription/change', 'change', { ...TRANSFER, price_id: world.prices.big }));
            await askedAgo(change, 2);
            await world.sql('UPDATE subscription_changes SET created_date = created_date - INTERVAL 2 DAY WHERE payment_id = ?', [change.id]);
            const year = await asks('change', big(prices.bigYear));
            await askedAgo(year, 1);
            await approve(change);
            await has('change', world.prices.big, null);
            await approve(year);
            await has('change', prices.bigYear, 365);
            near(await world.creditOf('change'), 9000);
        });

        it('one its owner canceled never takes the place of what it took afterwards, even if its provider says that it was paid', async () => {
            const first = await asks('given', team(2));
            const second = await asks('given', big(world.prices.big), CHECKOUT);
            await askedAgo(first, 2);
            await askedAgo(second, 1);
            expect((await world.api().post(`/me/payments/${second.id}/cancel`).set(world.as('given')).send({})).status).toBe(200);
            await approve(first);
            expect((await world.fakeSays('payment.succeeded', second)).status).toBe('processed');
            await has('given', world.prices.month, null);
            expect(await world.creditOf('given')).toBe(9000);
        });
    });
});

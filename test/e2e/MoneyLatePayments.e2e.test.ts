import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, CHECKOUT, DAY, MoneyWorld, TRANSFER, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: a payment that arrives late (a bank transfer approved days after, a page that was canceled and the provider says it was paid) gives
    what it bought only while that still makes sense (ADR 0033). When the owner decided something else in the meantime, its money is a credit:
      - a renewal, or a purchase, never takes a company down from the plan, the price or the seats it has now;
      - of two changes paid for the same starting point, the first one applies;
      - while the company is suspended its time stands still, so a payment approved then gives neither fewer nor more days.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: payments that arrive late', () => {
    let world: MoneyWorld;
    let hugePlan: string;
    const prices: Record<string, number> = {};
    const PEOPLE = ['up', 'seatsup', 'more', 'yearly', 'other', 'cheaper', 'better', 'same', 'two', 'ten', 'plans', 'rest', 'ended', 'bought', 'frozen', 'plain', 'shifted'];
    const team = (quantity: number) => ({ plan_code: world.plans.team, price_id: world.prices.month, quantity });
    const big = () => ({ plan_code: world.plans.big, price_id: world.prices.big });

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        hugePlan = `money-huge-${run}`;
        const id = await world.addPlan(hugePlan, 'Huge');
        prices.huge = await world.addPrice(id, { amount: 20000 });
        prices.pro = await world.addPrice(id, { amount: 1500, per_seat: true });
    });
    afterAll(async () => { await world.close(); });

    const mine = async (who: string) => (await world.api().get('/me/subscription').set(world.as(who))).body.data;
    const change = (who: string, price: number, how: Record<string, unknown> = CARD, more: Record<string, unknown> = {}) => world.post('/me/subscription/change', who, { ...how, price_id: price, ...more });
    const seats = (who: string, quantity: number, how: Record<string, unknown> = CARD) => world.post('/me/subscription/seats', who, { ...how, quantity });
    const cancel = async (who: string, payment: any) => expect((await world.api().post(`/me/payments/${payment.id}/cancel`).set(world.as(who)).send({})).status).toBe(200);
    const changesOf = async (who: string): Promise<string[]> => (await world.sql('SELECT c.status FROM subscription_changes c JOIN subscriptions s ON s.id = c.subscription_id WHERE s.tenant_id = ? ORDER BY c.id', [world.orgs[who]]))
        .map((row: any) => row.status);
    const near = (amount: number, expected: number) => expect({ amount, near: Math.abs(amount - expected) <= 1 ? expected : 'no' }).toEqual({ amount, near: expected });
    /** [who] (it pays by hand, five days before the end of its period) asked to pay the next one by transfer. */
    const renewalWaiting = async (who: string) => {
        await world.byHand(who);
        await world.age(who, 25 * DAY, 5 * DAY);
        return world.paymentOf(await world.post('/me/subscription/renew', who, TRANSFER));
    };
    /** [payment] is approved and nothing of the subscription moves: its money is a credit of the company, and the platform is told once. */
    const isCredit = async (who: string, payment: any, approve: () => Promise<any>) => {
        const before = await world.subscriptionOf(who);
        const had = await world.creditOf(who);
        await approve();
        const after = await world.subscriptionOf(who);
        const same = ({ id, plan_code, price_id, quantity, scheduled_price_id, status, current_period_start, current_period_end, expires_at }: any) =>
            ({ id, plan_code, price_id, quantity, scheduled_price_id, status, current_period_start, current_period_end, expires_at });
        expect(same(after)).toEqual(same(before));
        expect(await world.creditOf(who) - had).toBe(Number(payment.amount));
        expect(await world.errorsWith(payment.reference)).toBe(1);
    };
    const approved = (payment: any) => async () => expect((await world.review(payment.id, 'approve')).status).toBe(200);

    describe('A. a renewal paid late', () => {
        it('never takes down a company that changed to a better plan', async () => {
            await world.buy('up', big());
            const renewal = await renewalWaiting('up');
            expect((await change('up', prices.huge)).body.data.change.status).toBe('applied');
            await isCredit('up', renewal, approved(renewal));
            const { plan, subscription } = await mine('up');
            expect(plan.code).toBe(hugePlan);
            // The next charge of Huge (200.00) uses the 90.00
            expect(subscription.next_charge).toEqual(expect.objectContaining({ amount: 20000, credit: 9000, total: 11000 }));
        });

        it('with the same number of seats on a better plan, and with more seats on the same one', async () => {
            await world.buy('seatsup', team(4));
            const renewal = await renewalWaiting('seatsup');
            expect((await change('seatsup', prices.pro, CARD, { quantity: 4 })).body.data.change.status).toBe('applied');
            await isCredit('seatsup', renewal, approved(renewal));
            expect((await mine('seatsup')).plan.code).toBe(hugePlan);

            await world.buy('more', team(4));
            const four = await renewalWaiting('more');
            expect((await seats('more', 6)).body.data.change.status).toBe('applied');
            await isCredit('more', four, approved(four));
            expect((await mine('more')).subscription.next_charge).toEqual(expect.objectContaining({ quantity: 6, amount: 4200, credit: 2800, total: 1400 }));
        });

        it('pays what it has while it has it, and is a credit once the change that waited took its place', async () => {
            await world.buy('yearly', team(3));
            const renewal = await renewalWaiting('yearly');
            const other = await world.paymentOf(await world.post('/me/subscription/renew', 'yearly', TRANSFER));
            expect((await change('yearly', world.prices.year, CARD, { quantity: 3 })).body.data.change.status).toBe('scheduled');
            // It pays one more month of the plan it has: the change waits for the end of that month
            await approved(renewal)();
            expect(await world.subscriptionOf('yearly')).toEqual(expect.objectContaining({ price_id: world.prices.month, scheduled_price_id: world.prices.year }));
            expect(await world.creditOf('yearly')).toBe(0);
            // That month ends: it is on the yearly price, and waits for its payment
            await world.age('yearly', 31 * DAY, -60_000);
            await world.sql("UPDATE subscription_changes SET effective_at = NOW() WHERE subscription_id = ? AND status = 'scheduled'", [(await world.subscriptionOf('yearly')).id]);
            await world.maintenance();
            expect(await world.subscriptionOf('yearly')).toEqual(expect.objectContaining({ price_id: world.prices.year, status: 'past_due' }));
            await isCredit('yearly', other, approved(other));
            expect((await mine('yearly')).subscription.next_charge).toEqual(expect.objectContaining({ amount: 21000, credit: 2100, total: 18900 }));
        });

        it('the same for a purchase that waited: never another price of the plan the company took since, never a cheaper plan, nor a better one: the last one that was asked stays', async () => {
            const waits = async (who: string, body: Record<string, unknown>) => world.paymentOf(await world.post('/me/subscription', who, { ...TRANSFER, ...body }));
            const yearly = await waits('other', { plan_code: world.plans.team, price_id: world.prices.year, quantity: 2 });
            await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 1 HOUR WHERE id = ?', [yearly.id]);
            await world.buy('other', team(2));
            await isCredit('other', yearly, approved(yearly));

            const cheaper = await waits('cheaper', team(2));
            await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 1 HOUR WHERE id = ?', [cheaper.id]);
            await world.buy('cheaper', big());
            await isCredit('cheaper', cheaper, approved(cheaper));

            const better = await waits('better', big());
            await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 1 HOUR WHERE id = ?', [better.id]);
            await world.buy('better', team(2));
            await isCredit('better', better, approved(better));
            expect((await mine('better')).plan.code).toBe(world.plans.team);
        });
    });

    describe('B. two changes paid for the same starting point', () => {
        /** [first] was canceled by its owner and the provider says it was paid after all; then [second], which was waiting, is paid. */
        const bothPaid = async (who: string, first: any, second: any, between: () => Promise<void>) => {
            expect((await world.fakeSays('payment.succeeded', first)).status).toBe('processed');
            await between();
            await isCredit(who, second, async () => expect((await world.fakeSays('payment.succeeded', second)).status).toBe('processed'));
            expect(await changesOf(who)).toEqual(['applied', 'canceled']);
        };

        it('the same seats twice: ten seats, and the second 56.00 is a credit', async () => {
            await world.buy('same', team(2));
            await world.byHand('same');
            const first = await world.paymentOf(await seats('same', 10, CHECKOUT));
            await cancel('same', first);
            const second = await world.paymentOf(await seats('same', 10, CHECKOUT));
            expect([Number(first.amount), Number(second.amount)]).toEqual([5600, 5600]);
            await bothPaid('same', first, second, async () => expect((await world.subscriptionOf('same')).quantity).toBe(10));
        });

        it('ten seats and then four: the ten stay, and the 14.00 are a credit', async () => {
            await world.buy('two', team(2));
            await world.byHand('two');
            const ten = await world.paymentOf(await seats('two', 10, CHECKOUT));
            await cancel('two', ten);
            const four = await world.paymentOf(await seats('two', 4, CHECKOUT));
            expect([Number(ten.amount), Number(four.amount)]).toEqual([5600, 1400]);
            await bothPaid('two', ten, four, async () => expect((await world.subscriptionOf('two')).quantity).toBe(10));
            expect((await world.subscriptionOf('two')).quantity).toBe(10);
        });

        it('two plans: the first one, and all the money of the second is a credit (its price counted the plan before)', async () => {
            await world.buy('plans', team(10));
            await world.byHand('plans');
            const toBig = await world.paymentOf(await change('plans', world.prices.big, CHECKOUT));
            await cancel('plans', toBig);
            const toHuge = await world.paymentOf(await change('plans', prices.huge, CHECKOUT));
            near(Number(toBig.amount), 2001);
            near(Number(toHuge.amount), 13001);
            await bothPaid('plans', toBig, toHuge, async () => expect((await mine('plans')).plan.code).toBe(world.plans.big));
            // What it paid for is all there: Huge now costs 200.00 less Big, which is new, and less the credit
            const quote = (await world.api().get(`/me/subscription/change/quote?price_id=${prices.huge}`).set(world.as('plans'))).body.data;
            near(quote.credit, 9000);
        });

        it('a change that waits for its payment still applies after a renewal of the same plan', async () => {
            await world.buy('ten', team(2));
            await world.byHand('ten');
            await world.age('ten', 25 * DAY, 5 * DAY);
            const asked = await world.paymentOf(await change('ten', world.prices.big, TRANSFER));
            expect((await world.post('/me/subscription/renew', 'ten', CARD)).status).toBe(200);
            await approved(asked)();
            expect((await mine('ten')).plan.code).toBe(world.plans.big);
            expect(await world.errorsWith(asked.reference)).toBe(0);
        });
    });

    describe('E. a payment approved while the company is suspended', () => {
        const suspend = async (who: string) => expect((await world.api().post(`/organization/suspend?id=${world.orgs[who]}`).set(world.as('root')).send({ reason: 'Chargeback under review' })).status).toBe(200);
        /** [days] of suspension pass for [who]. */
        const passes = async (who: string, days: number) => {
            const back = (column: string) => `${column} = ${column} - INTERVAL ${days} DAY`;
            const { id } = await world.subscriptionOf(who);
            await world.sql(`UPDATE subscriptions SET ${['paused_at', 'current_period_start', 'current_period_end', 'past_due_since'].map(back).join(', ')} WHERE id = ?`, [id]);
            await world.sql(`UPDATE subscription_periods SET ${['period_start', 'period_end'].map(back).join(', ')} WHERE subscription_id = ?`, [id]);
            await world.sql(`UPDATE period_payments SET ${['period_start', 'period_end'].map(back).join(', ')} WHERE subscription_id = ?`, [id]);
        };
        const reactivate = async (who: string) => {
            expect((await world.api().post(`/organization/reactivate?id=${world.orgs[who]}`).set(world.as('root')).send({})).status).toBe(200);
            return world.subscriptionOf(who);
        };
        const periods = async (who: string): Promise<number> => Number((await world.sql('SELECT COUNT(*) AS n FROM subscription_periods WHERE tenant_id = ?', [world.orgs[who]]))[0].n);
        /** [date] is in [days] days, a minute more or less. */
        const inDays = (date: string | Date, days: number) => {
            const found = (new Date(date).getTime() - Date.now()) / DAY;
            expect({ found, near: Math.abs(found - days) < 60_000 / DAY ? days : 'no' }).toEqual({ found, near: days });
        };
        const monthAfter = (date: Date) => { const next = new Date(date); next.setUTCMonth(next.getUTCMonth() + 1); return next; };

        it('two days left and 60 suspended: the paid month starts in two days, not in sixty', async () => {
            await world.buy('rest', team(2));
            await world.byHand('rest');
            await world.age('rest', 28 * DAY, 2 * DAY);
            const renewal = await world.paymentOf(await world.post('/me/subscription/renew', 'rest', TRANSFER));
            await suspend('rest');
            await passes('rest', 60);
            await approved(renewal)();
            const back = await reactivate('rest');
            inDays(back.current_period_start, 2);
            expect(Math.abs(new Date(back.current_period_end).getTime() - monthAfter(new Date(back.current_period_start)).getTime())).toBeLessThanOrEqual(3 * DAY);
            // The period in course goes on: nothing starts now, and the paid one when its date comes
            const had = await periods('rest');
            await world.maintenance();
            expect(await periods('rest')).toBe(had);
        });

        it('a period that had ended: the paid month starts the day the company is back, and once', async () => {
            await world.buy('ended', team(2));
            await world.byHand('ended');
            await world.age('ended', 31 * DAY, -DAY);
            await world.maintenance();
            const renewal = await world.paymentOf(await world.post('/me/subscription/renew', 'ended', TRANSFER));
            await suspend('ended');
            await passes('ended', 60);
            await approved(renewal)();
            const back = await reactivate('ended');
            expect(back.status).toBe('active');
            inDays(back.current_period_start, 0);
            expect(new Date(back.current_period_end).getTime() - Date.now()).toBeGreaterThan(27 * DAY);
            await world.maintenance();
            expect(await periods('ended')).toBe(2);
        });

        it('another plan bought before: it starts the day the company is back, and what was left the day it was suspended is a credit', async () => {
            await world.buy('bought', team(2));
            await world.byHand('bought');
            await world.age('bought', 15 * DAY, 15 * DAY);
            const purchase = await world.paymentOf(await world.post('/me/subscription', 'bought', { ...TRANSFER, ...big() }));
            await suspend('bought');
            await passes('bought', 60);
            await approved(purchase)();
            near(await world.creditOf('bought'), 700);
            // The new one is suspended too: it does not run while the company cannot work
            expect((await world.subscriptionOf('bought')).paused_at).not.toBeNull();
            await world.sql('UPDATE subscriptions SET paused_at = paused_at - INTERVAL 10 DAY, current_period_start = current_period_start - INTERVAL 10 DAY, current_period_end = current_period_end - INTERVAL 10 DAY WHERE current_owner = ?', [world.orgs.bought]);
            await world.sql('UPDATE subscription_periods SET period_start = period_start - INTERVAL 10 DAY, period_end = period_end - INTERVAL 10 DAY WHERE subscription_id = ?', [(await world.subscriptionOf('bought')).id]);
            const back = await reactivate('bought');
            expect(back).toEqual(expect.objectContaining({ plan_code: world.plans.big, paused_at: null }));
            inDays(back.current_period_start, 0);
        });

        it('more seats paid by transfer: they are there when the company is back', async () => {
            await world.buy('frozen', team(2));
            await world.byHand('frozen');
            await world.age('frozen', 15 * DAY, 15 * DAY);
            const asked = await world.paymentOf(await seats('frozen', 10, TRANSFER));
            await suspend('frozen');
            await passes('frozen', 60);
            await world.sql("UPDATE subscription_changes SET added_seats_until = added_seats_until - INTERVAL 60 DAY, effective_at = effective_at - INTERVAL 60 DAY WHERE id = (SELECT * FROM (SELECT MAX(id) FROM subscription_changes WHERE subscription_id = ?) AS x)",
                [(await world.subscriptionOf('frozen')).id]);
            await approved(asked)();
            const back = await reactivate('frozen');
            expect(back.quantity).toBe(10);
            expect(await world.creditOf('frozen')).toBe(0);
            inDays(back.current_period_end, 15);
        });

        it('refunded while it was suspended, with a change that waited: what paid it is not there any more, and the platform is told', async () => {
            const { payment } = await world.buy('shifted', team(10));
            await world.byHand('shifted');
            const asked = await world.paymentOf(await change('shifted', world.prices.big, TRANSFER));
            near(Number(asked.amount), 2001);
            await suspend('shifted');
            // Five days of suspension; on the third one the 70.00 of Team were refunded
            await passes('shifted', 5);
            await world.sql('UPDATE subscription_changes SET effective_at = effective_at - INTERVAL 5 DAY, created_date = created_date - INTERVAL 5 DAY WHERE payment_id = ?', [asked.id]);
            await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 5 DAY WHERE organization_id = ?', [world.orgs.shifted]);
            expect((await world.refund(payment.id)).status).toBe(200);
            await world.sql('UPDATE refunds SET created_date = created_date - INTERVAL 2 DAY, updated_date = updated_date - INTERVAL 2 DAY WHERE payment_id = ?', [payment.id]);
            await reactivate('shifted');
            await world.enter('shifted');
            await approved(asked)();
            expect((await mine('shifted')).plan.code).toBe(world.plans.big);
            expect(await world.errorsWith(asked.reference)).toBe(1);
            // Only the 20.01 that came in and were not returned count for the next change
            const quote = await world.api().get(`/me/subscription/change/quote?price_id=${prices.huge}`).set(world.as('shifted'));
            near(quote.body.data.credit, 2001);
        });

        it('a suspension with no payment starts no period again (the credits of the plan come once), and the next one can still be changed', async () => {
            await world.buy('plain', team(2));
            await world.byHand('plain');
            await world.age('plain', 10 * DAY, 20 * DAY);
            await suspend('plain');
            await passes('plain', 30);
            inDays((await reactivate('plain')).current_period_end, 20);
            await world.maintenance();
            expect(await periods('plain')).toBe(1);
            await world.enter('plain');
            // The next one, paid early, and a second suspension
            expect((await world.post('/me/subscription/renew', 'plain', CARD)).status).toBe(200);
            await suspend('plain');
            await passes('plain', 30);
            inDays((await reactivate('plain')).current_period_start, 20);
            await world.maintenance();
            expect(await periods('plain')).toBe(1);
            await world.enter('plain');
            // 20 of 30 days of 14.00 and the whole month paid ahead
            const quote = await world.api().get(`/me/subscription/change/quote?price_id=${world.prices.big}`).set(world.as('plain'));
            expect(quote.status).toBe(200);
            near(quote.body.data.credit, 933 + 1400);
        });
    });
});

import { paymentServices, runSubscriptionMaintenance } from '@TenshiJS/payments';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: a change of plan gives back what was really paid, and the credit of an owner is never lost (ADR 0033).
      - an unpaid change blocks nobody; the platform approves and rejects a manual payment of any kind;
      - the credit of a change is what was paid (coupon, credit used, refunds, seats added), the same in the quote and in the change;
      - a change paid late gives back the renewal it replaces; the credit goes with the owner from one subscription to the next;
      - small raises of seats are added up until they are worth a charge.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();
const TRANSFER = { provider: 'manual', manual_method: 'BANK_TRANSFER' };
const CHECKOUT = { provider: 'fake', flow: 'redirect' };

describeWithDb('e2e: the money of the owner', () => {
    let world: MoneyWorld;
    const PEOPLE = ['stuck', 'manual', 'refunded', 'coupon', 'half', 'spent', 'seats', 'nothing', 'late', 'credit', 'gift', 'euro', 'small', 'names', 'twice', 'free'];
    let monthly: (quantity: number) => Record<string, unknown>;

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        monthly = (quantity) => ({ plan_code: world.plans.team, price_id: world.prices.month, quantity });
    });
    afterAll(async () => { await world.close(); });

    /** The company pays by hand from now on (no saved method) */
    const payByHand = (who: string) => world.sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE current_owner = ?', [world.orgs[who]]);
    const seats = (who: string, quantity: number, how: Record<string, unknown> = CARD) => world.post('/me/subscription/seats', who, { ...how, quantity });
    const toBig = (who: string, how: Record<string, unknown> = CARD) => world.post('/me/subscription/change', who, { ...how, price_id: world.prices.big });
    const quoteBig = async (who: string) => {
        const answer = await world.api().get(`/me/subscription/change/quote?price_id=${world.prices.big}`).set(world.as(who));
        expect(answer.status).toBe(200);
        return answer.body.data;
    };
    const changeStatus = async (id: number) => (await world.sql('SELECT status FROM subscription_changes WHERE id = ?', [id]))[0].status;
    const review = (paymentId: number, what: 'approve' | 'reject') => world.api().post(`/payments/${paymentId}/${what}`).set(world.as('root')).send({ reason: 'not in the bank', note: 'seen in the bank' });

    /** A credit counts the seconds that passed since the test set the dates: one cent less is the same answer. */
    const near = (amount: number, expected: number) => expect({ amount, near: Math.abs(amount - expected) <= 1 ? expected : 'no' }).toEqual({ amount, near: expected });

    /** The quote and the change say the same [credit], and Big costs its 90.00 minus it; the change is paid with the card. */
    async function changesWith(who: string, credit: number) {
        const quote = await quoteBig(who);
        near(quote.credit, credit);
        expect(quote.charge_now).toBe(9000 - quote.credit);
        const changed = await toBig(who);
        expect(changed.status).toBe(200);
        const { change, payment } = changed.body.data;
        expect(change.status).toBe('applied');
        near(change.credit, quote.credit);
        expect(change.charge).toBe(9000 - change.credit);
        expect(payment?.amount ?? 0).toBe(change.charge);
    }

    it('2. an unpaid change blocks nobody: the owner cancels it, it expires, and the maintenance frees the ones already stuck', async () => {
        await world.buy('stuck', monthly(2));
        await world.age('stuck', 15 * DAY, 15 * DAY);
        await payByHand('stuck');
        const asked = await seats('stuck', 10, CHECKOUT);
        expect(asked.body.data.payment.amount).toBe(2800);
        expect((await seats('stuck', 3, CHECKOUT)).status).toBe(400);
        const canceled = await world.api().post(`/me/payments/${asked.body.data.payment.id}/cancel`).set(world.as('stuck')).send({});
        expect(canceled.status).toBe(200);
        expect(await changeStatus(asked.body.data.change.id)).toBe('failed');

        // The next one works; nobody pays it and it expires
        const second = await seats('stuck', 3, CHECKOUT);
        expect(second.status).toBe(200);
        await world.sql('UPDATE payments SET created_date = ? WHERE id = ?', [new Date(Date.now() - 400 * 3_600_000), second.body.data.payment.id]);
        await world.reconciliation();
        expect(await changeStatus(second.body.data.change.id)).toBe('failed');

        // One that an older version left stuck: its payment is closed and the change still waits
        const third = await seats('stuck', 4, CHECKOUT);
        await world.sql("UPDATE payments SET status = 'canceled' WHERE id = ?", [third.body.data.payment.id]);
        await runSubscriptionMaintenance();
        expect(await changeStatus(third.body.data.change.id)).toBe('failed');
        expect((await world.subscriptionOf('stuck'))).toEqual(expect.objectContaining({ quantity: 2, status: 'active' }));
        expect((await seats('stuck', 5, CHECKOUT)).status).toBe(200);
    });

    it('9. the platform approves and rejects a manual payment of the three kinds without entering the company', async () => {
        const ask = async (path: string, body: Record<string, unknown>) => {
            const answer = await world.post(path, 'manual', { ...TRANSFER, ...body });
            expect({ path, status: answer.status }).toEqual({ path, status: 200 });
            return answer.body.data.payment.id as number;
        };
        const statuses: Record<string, number> = {};
        const decide = async (cell: string, paymentId: number, what: 'approve' | 'reject') => { statuses[cell] = (await review(paymentId, what)).status; };

        await decide('reject purchase', await ask('/me/subscription', monthly(2)), 'reject');
        expect(await world.subscriptionOf('manual')).toBeUndefined();
        await decide('approve purchase', await ask('/me/subscription', monthly(2)), 'approve');
        expect(await world.subscriptionOf('manual')).toEqual(expect.objectContaining({ status: 'active', quantity: 2 }));

        await decide('reject change', await ask('/me/subscription/change', { price_id: world.prices.big }), 'reject');
        expect((await world.subscriptionOf('manual')).plan_code).toBe(world.plans.team);
        await decide('approve change', await ask('/me/subscription/change', { price_id: world.prices.big }), 'approve');
        expect((await world.subscriptionOf('manual')).plan_code).toBe(world.plans.big);

        const end = new Date((await world.subscriptionOf('manual')).current_period_end).getTime();
        await decide('approve renewal', await ask('/me/subscription/renew', {}), 'approve');
        expect(new Date((await world.subscriptionOf('manual')).current_period_end).getTime()).toBeGreaterThan(end + 27 * DAY);
        await decide('reject renewal', await ask('/me/subscription/renew', {}), 'reject');
        expect(statuses).toEqual({ 'reject purchase': 200, 'approve purchase': 200, 'reject change': 200, 'approve change': 200, 'approve renewal': 200, 'reject renewal': 200 });
        expect((await review((await world.paymentsOf('manual'))[0].id, 'approve')).status).toBe(409);
    });

    it('4. a year refunded, or paid with a coupon of 100 %, gives no credit: Big costs its 90.00', async () => {
        await world.buy('refunded', { plan_code: world.plans.team, price_id: world.prices.year, quantity: 10 });
        const [year] = await world.paymentsOf('refunded');
        expect(Number(year.amount)).toBe(70000);
        expect((await quoteBig('refunded')).credit).toBeGreaterThan(69900);
        const refund = await world.post(`/payments/${year.id}/refund`, 'root', { reason: 'asked by the customer' });
        expect(refund.status).toBe(200);
        await changesWith('refunded', 0);

        const code = `FREE${run}`.toUpperCase().slice(0, 40);
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code, name: 'All', discount_type: 'percent', percent_off: 100, duration: 'once' });
        expect(coupon.status).toBe(200);
        world.couponIds.push(coupon.body.data.id);
        await world.buy('coupon', { plan_code: world.plans.team, price_id: world.prices.year, quantity: 10, coupon_code: code });
        await changesWith('coupon', 0);
    });

    it('4. a coupon of 50 %, the credit of the owner, the seats added, a refund in part: each one counts for what was paid', async () => {
        const code = `HALF${run}`.toUpperCase().slice(0, 40);
        const coupon = await world.api().post('/coupon/add').set(world.as('root')).send({ code, name: 'Half', discount_type: 'percent', percent_off: 50, duration: 'once' });
        world.couponIds.push(coupon.body.data.id);
        // 4 seats, 28.00, paid 14.00; half the month left: 7.00
        await world.buy('half', { ...monthly(4), coupon_code: code });
        await world.age('half', 15 * DAY, 15 * DAY);
        await changesWith('half', 700);

        // 4 seats, 28.00, 20.00 of them from its credit: the credit it used was paid too. Half left: 14.00
        await world.buy('spent', monthly(1));
        await world.sql('UPDATE subscriptions SET credit_balance = 2000 WHERE current_owner = ?', [world.orgs.spent]);
        await world.sql("UPDATE subscriptions SET plan_code = ?, quantity = 4 WHERE current_owner = ?", [world.plans.team, world.orgs.spent]);
        const renewed = await world.post('/me/subscription/renew', 'spent', CARD);
        expect(renewed.body.data.payment.amount).toBe(800);
        await world.age('spent', 15 * DAY, 15 * DAY);
        await changesWith('spent', 1400);

        // 2 seats (14.00) and 2 more with half the month left (7.00): 14.00 are left. The raise is refunded: only the 7.00 of the first two
        await world.buy('seats', monthly(2));
        await world.age('seats', 15 * DAY, 15 * DAY);
        const raised = await seats('seats', 4);
        expect(raised.body.data.payment.amount).toBe(700);
        near((await quoteBig('seats')).credit, 1400);
        expect((await world.post(`/payments/${raised.body.data.payment.id}/refund`, 'root', { amount: 700 })).status).toBe(200);
        await changesWith('seats', 700);

        // Nothing was registered as paid: nothing to give back
        await world.buy('nothing', monthly(2));
        await world.sql('DELETE FROM period_payments WHERE subscription_id = ?', [(await world.subscriptionOf('nothing')).id]);
        await changesWith('nothing', 0);
    });

    it('10. a change paid late gives back the renewal paid meanwhile, and its period starts when it is paid', async () => {
        await world.buy('late', monthly(2));
        await world.age('late', 15 * DAY, 15 * DAY);
        await payByHand('late');
        const asked = await toBig('late', TRANSFER);
        expect(asked.body.data.change).toEqual(expect.objectContaining({ status: 'pending_payment' }));
        near(asked.body.data.change.credit, 700);
        await world.sql('UPDATE subscription_changes SET effective_at = effective_at - INTERVAL 5 DAY WHERE id = ?', [asked.body.data.change.id]);
        // The renewal of Team (14.00) is paid while the transfer travels
        const renewal = await world.post('/me/subscription/renew', 'late', { ...CARD });
        expect(renewal.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 1400 }));
        expect((await review(asked.body.data.payment.id, 'approve')).status).toBe(200);

        const after = await world.subscriptionOf('late');
        expect(after.plan_code).toBe(world.plans.big);
        expect(Math.abs(new Date(after.current_period_start).getTime() - Date.now())).toBeLessThan(60_000);
        expect(await world.creditOf('late')).toBe(1400);
        const mine = (await world.api().get('/me/subscription').set(world.as('late'))).body.data.subscription;
        expect(mine.next_charge).toEqual(expect.objectContaining({ amount: 9000, credit: 1400, total: 7600 }));
    });

    it('11. the credit goes with the owner: buying another plan uses it, and a complimentary plan keeps it', async () => {
        await world.buy('credit', monthly(1));
        await world.sql('UPDATE subscriptions SET credit_balance = 5000 WHERE current_owner = ?', [world.orgs.credit]);
        const bought = await world.buy('credit', { plan_code: world.plans.big, price_id: world.prices.big });
        expect(bought.payment.amount).toBe(4000);
        // The credit was used, and the month of Team that was just paid and replaced (7.00) is the new one
        expect(Number((await world.subscriptionOf('credit')).credit_balance)).toBeGreaterThanOrEqual(699);
        expect(await world.creditOf('credit')).toBeLessThanOrEqual(700);

        await world.buy('gift', monthly(1));
        await world.sql('UPDATE subscriptions SET credit_balance = 5000 WHERE current_owner = ?', [world.orgs.gift]);
        await world.api().post('/subscriptions').set(world.as('root')).send({ user_id: world.ids.gift, organization_id: world.orgs.gift, plan_code: world.plans.big, forever: true });
        expect(await world.subscriptionOf('gift')).toEqual(expect.objectContaining({ complimentary: 1, credit_balance: '5000' }));
        expect((await world.buy('gift', { plan_code: world.plans.big, price_id: world.prices.big })).payment.amount).toBe(4000);
        expect(await world.creditOf('gift')).toBe(0);
    });

    it('11. credit that covers the whole purchase charges nothing; credit in another currency is never mixed nor lost', async () => {
        await world.buy('euro', monthly(1));
        await world.sql('UPDATE subscriptions SET credit_balance = 10000 WHERE current_owner = ?', [world.orgs.euro]);
        const euro = await world.buy('euro', { plan_code: world.plans.big, price_id: world.prices.bigEuro });
        expect(euro.payment).toEqual(expect.objectContaining({ amount: 8000, currency: 'EUR' }));
        expect(Number((await world.subscriptionOf('euro')).credit_balance)).toBe(0);
        // Back in dollars: the 100.00 (and the month of Team that was replaced) are still there, and they pay the 90.00
        const back = await world.buy('euro', { plan_code: world.plans.big, price_id: world.prices.big });
        expect(back.payment).toBeNull();
        const left = Number((await world.subscriptionOf('euro')).credit_balance);
        expect(left).toBeGreaterThanOrEqual(1699);
        expect(left).toBeLessThanOrEqual(1700);
    });

    it('11. the credit pays once: two payments opened with the same credit give one period, and the other money is a credit again', async () => {
        await world.buy('twice', monthly(1));
        await payByHand('twice');
        await world.sql('UPDATE subscriptions SET credit_balance = 500 WHERE current_owner = ?', [world.orgs.twice]);
        const before = new Date((await world.subscriptionOf('twice')).current_period_end).getTime();
        const first = await world.post('/me/subscription/renew', 'twice', TRANSFER);
        const second = await world.post('/me/subscription/renew', 'twice', TRANSFER);
        expect([first, second].map(answer => answer.body.data.payment.amount)).toEqual([200, 200]);
        expect((await review(first.body.data.payment.id, 'approve')).status).toBe(200);
        expect(await world.creditOf('twice')).toBe(0);
        const paid = new Date((await world.subscriptionOf('twice')).current_period_end).getTime();
        expect(paid).toBeGreaterThan(before + 27 * DAY);
        expect((await review(second.body.data.payment.id, 'approve')).status).toBe(200);
        // 2.00 do not pay another month of 7.00: the dates stay, and the 2.00 are still of the owner
        expect(new Date((await world.subscriptionOf('twice')).current_period_end).getTime()).toBe(paid);
        expect(await world.creditOf('twice')).toBe(200);
        expect(await world.errorsWith(second.body.data.payment.reference)).toBe(1);

        // The same with charges of 0, at the same moment: one month of 7.00 for a credit of 7.00
        await world.buy('free', monthly(1));
        await payByHand('free');
        await world.sql('UPDATE subscriptions SET credit_balance = 700 WHERE current_owner = ?', [world.orgs.free]);
        const end = new Date((await world.subscriptionOf('free')).current_period_end).getTime();
        const answers = await Promise.all([1, 2].map(() => world.post('/me/subscription/renew', 'free', TRANSFER)));
        const free = answers.filter(answer => answer.status === 200 && answer.body.data.payment === null);
        expect(free).toHaveLength(1);
        expect(await world.creditOf('free')).toBe(0);
        const renewedUntil = new Date((await world.subscriptionOf('free')).current_period_end).getTime();
        expect(renewedUntil).toBeGreaterThan(end + 27 * DAY);
        expect(renewedUntil).toBeLessThan(end + 32 * DAY);
    });

    it('12. twenty raises of one seat, two days before the end, pay what one raise of twenty pays (one minimum at most is given away)', async () => {
        await world.buy('small', monthly(1));
        await world.age('small', 28 * DAY, 2 * DAY);
        for (let quantity = 2; quantity <= 21; quantity++) expect((await seats('small', quantity)).status).toBe(200);
        const charges = (await world.paymentsOf('small')).filter(row => row.purpose === 'change').map(row => Number(row.amount));
        const total = charges.reduce((sum, amount) => sum + amount, 0);
        expect(Math.min(...charges)).toBeGreaterThanOrEqual(50);
        expect(total).toBeGreaterThan(933 - 50);
        expect(total).toBeLessThanOrEqual(934);
        expect((await world.subscriptionOf('small')).quantity).toBe(21);
    });

    it('14. the payment of a change names the new plan', async () => {
        await world.buy('names', monthly(1));
        await payByHand('names');
        const asked = await toBig('names', { provider: 'stripe', flow: 'redirect' });
        expect(asked.body.data.payment.status).toBe('pending');
        const [call] = world.stripe.calls.filter(item => item.method === 'POST' && item.path === '/v1/checkout/sessions').slice(-1);
        expect(call.form['line_items[0][price_data][product_data][name]']).toBe('Change of plan to Big');
        expect(paymentServices().payments).toBeDefined();
    });
});

import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { FAKE_REFUND_REASONS, FakeProvider } from '@TenshiJS/payments/providers/FakeProvider';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, TRANSFER, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end (ADR 0033):
      - another way to pay the same plan (several months at once, each month, for life) never charges twice the time that was paid: what was not used
        is a credit, and a plan for life is never bought again, nor turned into one that ends;
      - refunding a payment that had become credit takes that credit back, so the same money is never given twice. What was already used stays used,
        and the platform is told.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: the forms of paying a plan, and refunds that were credit', () => {
    let world: MoneyWorld;
    const prices: Record<string, number> = {};
    const PEOPLE = ['months', 'life', 'again', 'late', 'kept', 'used', 'yearly', 'covered', 'told', 'race', 'upgraded', 'waits', 'seats', 'both', 'panel', 'one', 'twice', 'never', 'mute'];
    const team = (quantity: number) => ({ plan_code: world.plans.team, price_id: world.prices.month, quantity });
    const big = (price: 'big' | 'prepaid' | 'life' = 'big') => ({ plan_code: world.plans.big, price_id: prices[price] });

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        prices.big = world.prices.big;
        prices.prepaid = await world.addPrice(world.planIds[1], { type: 'prepaid', amount: 24000, period_count: 3 });
        prices.life = await world.addPrice(world.planIds[1], { type: 'lifetime', amount: 50000, interval: undefined });
    });
    afterAll(async () => { await world.close(); });

    const mine = async (who: string) => (await world.api().get('/me/subscription').set(world.as(who))).body.data;
    const quote = (who: string, what: Record<string, unknown>) => world.api().get('/me/subscription/quote').query(what).set(world.as(who));
    const approve = async (payment: any) => expect((await world.review(payment.id, 'approve')).status).toBe(200);
    const near = (amount: number, expected: number) => expect({ amount, near: Math.abs(amount - expected) <= 1 ? expected : 'no' }).toEqual({ amount, near: expected });
    const refunded = async (id: number, amount?: number) => {
        const answer = await world.refund(id, amount);
        expect({ status: answer.status, info: answer.body.info }).toEqual(expect.objectContaining({ status: 200 }));
    };
    /** The quote says [expected]; then [who] buys it and pays exactly that. */
    const quotedAndPaid = async (who: string, what: Record<string, unknown>, expected: Record<string, unknown>) => {
        const said = await quote(who, what);
        expect({ status: said.status, data: said.body.data }).toEqual({ status: 200, data: expect.objectContaining(expected) });
        const bought = await world.buy(who, what);
        expect(Number(bought.payment.amount)).toBe(said.body.data.total);
        return bought.payment;
    };

    describe('D. another way to pay the same plan', () => {
        it('three months paid at once and then each month: what was not used of the 240.00 is a credit, and it pays the next months', async () => {
            await quotedAndPaid('months', big('prepaid'), { total: 24000, renews_current: false });
            await quotedAndPaid('months', big(), { total: 9000, renews_current: false });
            near(await world.creditOf('months'), 24000);
            const { subscription } = await mine('months');
            expect(subscription).toEqual(expect.objectContaining({ plan_code: world.plans.big, status: 'active', ends_at: null }));
            expect(subscription.next_charge).toEqual(expect.objectContaining({ amount: 9000, credit: 9000, total: 0 }));

            // And back: a month of 90.00 that has not been used, plus what was left
            // (a charge is never less than 0.50: 0.49 of the credit wait for the next one)
            await quotedAndPaid('months', big('prepaid'), { subtotal: 24000, credit: 23950, total: 50, renews_current: false });
            near(await world.creditOf('months'), 9049);
            // The same way again is three more months, not another start
            const before = await world.subscriptionOf('months');
            expect((await quote('months', big('prepaid'))).body.data).toEqual(expect.objectContaining({ renews_current: true }));
            await world.buy('months', big('prepaid'));
            const after = await world.subscriptionOf('months');
            expect(after.id).toBe(before.id);
            expect(new Date(after.expires_at).getTime() - new Date(before.expires_at).getTime()).toBeGreaterThan(85 * DAY);
        });

        it('for life: what was left is a credit, it does not end, and its periods go on', async () => {
            await world.buy('life', big('prepaid'));
            await quotedAndPaid('life', big('life'), { total: 50000, renews_current: false });
            near(await world.creditOf('life'), 24000);
            const row = await world.subscriptionOf('life');
            expect(row).toEqual(expect.objectContaining({ price_id: prices.life, status: 'active', expires_at: null }));
            for (const _month of [1, 2]) {
                await world.age('life', 31 * DAY, -60_000);
                await world.maintenance();
                expect(new Date((await world.subscriptionOf('life')).current_period_end).getTime()).toBeGreaterThan(Date.now() + 27 * DAY);
            }
        });

        it('a plan for life cannot be bought again in any way: the purchase and the quote say why; another plan can', async () => {
            const key = `${run}-life-once`;
            const bought = await world.buy('again', big('life'), key);
            for (const price of ['big', 'prepaid', 'life'] as const) {
                for (const answer of [await quote('again', big(price)), await world.post('/me/subscription', 'again', { ...CARD, ...big(price) })]) {
                    expect({ price, status: answer.status, data: answer.body.data }).toEqual({ price, status: 409, data: { reason: 'lifetime_plan' } });
                    expect(answer.body.info).toMatch(/for life/i);
                }
            }
            // The same request again (a retry) is still the same purchase
            const retried = await world.buy('again', big('life'), key);
            expect(retried.payment.id).toBe(bought.payment.id);
            expect((await world.paymentsOf('again')).length).toBe(1);
            expect((await quote('again', team(2))).status).toBe(200);
        });

        it('two purchases for life that waited: one plan, and the money of the second one is a credit', async () => {
            const first = await world.paymentOf(await world.post('/me/subscription', 'late', { ...TRANSFER, ...big('life') }));
            const second = await world.paymentOf(await world.post('/me/subscription', 'late', { ...TRANSFER, ...big('life') }));
            await approve(first);
            await approve(second);
            expect(await world.creditOf('late')).toBe(50000);
            expect(await world.subscriptionOf('late')).toEqual(expect.objectContaining({ price_id: prices.life, expires_at: null }));
            expect(await world.errorsWith(second.reference)).toBe(1);
        });
    });

    describe('G. refunding a payment that became credit', () => {
        /** A renewal of 56.00 paid when the company already had Big: it is kept as credit. */
        const keptAsCredit = async (who: string) => {
            await world.buy(who, team(8));
            await world.byHand(who);
            await world.age(who, 25 * DAY, 5 * DAY);
            const renewal = await world.paymentOf(await world.post('/me/subscription/renew', who, TRANSFER));
            await world.buy(who, big());
            const had = await world.creditOf(who);
            await approve(renewal);
            expect(await world.creditOf(who)).toBe(had + 5600);
            return { renewal, had };
        };

        it('kept as credit: the refund takes it back, in two parts too, and only the credit of that payment', async () => {
            const { renewal, had } = await keptAsCredit('kept');
            await refunded(renewal.id, 2000);
            expect(await world.creditOf('kept')).toBe(had + 3600);
            await refunded(renewal.id);
            expect(await world.creditOf('kept')).toBe(had);
            // Only what said that it was kept: nothing had been used
            expect(await world.errorsWith(renewal.reference)).toBe(1);
        });

        it('already used: what is left is taken, never below zero, and the platform is told the rest', async () => {
            const { renewal, had } = await keptAsCredit('used');
            const { total } = (await mine('used')).subscription.next_charge;
            expect(total).toBe(9000 - had - 5600);
            expect((await world.post('/me/subscription/renew', 'used', CARD)).status).toBe(200);
            expect(await world.creditOf('used')).toBe(0);
            await refunded(renewal.id);
            expect(await world.creditOf('used')).toBe(0);
            expect(await world.errorsWith(renewal.reference)).toBe(2);
        });

        it('what was not used of a plan that another one replaced', async () => {
            const { payment } = await world.buy('yearly', { plan_code: world.plans.team, price_id: world.prices.year, quantity: 3 });
            await world.buy('yearly', big());
            near(await world.creditOf('yearly'), 21000);
            await refunded(payment.id);
            expect(await world.creditOf('yearly')).toBe(0);
        });

        it('a change that its credit covered: the rest is taken back, and the platform is told what paid the new plan', async () => {
            const { payment } = await world.buy('covered', { plan_code: world.plans.team, price_id: world.prices.year, quantity: 3 });
            const changed = await world.post('/me/subscription/change', 'covered', { ...CARD, price_id: world.prices.big });
            expect(changed.body.data.change).toEqual(expect.objectContaining({ status: 'applied', charge: 0 }));
            near(await world.creditOf('covered'), 12000);
            await refunded(payment.id);
            expect(await world.creditOf('covered')).toBe(0);
            expect((await mine('covered')).plan.code).toBe(world.plans.big);
            expect(await world.errorsWith((await world.paymentsOf('covered'))[0].reference)).toBe(1);
        });

        it('a change that was charged counted part of it: the credit of the owner is not touched, and the platform is told', async () => {
            const { payment } = await world.buy('upgraded', team(8));
            const changed = await world.post('/me/subscription/change', 'upgraded', { ...CARD, price_id: world.prices.big });
            near(Number(changed.body.data.change.credit), 5600);
            await world.sql('UPDATE subscriptions SET credit_balance = 500 WHERE current_owner = ?', [world.orgs.upgraded]);
            await refunded(payment.id);
            expect(await world.creditOf('upgraded')).toBe(500);
            expect(await world.errorsWith((await world.paymentsOf('upgraded'))[0].reference)).toBe(1);
        });

        it('refunded while the change that counted it waits for its payment: the platform is told, and it is not given back again', async () => {
            const { payment } = await world.buy('waits', team(8));
            await world.byHand('waits');
            const asked = await world.paymentOf(await world.post('/me/subscription/change', 'waits', { ...TRANSFER, price_id: world.prices.big }));
            near(Number(asked.amount), 3400);
            await refunded(payment.id);
            await approve(asked);
            expect((await mine('waits')).plan.code).toBe(world.plans.big);
            expect(await world.errorsWith(asked.reference)).toBe(1);
            // Only the 34.00 that came in are given back when another plan takes its place
            await world.buy('waits', team(1));
            near(await world.creditOf('waits'), 3400);
        });

        it('more seats paid days after: the part of those days is a credit, and a refund takes it before the seats', async () => {
            await world.buy('seats', team(2));
            await world.byHand('seats');
            await world.age('seats', 0, 30 * DAY);
            const asked = await world.paymentOf(await world.post('/me/subscription/seats', 'seats', { ...TRANSFER, quantity: 12 }));
            near(Number(asked.amount), 7000);
            // Ten days later
            await world.age('seats', 10 * DAY, 20 * DAY);
            await world.sql("UPDATE subscription_changes SET effective_at = effective_at - INTERVAL 10 DAY, added_seats_until = added_seats_until - INTERVAL 10 DAY WHERE subscription_id = ? AND status = 'pending_payment'",
                [(await world.subscriptionOf('seats')).id]);
            await approve(asked);
            const credit = await world.creditOf('seats');
            near(credit, 2334);
            await refunded(asked.id, 3000);
            expect(await world.creditOf('seats')).toBe(0);
            // The other 6.66 are not money of the seats any more: 14.00 of the two first ones, and 46.66 - 6.66 of the ten
            const left = (await world.api().get(`/me/subscription/change/quote?price_id=${world.prices.big}`).set(world.as('seats'))).body.data.credit;
            expect(Math.abs(left - Math.floor((1400 * 2) / 3 + 7000 - 3000))).toBeLessThanOrEqual(3);
        });

        it('told by the provider: the same, and a notice that is repeated takes nothing twice', async () => {
            const { renewal, had } = await (async () => {
                await world.buy('told', team(8));
                await world.byHand('told');
                await world.age('told', 25 * DAY, 5 * DAY);
                const waiting = await world.paymentOf(await world.post('/me/subscription/renew', 'told', { provider: 'fake', flow: 'redirect' }));
                await world.buy('told', big());
                const before = await world.creditOf('told');
                await world.fakeSays('payment.succeeded', waiting);
                return { renewal: waiting, had: before };
            })();
            expect(await world.creditOf('told')).toBe(had + 5600);
            const first = `evt_${run}_refund`;
            await world.fakeSays('refund.succeeded', renewal, { refund_amount: 2000 }, first);
            expect(await world.creditOf('told')).toBe(had + 3600);
            await world.fakeSays('refund.succeeded', renewal, { refund_amount: 2000 }, first);
            // Two notices of the same refund at the same moment, and the rest
            await Promise.all([1, 2].map(() => world.fakeSays('refund.succeeded', renewal, { refund_amount: 2000 })));
            expect(await world.creditOf('told')).toBe(had + 3600);
            await Promise.all([1, 2].map(() => world.fakeSays('refund.succeeded', renewal, { refund_amount: 5600 })));
            expect(await world.creditOf('told')).toBe(had);
            expect((await world.sql('SELECT amount, status FROM refunds WHERE payment_id = ? ORDER BY id', [renewal.id])).map((row: any) => [Number(row.amount), row.status]))
                .toEqual([[2000, 'succeeded'], [3600, 'succeeded']]);
        });

        it('the notice of a refund made in Tenshi that arrives before its answer: once', async () => {
            const { renewal, had } = await keptAsCredit('race');
            await world.sql("UPDATE payments SET provider = 'fake', provider_payment_id = ? WHERE id = ?", [`fake_${run}_race`, renewal.id]);
            const row = (await world.sql('SELECT * FROM payments WHERE id = ?', [renewal.id]))[0];
            const answer = jest.spyOn(FakeProvider.prototype, 'refund').mockImplementationOnce(async () => {
                await world.fakeSays('refund.succeeded', row, { refund_amount: 2000, refund_id: `re_${run}` });
                return { providerRefundId: `re_${run}`, status: 'succeeded' };
            });
            await refunded(renewal.id, 2000);
            answer.mockRestore();
            expect(await world.creditOf('race')).toBe(had + 3600);
            const refundedOf = async () => Number((await world.sql('SELECT amount_refunded FROM payments WHERE id = ?', [renewal.id]))[0].amount_refunded);
            expect(await refundedOf()).toBe(2000);
            // The answer is lost, or says that it is not finished: what the notice closed stays closed, and the reconciliation does not count it again
            const answers = [async () => { throw new PaymentError('provider_unavailable', 'no answer'); }, async () => ({ providerRefundId: `re_${run}_b`, status: 'pending' as const })];
            for (const [index, late] of answers.entries()) {
                const total = 2000 + (index + 1) * 500;
                const lost = jest.spyOn(FakeProvider.prototype, 'refund').mockImplementationOnce(async () => {
                    await world.fakeSays('refund.succeeded', row, { refund_amount: total, refund_id: `re_${run}_${index}` });
                    return late();
                });
                await refunded(renewal.id, 500);
                lost.mockRestore();
                await world.reconciliation();
                expect(await refundedOf()).toBe(total);
                expect(await world.creditOf('race')).toBe(had + 5600 - total);
            }
            expect((await world.sql("SELECT COUNT(*) AS n FROM refunds WHERE payment_id = ? AND status <> 'succeeded'", [renewal.id]))[0].n).toBe('0');
        });
    });

    describe('a refund counts once, whoever tells it', () => {
        /** A renewal of 56.00 of the fake provider, kept as credit, and refunds of it that got no clear answer: [amount, whether the provider made it]. */
        const unanswered = async (who: string, refunds: Array<[number, boolean]>) => {
            await world.buy(who, team(8));
            await world.byHand(who);
            await world.age(who, 25 * DAY, 5 * DAY);
            const renewal = await world.paymentOf(await world.post('/me/subscription/renew', who, { provider: 'fake', flow: 'redirect' }));
            await world.buy(who, big());
            const had = await world.creditOf(who);
            await world.fakeSays('payment.succeeded', renewal);
            expect(await world.creditOf(who)).toBe(had + 5600);
            for (const [amount, made] of refunds) {
                const answer = await world.post(`/payments/${renewal.id}/refund`, 'root', { amount, reason: made ? FAKE_REFUND_REASONS.TIMEOUT : FAKE_REFUND_REASONS.UNREACHABLE });
                expect([answer.status, answer.body.data.refund.status]).toEqual([200, 'unknown']);
            }
            /** The refunds are [rows], [total] in all, and the credit has that much less: now, and after the reconciliation asked the provider a day later. */
            const counts = async (total: number, rows: Array<[number, string]>, later: Array<[number, string]> = rows) => {
                for (const expected of [rows, later]) {
                    expect((await world.sql('SELECT amount, status FROM refunds WHERE payment_id = ? ORDER BY id', [renewal.id])).map((row: any) => [Number(row.amount), row.status])).toEqual(expected);
                    expect(Number((await world.sql('SELECT amount_refunded FROM payments WHERE id = ?', [renewal.id]))[0].amount_refunded)).toBe(total);
                    expect(await world.creditOf(who)).toBe(had + 5600 - total);
                    await world.sql('UPDATE refunds SET created_date = created_date - INTERVAL 1 DAY WHERE payment_id = ?', [renewal.id]);
                    await world.reconciliation();
                }
            };
            return { renewal, counts, says: (total: number) => world.fakeSays('refund.succeeded', renewal, { refund_amount: total }) };
        };

        it('10.00 and 15.00 with no clear answer, and one notice with the total of 25.00', async () => {
            const { says, counts } = await unanswered('both', [[1000, true], [1500, true]]);
            await says(2500);
            await counts(2500, [[1000, 'succeeded'], [1500, 'succeeded']]);
        });

        it('10.00 with no clear answer and 15.00 refunded in the panel of the provider: only the 15.00 are written', async () => {
            const { says, counts } = await unanswered('panel', [[1000, true]]);
            await says(2500);
            await counts(2500, [[1000, 'succeeded'], [1500, 'succeeded']]);
        });

        it('the one that coincides is the one the provider tells', async () => {
            const { says, counts } = await unanswered('one', [[1000, true]]);
            await says(1000);
            await says(1000);
            await counts(1000, [[1000, 'succeeded']]);
        });

        it('two of 15.00, and the provider only made the second one: 15.00', async () => {
            const { says, counts } = await unanswered('twice', [[1500, false], [1500, true]]);
            await says(1500);
            await counts(1500, [[1500, 'unknown'], [1500, 'succeeded']], [[1500, 'failed'], [1500, 'succeeded']]);
        });

        it('one that the provider says it did not make leaves what it refunded, never more', async () => {
            const { says, counts } = await unanswered('never', [[1000, false]]);
            await says(2500);
            await counts(2500, [[1000, 'succeeded'], [1500, 'succeeded']]);
        });

        it('the provider cannot be asked at that moment: the ones that fit in what it tells are closed, and only the rest is written', async () => {
            const { says, counts } = await unanswered('mute', [[1000, true], [1500, true]]);
            const down = jest.spyOn(FakeProvider.prototype, 'findRefund').mockRejectedValue(new PaymentError('provider_unavailable', 'no answer'));
            await says(3000);
            down.mockRestore();
            await counts(3000, [[1000, 'succeeded'], [1500, 'succeeded'], [500, 'succeeded']]);
        });
    });
});

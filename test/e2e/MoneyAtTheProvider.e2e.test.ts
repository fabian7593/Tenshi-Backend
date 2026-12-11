import { runSubscriptionMaintenance } from '@TenshiJS/payments';
import { organizationClosingService } from '@TenshiJS/builtin/organization/services/OrganizationClosingService';
import { describeWithDb, newRunId } from '../support/testEnv';
import { CARD, DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: the money that comes in through a provider is never lost, and nobody pays for something they do not have (ADR 0033).
      - a declined attempt is not the end of a payment, and a payment that was closed and turns out to be charged gives what was bought;
      - a subscription that ends or is replaced is ended at the provider too, until the provider confirms it, and a charge that arrives
        anyway becomes a credit of the owner.
    Stripe is the real adapter over a Stripe in memory, with signed webhooks. It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: the money of the providers (Stripe)', () => {
    let world: MoneyWorld;
    const PEOPLE = ['ana', 'closed', 'late', 'gift', 'other', 'root1', 'grace', 'again', 'down', 'shut'];

    beforeAll(async () => { world = await createMoneyWorld(run, PEOPLE); });
    afterAll(async () => { await world.close(); });

    /** [who] opens the Checkout of Stripe for [body]; answers its payment. */
    const checkout = async (who: string, body: Record<string, unknown>) => {
        const answer = await world.post('/me/subscription', who, { provider: 'stripe', flow: 'redirect', ...body });
        expect(answer.status).toBe(200);
        expect(answer.body.data.payment.status).toBe('pending');
        const [payment] = (await world.paymentsOf(who)).slice(-1);
        return payment;
    };
    const paid = (payment: any, intent = `pi_${payment.id}`) => ({
        id: payment.provider_payment_id, client_reference_id: payment.reference, payment_status: 'paid', amount_total: Number(payment.amount), currency: 'usd', payment_intent: intent,
    });
    const declined = (payment: any) => ({ id: `pi_${payment.id}`, amount: Number(payment.amount), currency: 'usd', metadata: { tenshi_reference: payment.reference }, last_payment_error: { code: 'card_declined' } });

    it('1. the first card is declined and the second one pays in the same Checkout: the payment stays open and Big is delivered', async () => {
        const payment = await checkout('ana', { plan_code: world.plans.big, price_id: world.prices.big });
        expect(Number(payment.amount)).toBe(9000);
        await world.stripeSays('payment_intent.payment_failed', declined(payment));
        const [open] = await world.paymentsOf('ana');
        expect(open).toEqual(expect.objectContaining({ status: 'pending', failure_reason: 'card_declined' }));

        expect((await world.stripeSays('checkout.session.completed', paid(payment))).status).toBe('processed');
        const [done] = await world.paymentsOf('ana');
        expect(done).toEqual(expect.objectContaining({ status: 'succeeded', failure_reason: null }));
        expect(await world.subscriptionOf('ana')).toEqual(expect.objectContaining({ status: 'active', plan_code: world.plans.big }));
        expect(await world.receiptsOf('ana')).toHaveLength(1);
    });

    it('1. the Checkout closes the payment when it expires or its bank payment fails', async () => {
        const expired = await checkout('closed', { plan_code: world.plans.big, price_id: world.prices.big });
        await world.stripeSays('checkout.session.expired', { ...paid(expired), payment_status: 'unpaid' });
        const failed = await checkout('closed', { plan_code: world.plans.big, price_id: world.prices.big });
        await world.stripeSays('checkout.session.async_payment_failed', { ...paid(failed), payment_status: 'unpaid' });
        expect((await world.paymentsOf('closed')).map(row => row.status)).toEqual(['canceled', 'failed']);

        // The safety net: Stripe says a closed one was charged after all, so what was bought is delivered (once)
        expect((await world.stripeSays('checkout.session.completed', paid(failed))).status).toBe('processed');
        await world.stripeSays('payment_intent.succeeded', { id: `pi_${failed.id}`, amount_received: 9000, currency: 'usd', metadata: { tenshi_reference: failed.reference } });
        expect(await world.subscriptionOf('closed')).toEqual(expect.objectContaining({ status: 'active', plan_code: world.plans.big }));
        expect(await world.receiptsOf('closed')).toHaveLength(1);
        // Never by a person: the state machine only opens that way for what the provider confirms
        const rejected = await world.api().post(`/payments/${expired.id}/approve`).set(world.as('root')).send({});
        expect(rejected.status).toBeGreaterThanOrEqual(400);
    });

    it('1. the reconciliation finds a closed payment that Stripe charged (its webhook never arrived)', async () => {
        const payment = await checkout('late', { plan_code: world.plans.team, price_id: world.prices.month, quantity: 2 });
        await world.stripeSays('checkout.session.expired', { ...paid(payment), payment_status: 'unpaid' });
        Object.assign(world.stripe.objects.get(payment.provider_payment_id), { status: 'complete', payment_status: 'paid', amount_total: 1400 });
        await world.sql('UPDATE payments SET updated_date = ? WHERE id = ?', [new Date(Date.now() - 3_600_000), payment.id]);
        await world.reconciliation();
        expect((await world.paymentsOf('late'))[0].status).toBe('succeeded');
        expect(await world.subscriptionOf('late')).toEqual(expect.objectContaining({ status: 'active', quantity: 2 }));
    });

    it('1. what was bought cannot be delivered any more: the money is a credit of the owner and the platform is told', async () => {
        // The checkout of Big was closed, the company bought Team since, and then Stripe says Big was charged
        const big = await checkout('other', { plan_code: world.plans.big, price_id: world.prices.big });
        await world.stripeSays('checkout.session.expired', { ...paid(big), payment_status: 'unpaid' });
        await world.sql('UPDATE payments SET created_date = created_date - INTERVAL 1 HOUR WHERE id = ?', [big.id]);
        await world.buy('other', { plan_code: world.plans.team, price_id: world.prices.month, quantity: 2 });
        await world.stripeSays('checkout.session.completed', paid(big));
        expect((await world.paymentsOf('other')).find(row => row.id === big.id).status).toBe('succeeded');
        expect(await world.subscriptionOf('other')).toEqual(expect.objectContaining({ plan_code: world.plans.team }));
        expect(await world.creditOf('other')).toBe(9000);
        expect(await world.errorsWith(`payment ${big.id} `)).toBe(1);
    });

    const endedAtStripe = async (id: string) => (await world.sql('SELECT ended_at, attempts FROM provider_subscription_endings WHERE provider_subscription_id = ?', [id]))[0];

    it('3. a complimentary plan on top of a paid one ends it at Stripe; a charge that arrives anyway is a credit, with its receipt', async () => {
        await world.renewedByStripe('gift', { plan_code: world.plans.team, price_id: world.prices.month, quantity: 1 }, `sub_${run}_gift`);
        const before = await world.lastSubscriptionOf('gift');
        const given = await world.api().post('/subscriptions').set(world.as('root')).send({ user_id: world.ids.gift, organization_id: world.orgs.gift, plan_code: world.plans.big, forever: true });
        expect(given.status).toBe(200);
        expect(world.stripe.count('DELETE', `sub_${run}_gift`)).toBe(1);
        expect((await endedAtStripe(`sub_${run}_gift`)).ended_at).not.toBeNull();

        const invoice = { id: `in_${run}_gift`, subscription: `sub_${run}_gift`, billing_reason: 'subscription_cycle', amount_paid: 700, currency: 'usd' };
        expect((await world.stripeSays('invoice.paid', invoice)).status).toBe('processed');
        // The same invoice again (another event): nothing twice
        await world.stripeSays('invoice.paid', invoice);
        expect(await world.creditOf('gift')).toBe(700);
        expect((await world.paymentsOf('gift')).map(row => [Number(row.amount), row.status, row.subscription_id])).toEqual([[700, 'succeeded', before.id], [700, 'succeeded', before.id]]);
        expect(await world.receiptsOf('gift')).toHaveLength(2);
        expect(await world.subscriptionOf('gift')).toEqual(expect.objectContaining({ plan_code: world.plans.big, complimentary: 1 }));
        expect(await world.errorsWith(`sub_${run}_gift`)).toBe(1);
    });

    it('3. another plan, the platform that cancels, the end of the grace days, the same plan with another provider, and closing the company: all of them end it at Stripe', async () => {
        const team = { plan_code: world.plans.team, price_id: world.prices.month, quantity: 1 };
        for (const who of ['late', 'root1', 'grace', 'again', 'shut']) {
            if (who === 'late') await world.sql("UPDATE subscriptions SET provider = 'stripe', provider_subscription_id = ?, payment_method_ref = NULL WHERE current_owner = ?", [`sub_${run}_late`, world.orgs.late]);
            else await world.renewedByStripe(who, team, `sub_${run}_${who}`);
            world.stripe.objects.set(`sub_${run}_${who}`, { id: `sub_${run}_${who}`, status: 'active' });
        }
        // Another plan
        await world.buy('late', { plan_code: world.plans.big, price_id: world.prices.big });
        // The platform cancels
        const canceled = await world.api().put(`/subscriptions/${(await world.subscriptionOf('root1')).id}`).set(world.as('root')).send({ status: 'canceled' });
        expect(canceled.status).toBe(200);
        // The grace days end
        await world.sql("UPDATE subscriptions SET status = 'past_due', past_due_since = ? WHERE current_owner = ?", [new Date(Date.now() - 60 * DAY), world.orgs.grace]);
        await runSubscriptionMaintenance();
        expect((await world.lastSubscriptionOf('grace')).status).toBe('expired');
        // The same plan again, paid with another provider: the row is the same, its provider is not
        await world.buy('again', team);
        expect(await world.subscriptionOf('again')).toEqual(expect.objectContaining({ provider: 'fake', provider_subscription_id: null, payment_method_ref: CARD.payment_method_token }));
        // The company closes: its last paid day comes
        const closing = await world.api().delete(`/organization/delete?id=${world.orgs.shut}`).set(world.as('shut'));
        expect(closing.body.data).toEqual(expect.objectContaining({ status: 'closing_scheduled' }));
        await world.sql('UPDATE organizations SET closing_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), world.orgs.shut]);
        expect(await organizationClosingService().runDueClosings()).toBeGreaterThanOrEqual(1);

        for (const who of ['late', 'root1', 'grace', 'again', 'shut']) {
            expect({ who, deletes: world.stripe.count('DELETE', `sub_${run}_${who}`) }).toEqual({ who, deletes: 1 });
            expect((await endedAtStripe(`sub_${run}_${who}`)).ended_at).not.toBeNull();
        }
    });

    it('3. Stripe is down: it stays pending, and the maintenance tries until Stripe confirms ("it does not exist" counts)', async () => {
        const id = `sub_${run}_down`;
        await world.renewedByStripe('down', { plan_code: world.plans.team, price_id: world.prices.month, quantity: 1 }, id);
        world.stripe.refusals.set(id, 500);
        await world.buy('down', { plan_code: world.plans.big, price_id: world.prices.big });
        expect(await endedAtStripe(id)).toEqual(expect.objectContaining({ ended_at: null, attempts: 1 }));
        await runSubscriptionMaintenance();
        expect(await endedAtStripe(id)).toEqual(expect.objectContaining({ ended_at: null, attempts: 2 }));
        world.stripe.refusals.delete(id);
        world.stripe.objects.delete(id);
        await runSubscriptionMaintenance();
        expect((await endedAtStripe(id)).ended_at).not.toBeNull();
        const calls = world.stripe.count('DELETE', id);
        await runSubscriptionMaintenance();
        expect(world.stripe.count('DELETE', id)).toBe(calls);
    });
});

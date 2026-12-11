import { eventBus } from '@TenshiJS/events/EventBus';
import { paymentServices } from '@TenshiJS/payments';
import { describeWithDb, newRunId } from '../support/testEnv';
import { DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: what the provider says about the renewals and the payments it makes by itself is what happened (ADR 0033).
      - the period, the payment and its receipt go together, and one invoice gives one period;
      - closing a payment asks the provider first: what was paid is paid, and what is not clear is verified later;
      - the provider that renews says when the period starts and whether it was paid; a silent one is asked; nobody is late before that;
      - a notice of a failure that arrives late takes nothing from who already paid.
    Stripe lives in memory (test/support/moneyWorld.ts). It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();
const CHECKOUT = { provider: 'stripe', flow: 'redirect' };
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

describeWithDb('e2e: the money of the renewals and of the payments that are closed', () => {
    let world: MoneyWorld;
    const PEOPLE = ['whole', 'once', 'paid', 'cloudy', 'left', 'waits', 'silent', 'mute', 'days', 'old'];
    const failures: any[] = [];

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        eventBus.on('subscription.renewal_failed', (event: any) => { if (Object.values(world.ids).includes(event.userId)) failures.push(event); }, { name: `test:${run}:failures` });
    });
    afterAll(async () => { await world.close(); });

    const providerId = (who: string) => `sub_${run}_${who}`;
    /** [who] has Big (90.00 a month), Stripe renews it, and its period ended [ago] ms ago. */
    const ended = async (who: string, ago: number) => {
        await world.renewedByStripe(who, { plan_code: world.plans.big, price_id: world.prices.big }, providerId(who));
        const [, end] = await world.age(who, 30 * DAY + ago, -ago);
        return end;
    };
    const invoice = (who: string, start: Date, end: Date, extra: Record<string, unknown> = {}) => ({
        id: `in_${run}_${who}`, subscription: providerId(who), billing_reason: 'subscription_cycle', currency: 'usd', amount_paid: 9000, amount_due: 9000,
        created: seconds(new Date()), status: 'paid', attempt_count: 1, lines: { data: [{ period: { start: seconds(start), end: seconds(end) } }] }, ...extra,
    });
    const dates = async (who: string) => {
        const row = await world.subscriptionOf(who);
        return { status: row.status, start: new Date(row.current_period_start).toISOString(), end: new Date(row.current_period_end).toISOString() };
    };
    const renewals = async (who: string) => (await world.paymentsOf(who)).filter(row => row.purpose === 'renewal');
    /** A payment whose page at Stripe is open */
    const checkout = async (who: string) => {
        const answer = await world.post('/me/subscription', who, { ...CHECKOUT, plan_code: world.plans.big, price_id: world.prices.big });
        expect(answer.body.data.payment.status).toBe('pending');
        return (await world.paymentsOf(who)).slice(-1)[0];
    };
    const cancel = (who: string, id: number) => world.api().post(`/me/payments/${id}/cancel`).set(world.as(who)).send({});

    it('5. the period and its payment go together: what fails in the middle leaves nothing, and the retry gives one period', async () => {
        const end = await ended('whole', 600_000);
        const next = new Date(end.getTime() + 30 * DAY);
        const before = await dates('whole');
        const { receipts } = paymentServices().payments;
        const broken = jest.spyOn(receipts, 'issueFor').mockRejectedValueOnce(new Error('the database went away'));
        const event = `evt_${run}_whole`;
        await expect(world.stripeSays('invoice.paid', invoice('whole', end, next), event)).rejects.toThrow(/went away/);
        broken.mockRestore();
        expect(await dates('whole')).toEqual(before);
        expect(await renewals('whole')).toHaveLength(0);

        // The queue tries the same event again
        const [row] = await world.sql('SELECT id FROM payment_events WHERE provider_event_id = ?', [event]);
        await paymentServices().webhooks.processEvent(Number(row.id));
        expect(await dates('whole')).toEqual({ status: 'active', start: end.toISOString(), end: next.toISOString() });
        expect(await renewals('whole')).toEqual([expect.objectContaining({ status: 'succeeded', amount: '9000', provider: 'stripe' })]);
        expect(await world.receiptsOf('whole')).toHaveLength(2);
    });

    it('5. the same invoice told twice (two events, at the same moment too) gives one period and one payment', async () => {
        const end = await ended('once', 600_000);
        const next = new Date(end.getTime() + 30 * DAY);
        const told = [{ name: 'invoice.paid', id: `evt_${run}_once_1` }, { name: 'invoice.payment_succeeded', id: `evt_${run}_once_2` }, { name: 'invoice.paid', id: `evt_${run}_once_3` }];
        await Promise.all(told.slice(0, 2).map(({ name, id }) => world.stripeSays(name, invoice('once', end, next), id)));
        expect((await world.stripeSays(told[2].name, invoice('once', end, next), told[2].id)).status).toBe('ignored');
        expect(await dates('once')).toEqual({ status: 'active', start: end.toISOString(), end: next.toISOString() });
        expect(await renewals('once')).toHaveLength(1);
        expect(await world.receiptsOf('once')).toHaveLength(2);
    });

    it('6. canceling a payment that Stripe had charged a moment before delivers it: nothing is lost', async () => {
        const payment = await checkout('paid');
        Object.assign(world.stripe.objects.get(payment.provider_payment_id), { status: 'complete', payment_status: 'paid', amount_total: 9000 });
        world.stripe.refusals.set('/expire', 400);
        const answer = await cancel('paid', payment.id);
        world.stripe.refusals.clear();
        expect(answer.status).toBe(200);
        expect(answer.body.data.status).toBe('succeeded');
        expect(await world.subscriptionOf('paid')).toEqual(expect.objectContaining({ status: 'active', plan_code: world.plans.big }));
        expect(await world.receiptsOf('paid')).toHaveLength(1);
    });

    it('6. Stripe does not answer: the payment is verified (unknown), and the reconciliation says what it was', async () => {
        const payment = await checkout('cloudy');
        world.stripe.refusals.set(payment.provider_payment_id, 503);
        const answer = await cancel('cloudy', payment.id);
        expect(answer.status).toBe(200);
        expect(answer.body.data.status).toBe('unknown');
        // It had been paid
        world.stripe.refusals.clear();
        Object.assign(world.stripe.objects.get(payment.provider_payment_id), { status: 'complete', payment_status: 'paid', amount_total: 9000 });
        await world.reconciliation();
        expect((await world.paymentsOf('cloudy'))[0].status).toBe('succeeded');
        expect(await world.subscriptionOf('cloudy')).toEqual(expect.objectContaining({ status: 'active', plan_code: world.plans.big }));
    });

    it('6. an abandoned payment is asked before it is closed too: the one that was paid is delivered, the other one is canceled', async () => {
        const abandoned = async () => {
            const payment = await checkout('left');
            await world.sql('UPDATE payments SET created_date = ? WHERE id = ?', [new Date(Date.now() - 400 * 3_600_000), payment.id]);
            return payment;
        };
        await abandoned();
        await world.reconciliation();
        expect((await world.paymentsOf('left')).map(row => row.status)).toEqual(['canceled']);
        const payment = await abandoned();
        Object.assign(world.stripe.objects.get(payment.provider_payment_id), { status: 'complete', payment_status: 'paid', amount_total: 9000 });
        world.stripe.refusals.set('/expire', 400);
        await world.reconciliation();
        world.stripe.refusals.clear();
        expect((await world.paymentsOf('left')).map(row => row.status)).toEqual(['canceled', 'succeeded']);
        expect(await world.subscriptionOf('left')).toEqual(expect.objectContaining({ status: 'active' }));
    });

    it('7. at the end of the period the plan stays active while Stripe charges it, and it is late only when Stripe says so', async () => {
        const end = await ended('waits', 1_800_000);
        await world.maintenance();
        expect((await dates('waits')).status).toBe('active');
        expect(failures).toEqual([]);
        // Nothing is asked to Stripe so soon
        expect(world.stripe.count('GET', providerId('waits'))).toBe(0);

        await world.stripeSays('invoice.payment_failed', invoice('waits', end, new Date(end.getTime() + 30 * DAY), { status: 'open', amount_paid: 0 }));
        expect((await dates('waits')).status).toBe('past_due');
        expect(failures).toEqual([expect.objectContaining({ userId: world.ids.waits, chargedByItself: true })]);
        // The card works on the next try of Stripe: active again, with the dates of the period it pays
        await world.stripeSays('invoice.paid', invoice('waits', end, new Date(end.getTime() + 30 * DAY)));
        expect(await dates('waits')).toEqual({ status: 'active', start: end.toISOString(), end: new Date(end.getTime() + 30 * DAY).toISOString() });
        failures.length = 0;
    });

    it('7. a webhook that never came: Stripe is asked, and the renewal it made is written once, with its payment', async () => {
        const end = await ended('silent', 5 * 3_600_000);
        const next = new Date(end.getTime() + 30 * DAY);
        Object.assign(world.stripe.objects.get(providerId('silent')), { status: 'active', latest_invoice: invoice('silent', end, next) });
        await world.maintenance();
        expect(await dates('silent')).toEqual({ status: 'active', start: end.toISOString(), end: next.toISOString() });
        expect(await renewals('silent')).toHaveLength(1);
        // The webhook arrives a day later
        expect((await world.stripeSays('invoice.paid', invoice('silent', end, next))).status).toBe('ignored');
        expect(await renewals('silent')).toHaveLength(1);
        expect(failures).toEqual([]);
    });

    it('7. a provider that never answers: late only after the grace days, and the notice asks to pay (no charge was refused)', async () => {
        await ended('mute', 5 * 3_600_000);
        world.stripe.refusals.set(providerId('mute'), 503);
        await world.maintenance();
        expect((await dates('mute')).status).toBe('active');
        await world.age('mute', 36 * DAY, -6 * DAY);
        await world.maintenance();
        world.stripe.refusals.clear();
        expect((await dates('mute')).status).toBe('past_due');
        expect(failures).toEqual([expect.objectContaining({ userId: world.ids.mute, chargedByItself: false })]);
        failures.length = 0;
    });

    it('7. the dates are the ones of Stripe: a month that started on the 31st goes back to the 31st', async () => {
        await ended('days', 600_000);
        const { id } = await world.subscriptionOf('days');
        const day = (text: string) => new Date(`${text}T09:00:00Z`);
        await world.sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [day('2026-01-31'), day('2026-02-28'), id]);
        await world.stripeSays('invoice.paid', invoice('days', day('2026-02-28'), day('2026-03-31'), { id: `in_${run}_march` }));
        expect(await dates('days')).toEqual({ status: 'active', start: day('2026-02-28').toISOString(), end: day('2026-03-31').toISOString() });
        await world.stripeSays('invoice.paid', invoice('days', day('2026-03-31'), day('2026-04-30'), { id: `in_${run}_april` }));
        expect((await dates('days')).end).toBe(day('2026-04-30').toISOString());
    });

    it('8. the notice of a failure that arrives after the payment takes nothing from who paid', async () => {
        const end = await ended('old', 600_000);
        const next = new Date(end.getTime() + 30 * DAY);
        await world.stripeSays('invoice.paid', invoice('old', end, next));
        const late = await world.stripeSays('invoice.payment_failed', invoice('old', end, next, { status: 'open', amount_paid: 0 }));
        expect(late).toEqual(expect.objectContaining({ status: 'ignored', error: expect.stringContaining('already paid') }));
        expect((await dates('old')).status).toBe('active');
        expect(failures).toEqual([]);
        // The failure of the NEXT period is a real one
        await world.age('old', 30 * DAY, -600_000);
        const { current_period_end } = await world.subscriptionOf('old');
        const start = new Date(current_period_end);
        await world.stripeSays('invoice.payment_failed', invoice('old', start, new Date(start.getTime() + 30 * DAY), { id: `in_${run}_next`, status: 'open', amount_paid: 0 }));
        expect((await dates('old')).status).toBe('past_due');
    });
});

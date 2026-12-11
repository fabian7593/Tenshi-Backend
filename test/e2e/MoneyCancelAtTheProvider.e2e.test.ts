import { eventBus } from '@TenshiJS/events/EventBus';
import { describeWithDb, newRunId } from '../support/testEnv';
import { DAY, MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end: a subscription that a provider renews by itself (Stripe) and that is canceled at the end of its period, or goes on after all, whoever
    decides it: its owner, the platform or the closing of the company (ADR 0033). The provider hears the same from all of them, so it never charges
    what Tenshi ends, and never ends what Tenshi believes alive: when it can no longer renew it, Tenshi does, and the owner is told to pay.
    Stripe is the real adapter over a Stripe in memory. It only removes the rows it created.
*/

useMoneyWorldMode();
const run = newRunId();

describeWithDb('e2e: canceling at the end of the period, and undoing it, at the provider', () => {
    let world: MoneyWorld;
    const PEOPLE = ['platform', 'undone', 'gone', 'twice', 'wrong', 'down', 'closing', 'charged', 'lost', 'insists'];
    const resumed: any[] = [];
    let stop: () => void;
    const sub = (who: string) => `sub_${run}_${who}`;

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        stop = eventBus.on('subscription.resumed', event => { resumed.push(event); });
        for (const who of PEOPLE) await world.renewedByStripe(who, { plan_code: world.plans.team, price_id: world.prices.month, quantity: 2 }, sub(who));
    });
    afterAll(async () => { stop?.(); await world.close(); });

    /** What Stripe was told about the cancel of [who]: "true" (end it at the end of the period), "false" (renew it). */
    const told = (who: string): string[] => world.stripe.calls.filter(call => call.method === 'POST' && call.path.endsWith(sub(who))).map(call => call.form.cancel_at_period_end);
    const ownerCancels = async (who: string) => expect((await world.api().post('/me/subscription/cancel').set(world.as(who))).status).toBe(200);
    const ownerResumes = (who: string) => world.api().post('/me/subscription/resume').set(world.as(who));
    const platform = async (who: string, body: Record<string, unknown>) =>
        world.api().put(`/subscriptions/${(await world.subscriptionOf(who)).id}`).set(world.as('root')).send(body);
    const events = (who: string) => resumed.filter(event => event.organizationId === world.orgs[who]);

    it('the platform cancels at the end: Stripe is told, like when the owner does it, and charges nothing more', async () => {
        expect((await platform('platform', { cancel_at_period_end: true })).status).toBe(200);
        expect(told('platform')).toEqual(['true']);
        const row = await world.subscriptionOf('platform');
        expect(row).toEqual(expect.objectContaining({ cancel_at_period_end: 1, cancel_reason: 'admin', provider_subscription_id: sub('platform') }));
        expect(row.canceled_at).not.toBeNull();
    });

    it('the owner cancels and the platform undoes it: Stripe renews it again', async () => {
        await ownerCancels('undone');
        expect((await platform('undone', { cancel_at_period_end: false })).status).toBe(200);
        expect(told('undone')).toEqual(['true', 'false']);
        expect(await world.subscriptionOf('undone')).toEqual(expect.objectContaining({ cancel_at_period_end: 0, canceled_at: null, provider_subscription_id: sub('undone') }));
        // Stripe charges the next period by itself: there is nothing to pay by hand
        expect(events('undone')).toEqual([expect.objectContaining({ paidByHand: false })]);
    });

    it('Stripe ended it and cannot renew it any more: Tenshi renews it, and the owner knows the next period is paid by hand', async () => {
        for (const [who, undo] of [['gone', () => platform('gone', { cancel_at_period_end: false })], ['twice', () => ownerResumes('twice')]] as const) {
            await ownerCancels(who);
            world.stripe.refusals.set(`POST /v1/subscriptions/${sub(who)}`, 400);
            expect((await undo()).status).toBe(200);
            world.stripe.refusals.delete(`POST /v1/subscriptions/${sub(who)}`);
            expect(await world.subscriptionOf(who)).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: 0, provider_subscription_id: null }));
            // It is ended there for sure: if it was alive after all, it charges nothing
            expect(world.stripe.count('DELETE', sub(who))).toBe(1);
            expect(events(who)).toEqual([expect.objectContaining({ paidByHand: true })]);
            // Its end at Stripe, told later, does not end the plan
            await world.stripeSays('customer.subscription.deleted', { id: sub(who) });
            expect(await world.subscriptionOf(who)).toEqual(expect.objectContaining({ status: 'active', plan_code: world.plans.team }));
            // Five days before its end it is one of those that are told to pay
            await world.age(who, 26 * DAY, 4 * DAY);
            const quote = (await world.api().get('/me/subscription').set(world.as(who))).body.data.subscription;
            expect(quote.next_charge).toEqual(expect.objectContaining({ total: 1400 }));
            expect((await world.post('/me/subscription/renew', who, { provider: 'manual', manual_method: 'bank_transfer' })).status).toBe(200);
        }
    });

    it('Stripe does not answer: nothing changes, and it is tried again', async () => {
        await ownerCancels('down');
        world.stripe.refusals.set(`POST /v1/subscriptions/${sub('down')}`, 500);
        for (const undo of [() => platform('down', { cancel_at_period_end: false }), () => ownerResumes('down')]) {
            expect((await undo()).status).toBeGreaterThanOrEqual(500);
            expect(await world.subscriptionOf('down')).toEqual(expect.objectContaining({ cancel_at_period_end: 1, provider_subscription_id: sub('down') }));
        }
        world.stripe.refusals.clear();
        expect((await platform('down', { cancel_at_period_end: false })).status).toBe(200);
        expect(await world.subscriptionOf('down')).toEqual(expect.objectContaining({ cancel_at_period_end: 0, provider_subscription_id: sub('down') }));
    });

    it('Stripe undid it but its answer was lost, and nobody insists: the job ends it there again, so both say the same', async () => {
        for (const [who, undo] of [['lost', () => ownerResumes('lost')], ['insists', () => platform('insists', { cancel_at_period_end: false })]] as const) {
            await ownerCancels(who);
            world.stripe.refusals.set(`POST /v1/subscriptions/${sub(who)}`, 500);
            expect((await undo()).status).toBeGreaterThanOrEqual(500);
            world.stripe.refusals.clear();
        }
        // One of them is asked again before the job runs: it goes on, and the job leaves it as it is
        expect((await ownerResumes('insists')).status).toBe(200);
        await world.maintenance();
        await world.maintenance();
        expect(told('lost')).toEqual(['true', 'false', 'true']);
        expect(await world.subscriptionOf('lost')).toEqual(expect.objectContaining({ cancel_at_period_end: 1, provider_subscription_id: sub('lost') }));
        expect(told('insists')).toEqual(['true', 'false', 'false']);
        expect(await world.subscriptionOf('insists')).toEqual(expect.objectContaining({ cancel_at_period_end: 0, provider_subscription_id: sub('insists') }));
        // It was not ended there: it can still be undone, and Stripe goes on with it
        expect((await ownerResumes('lost')).status).toBe(200);
        await world.maintenance();
        expect(told('lost')).toEqual(['true', 'false', 'true', 'false']);
        expect([world.stripe.count('DELETE', sub('lost')), world.stripe.count('DELETE', sub('insists'))]).toEqual([0, 0]);
        expect(await world.subscriptionOf('lost')).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: 0, provider_subscription_id: sub('lost') }));
    });

    it('the platform sends something wrong with the undo: nothing changes, and Stripe still ends it', async () => {
        await ownerCancels('wrong');
        expect((await platform('wrong', { cancel_at_period_end: false, current_period_end: 'not a date' })).status).toBe(400);
        expect(await world.subscriptionOf('wrong')).toEqual(expect.objectContaining({ cancel_at_period_end: 1 }));
        expect(told('wrong').slice(-1)).toEqual(['true']);
    });

    it('a company closes and then stays: the same', async () => {
        const closing = await world.api().delete(`/organization/delete?id=${world.orgs.closing}`).set(world.as('closing'));
        expect(closing.body.data).toEqual(expect.objectContaining({ status: 'closing_scheduled' }));
        expect(told('closing')).toEqual(['true']);
        world.stripe.refusals.set(`POST /v1/subscriptions/${sub('closing')}`, 400);
        expect((await world.api().post(`/organization/close_undo?id=${world.orgs.closing}`).set(world.as('closing')).send({})).body.data).toEqual(expect.objectContaining({ status: 'active', subscription_resumed: true }));
        world.stripe.refusals.clear();
        expect(await world.subscriptionOf('closing')).toEqual(expect.objectContaining({ cancel_at_period_end: 0, provider_subscription_id: null }));
        expect(world.stripe.count('DELETE', sub('closing'))).toBe(1);
    });

    it('Stripe charges one that was to end (it was never told): the period is paid, and Stripe is told now', async () => {
        // What an older version left: the platform had set it to end, and Stripe never knew
        await world.sql("UPDATE subscriptions SET cancel_at_period_end = 1, cancel_reason = 'admin' WHERE current_owner = ?", [world.orgs.charged]);
        await world.age('charged', 30 * DAY, -60_000);
        await world.stripeSays('invoice.paid', { id: `in_${run}_charged`, subscription: sub('charged'), billing_reason: 'subscription_cycle', amount_paid: 1400, currency: 'usd' });
        const row = await world.subscriptionOf('charged');
        expect(row).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: 1 }));
        expect(new Date(row.current_period_end).getTime()).toBeGreaterThan(Date.now() + 27 * DAY);
        expect(told('charged')).toEqual(['true']);
    });
});

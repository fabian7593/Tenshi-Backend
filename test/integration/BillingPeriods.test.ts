import { In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { SubscriptionChange } from '@TenshiJS/entity/BillingRecords';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { getPrice } from '@TenshiJS/billing/Plans';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { PlanChangeService } from '@TenshiJS/billing/PlanChangeService';
import { eventBus } from '@TenshiJS/events/EventBus';
import { systemContext } from '@TenshiJS/events/EventContext';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, periodWasPaid } from '../support/billing';

/*
    B1 against MariaDB: what the kinds of price do when a period ends (a prepaid one rolls to its next
    period by itself and then expires, with a notice before; a lifetime one rolls forever), one
    billing.period_started per period, and the edges of a change of plan (only recurring prices of
    the same currency, a charge without payments, a downgrade at once with a credit left over).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
const owner = (name: string) => ({ ownerId: user(name), tenantId: null, userId: user(name) });

describeWithDb('Prepaid and lifetime periods, the notice before the end, and the edges of a change of plan', () => {
    const subscriptions = new SubscriptionService(new SubscriptionRepository());
    const changes = new PlanChangeService(subscriptions);
    const prices: Record<string, number> = {};
    const started: any[] = [];
    let planId = 0;

    beforeAll(async () => {
        const ds = await Database.getInstance(applicationEntities(config));
        planId = (await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: `kinds-${run}`, name: 'Kinds', is_public: true }))).id;
        const add = async (name: string, columns: Record<string, unknown>) => {
            prices[name] = (await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: planId, currency: 'USD', interval: 'month', interval_count: 1, ...columns }))).id;
        };
        await add('prepaid', { type: 'prepaid', amount: 1000, period_count: 2 });
        await add('lifetime', { type: 'lifetime', amount: 5000, interval: null });
        await add('cheap', { type: 'recurring', amount: 150 });
        await add('basic', { type: 'recurring', amount: 300 });
        await add('premium', { type: 'recurring', amount: 600 });
        await add('colones', { type: 'recurring', amount: 90000, currency: 'CRC' });
        getPlanCatalog().invalidate();
        eventBus.on('billing.period_started', (event) => { if (String(event.userId).startsWith(run)) started.push(event); }, { name: 'test:periods-b1' });
    });

    afterAll(async () => {
        eventBus.off('billing.period_started', 'test:periods-b1');
        const ds = await Database.getInstance();
        await deleteBillingRecordsOf(ds, `${run}-%`);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        await ds.getRepository(PlanPrice).delete({ plan_id: planId });
        await ds.getRepository(Plan).delete({ id: planId });
        getPlanCatalog().invalidate();
        config.PLANS.DOWNGRADE_AT_PERIOD_END = true;
        await Database.closeConnection();
    });

    const charge = async (who: string, price: string) => {
        const { subscription, events } = await subscriptions.applyFreeCharge(owner(who), `kinds-${run}`, (await getPrice(prices[price]))!, null, 'subscription', (await getPrice(prices[price]))!.amount, null, undefined, null, { key: `${run}:${who}:${price}:${Math.random()}`, hash: 'h', userId: who });
        await events.publish();
        return subscription!;
    };
    const ds = () => Database.getInstance();
    const past = (ms: number) => new Date(Date.now() - ms);

    it('a prepaid subscription: its next period starts by itself until what is paid ends, then it expires; buying it again adds periods', async () => {
        const first = await charge('prepaid', 'prepaid');
        expect(first).toEqual(expect.objectContaining({ status: 'active', price_id: prices.prepaid, current_owner: user('prepaid') }));
        expect(new Date(first.expires_at!).getTime()).toBeGreaterThan(new Date(first.current_period_end).getTime());
        // The first period ended, what is paid did not: the second one starts (one event per period)
        // The first period really began 40 days ago: its record moves back with it. Without this, on a slow
        // machine "one second ago" falls in the same whole second as the first record (periods are stored
        // in whole seconds), the roll finds its period already recorded and periodsStarted is 0 (flaky).
        const firstStart = past(40 * 86_400_000);
        await (await ds()).query('UPDATE subscription_periods SET period_start = ? WHERE subscription_id = ?', [firstStart, first.id]);
        await (await ds()).query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [firstStart, past(1000), first.id]);
        const rolled = await subscriptions.runMaintenance();
        await rolled.events.publish();
        expect(rolled.result.periodsStarted).toBeGreaterThanOrEqual(1);
        expect(started.filter(event => event.subscriptionId === first.id)).toHaveLength(2);

        // Buying it again before the end adds two more periods to what is paid (no new period now)
        const before = (await (await ds()).getRepository(Subscription).findOneByOrFail({ id: first.id })).expires_at!;
        await charge('prepaid', 'prepaid');
        const extended = await (await ds()).getRepository(Subscription).findOneByOrFail({ id: first.id });
        expect(new Date(extended.expires_at!).getTime()).toBeGreaterThan(new Date(before).getTime() + 50 * 86_400_000);

        // The notice before the end is published once
        const notices: any[] = [];
        eventBus.on('subscription.expiring', (event) => { if (event.subscriptionId === first.id) notices.push(event); }, { name: 'test:expiring-b1' });
        await (await ds()).query('UPDATE subscriptions SET expires_at = ? WHERE id = ?', [new Date(Date.now() + 86_400_000), first.id]);
        for (let i = 0; i < 2; i++) await (await subscriptions.runMaintenance()).events.publish();
        expect(notices).toHaveLength(1);
        eventBus.off('subscription.expiring', 'test:expiring-b1');

        // What is paid ended: it expires (a prepaid one never renews by itself)
        const ending = past(1000);
        await (await ds()).query('UPDATE subscriptions SET current_period_end = ?, expires_at = ? WHERE id = ?', [ending, ending, first.id]);
        const ended = await subscriptions.runMaintenance();
        await ended.events.publish();
        expect((await (await ds()).getRepository(Subscription).findOneByOrFail({ id: first.id }))).toEqual(expect.objectContaining({ status: 'expired', current_owner: null }));
    });

    it('a lifetime subscription never ends: a new monthly period starts by itself', async () => {
        const life = await charge('lifetime', 'lifetime');
        expect(life.expires_at).toBeNull();
        await (await ds()).query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [past(70 * 86_400_000), past(40 * 86_400_000), life.id]);
        await (await subscriptions.runMaintenance()).events.publish();
        const after = await (await ds()).getRepository(Subscription).findOneByOrFail({ id: life.id });
        expect(after.status).toBe('active');
        expect(new Date(after.current_period_end).getTime()).toBeGreaterThan(Date.now());
        expect(started.filter(event => event.subscriptionId === life.id).length).toBeGreaterThanOrEqual(3);
    });

    it('a change of plan: only between recurring prices of one currency; a charge needs payments; a downgrade at once leaves a credit', async () => {
        const request = (who: string, price: string, key: string = `${run}-${who}-${price}`, hash: string = 'h') =>
            changes.change({ userId: user(who), toPriceId: prices[price], idempotencyKey: key, requestHash: hash, context: systemContext() });
        await expect(request('nobody', 'premium')).rejects.toMatchObject({ code: 'not_found' });
        await expect(request('lifetime', 'premium')).rejects.toThrow(/recurring price/);
        await expect(request('lifetime', 'prepaid')).rejects.toThrow(/active recurring price/);

        const basic = await charge('changer', 'basic');
        await periodWasPaid(await ds(), basic.id, (await getPrice(prices.basic))!.amount);
        await expect(request('changer', 'basic')).rejects.toThrow(/already on that price/);
        await expect(request('changer', 'colones')).rejects.toThrow(/keeps the currency/);
        // An upgrade with a charge and no way to pay it (no payments): refused, and the change is marked failed
        await expect(request('changer', 'premium')).rejects.toThrow(/Payments are turned off/);
        expect((await (await ds()).getRepository(SubscriptionChange).findOneByOrFail({ idempotency_key: `${user('changer')}:${run}-changer-premium` })).status).toBe('failed');
        // The same key again answers that change; another body with it is refused
        expect((await request('changer', 'premium')).created).toBe(false);
        await expect(request('changer', 'premium', `${run}-changer-premium`, 'other')).rejects.toMatchObject({ code: 'idempotency_key_reused' });

        // A downgrade at once (PLANS.DOWNGRADE_AT_PERIOD_END false): no charge, what is left stays as a credit
        config.PLANS.DOWNGRADE_AT_PERIOD_END = false;
        const down = await request('changer', 'cheap');
        expect(down.change).toEqual(expect.objectContaining({ kind: 'downgrade', status: 'applied', charge: 0 }));
        const now = await (await ds()).getRepository(Subscription).findOneByOrFail({ id: down.subscription.id });
        expect(now).toEqual(expect.objectContaining({ price_id: prices.cheap, credit_balance: Number(down.change.credit) - 150 }));
        expect(Number(down.change.credit)).toBeGreaterThan(290);
        config.PLANS.DOWNGRADE_AT_PERIOD_END = true;
        expect(await (await ds()).getRepository(SubscriptionChange).count({ where: { user_id: In([user('changer')]) } })).toBe(2);
    });
});

import { randomUUID } from 'crypto';
import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { defaultPlanCode, getPrice } from '@TenshiJS/billing/Plans';
import { nextChargeOf } from '@TenshiJS/billing/NextCharge';
import { assertChangeAllowed } from '@TenshiJS/billing/ChangeDecision';
import { ownerOfOrganization } from '@TenshiJS/billing/BillingOwner';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { BusinessMetricsService } from '@TenshiJS/billing/BusinessMetrics';
import { subscriptionToResponse } from '@TenshiJS/builtin/payments/dtos/PaymentDTO';
import { eventBus } from '@TenshiJS/events/EventBus';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    Phase 2.1p.2 against MariaDB: the complimentary plans (POST /subscriptions; the comped plans of Chargebee and Recurly). A plan the
    platform gives is never charged, never past_due and never gets a notice to pay: forever renews by itself free, with a date it ends
    that day, with neither it ends at the end of one period; then the owner is on the default plan. A purchase replaces it. The metrics
    leave it out of the counts, the mrr, the new paid subscriptions and the churn, and count it in complimentary_active. A complimentary
    plan of an agency covers its client workspaces (parent billing). The plan and its prices are of this run (currency Z2C).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
const CURRENCY = 'Z2C';
const DAY = 86_400_000;
const past = (ms: number) => new Date(Date.now() - ms);
const PAYMENT_NOTICES = ['subscription.renewal_due', 'subscription.renewal_failed', 'subscription.past_due', 'subscription.expiring'] as const;

describeWithDb('Complimentary plans: never charged, forever / until a date / one period, out of the revenue metrics', () => {
    const enqueued: number[] = [];
    // A provider that could charge a saved method: a complimentary plan must still never be queued for a renewal
    const subscriptions = new SubscriptionService(new SubscriptionRepository(), () => true, async (subscription) => { enqueued.push(subscription.id); });
    const metrics = new BusinessMetricsService();
    const planCode = `comp-${run}`;
    const prices: Record<string, number> = {};
    const seen: Array<{ event: string; payload: any }> = [];
    const stops: Array<() => void> = [];
    const saved = { renewal: config.PLANS.RENEWAL_NOTICE_DAYS, expiry: config.PLANS.EXPIRY_NOTICE_DAYS, subAccounts: config.TENANCY.SUB_ACCOUNTS, billing: config.TENANCY.SUB_ACCOUNT_BILLING };
    let planId = 0;
    let ticks = 0;
    const organizations: string[] = [];

    const ds = () => Database.getInstance();
    const row = async (id: number) => (await ds()).getRepository(Subscription).findOneByOrFail({ id });
    const maintenance = async () => {
        const done = await subscriptions.runMaintenance();
        await done.events.publish();
        return done.result;
    };
    const eventsOf = (id: number, names: readonly string[]) => seen.filter(item => item.payload.subscriptionId === id && names.includes(item.event));
    const now = () => metrics.compute({ from: new Date(2019, 3, 1), to: new Date(2019, 4, 1, 0, 0, 0, ++ticks) });

    beforeAll(async () => {
        const dataSource = await Database.getInstance(applicationEntities(config));
        planId = (await dataSource.getRepository(Plan).save(Object.assign(new Plan(), { code: planCode, name: 'Complimentary test', is_public: true }))).id;
        prices.monthly = (await dataSource.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), {
            plan_id: planId, currency: CURRENCY, type: 'recurring', amount: 900, interval: 'month', interval_count: 1,
        }))).id;
        getPlanCatalog().invalidate();
        config.PLANS.RENEWAL_NOTICE_DAYS = 7;
        config.PLANS.EXPIRY_NOTICE_DAYS = 7;
        for (const name of ['subscription.activated', 'subscription.expired', 'billing.period_started', ...PAYMENT_NOTICES] as const) {
            stops.push(eventBus.on(name, (payload: any) => { if (String(payload.userId).startsWith(run)) seen.push({ event: name, payload }); }, { name: `test:comp-${name}` }));
        }
    });

    afterAll(async () => {
        for (const stop of stops) stop();
        Object.assign(config.PLANS, { RENEWAL_NOTICE_DAYS: saved.renewal, EXPIRY_NOTICE_DAYS: saved.expiry });
        Object.assign(config.TENANCY, { SUB_ACCOUNTS: saved.subAccounts, SUB_ACCOUNT_BILLING: saved.billing });
        setTenancyModeForTests(null);
        const dataSource = await ds();
        await deleteBillingRecordsOf(dataSource, `${run}-%`);
        await dataSource.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        if (organizations.length > 0) await dataSource.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        await dataSource.getRepository(PlanPrice).delete({ plan_id: planId });
        await dataSource.getRepository(Plan).delete({ id: planId });
        getPlanCatalog().invalidate();
        await Database.closeConnection();
    });

    it('forever: complimentary, no end, no next charge; each period a free one starts by itself, never queued, never past_due, no notice to pay', async () => {
        const { subscription, events } = await subscriptions.assign(user('forever'), planCode, null, undefined, { forever: true });
        await events.publish();
        expect(subscription).toEqual(expect.objectContaining({ complimentary: true, expires_at: null, status: 'active', provider: null, price_id: prices.monthly }));
        expect(eventsOf(subscription.id, ['subscription.activated'])).toEqual([expect.objectContaining({ payload: expect.objectContaining({ complimentary: true }) })]);
        expect(await nextChargeOf(subscription)).toBeNull();
        const answer = subscriptionToResponse(await row(subscription.id));
        expect(answer).toEqual(expect.objectContaining({ complimentary: true, ends_at: null, renewal_notice_at: null, renews_automatically: false }));
        let refusal: string | null = null;
        try { assertChangeAllowed(subscription, null, { id: 1 } as any, null); } catch (error: any) { refusal = error.code; }
        expect(refusal).toBe('complimentary');

        // Inside the window of the notice to pay (and with a method Tenshi could charge): no notice
        await (await ds()).query('UPDATE subscriptions SET current_period_end = ?, provider = ?, payment_method_ref = ? WHERE id = ?', [new Date(Date.now() + DAY), 'fake', 'pm_test', subscription.id]);
        await maintenance();
        expect(eventsOf(subscription.id, PAYMENT_NOTICES)).toEqual([]);

        // The period ended: the next free one starts (the credits of the plan come with it), nothing is queued nor charged
        const startedBefore = eventsOf(subscription.id, ['billing.period_started']).length;
        await (await ds()).query('UPDATE subscription_periods SET period_start = ? WHERE subscription_id = ?', [past(40 * DAY), subscription.id]);
        await (await ds()).query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [past(40 * DAY), past(1000), subscription.id]);
        const result = await maintenance();
        expect(result.periodsStarted).toBeGreaterThanOrEqual(1);
        const after = await row(subscription.id);
        expect(after).toEqual(expect.objectContaining({ status: 'active', complimentary: true, past_due_since: null, expires_at: null }));
        expect(new Date(after.current_period_end).getTime()).toBeGreaterThan(Date.now());
        expect(eventsOf(subscription.id, ['billing.period_started']).length).toBeGreaterThan(startedBefore);
        expect(enqueued).not.toContain(subscription.id);
        expect(eventsOf(subscription.id, PAYMENT_NOTICES)).toEqual([]);
    });

    it('with a date: it ends that day (a period never goes past it), never the notice before the end; then the owner is on the default plan', async () => {
        // Whole seconds, like the column
        const until = new Date(Math.floor((Date.now() + 45 * DAY) / 1000) * 1000);
        const { subscription, events } = await subscriptions.assign(user('until'), planCode, until);
        await events.publish();
        expect(new Date(subscription.expires_at!).getTime()).toBe(until.getTime());
        expect(new Date(subscription.current_period_end).getTime()).toBeLessThan(until.getTime());
        expect(subscriptionToResponse(subscription).ends_at).toEqual(until);

        // A period that ends before the date rolls, capped at the date
        const soon = new Date(Date.now() + 2 * DAY);
        await (await ds()).query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ?, expires_at = ? WHERE id = ?', [past(40 * DAY), past(1000), soon, subscription.id]);
        await maintenance();
        const rolled = await row(subscription.id);
        expect(rolled.status).toBe('active');
        expect(new Date(rolled.current_period_end).getTime()).toBe(new Date(rolled.expires_at!).getTime());
        expect(eventsOf(subscription.id, PAYMENT_NOTICES)).toEqual([]);

        // The day came: it expires (subscription.expired: the plan fit of 2.1p runs) and the owner is on the default plan
        await (await ds()).query('UPDATE subscriptions SET current_period_end = ?, expires_at = ? WHERE id = ?', [past(1000), past(1000), subscription.id]);
        const result = await maintenance();
        expect(result.expired).toBeGreaterThanOrEqual(1);
        expect(await row(subscription.id)).toEqual(expect.objectContaining({ status: 'expired', current_owner: null, past_due_since: null }));
        expect(eventsOf(subscription.id, ['subscription.expired'])).toHaveLength(1);
        expect(await subscriptions.planCodeOf(user('until'))).toBe(await defaultPlanCode());
        expect(enqueued).not.toContain(subscription.id);
    });

    it('with neither: it ends at the end of one period, with no charge attempt; forever and a date together are refused', async () => {
        const { subscription, events } = await subscriptions.assign(user('once'), planCode, null);
        await events.publish();
        expect(new Date(subscription.expires_at!).getTime()).toBe(new Date(subscription.current_period_end).getTime());
        await (await ds()).query('UPDATE subscriptions SET provider = ?, payment_method_ref = ?, current_period_end = ?, expires_at = ? WHERE id = ?', ['fake', 'pm_test', past(1000), past(1000), subscription.id]);
        await maintenance();
        expect(await row(subscription.id)).toEqual(expect.objectContaining({ status: 'expired', past_due_since: null }));
        expect(enqueued).not.toContain(subscription.id);
        expect(eventsOf(subscription.id, PAYMENT_NOTICES)).toEqual([]);

        await expect(subscriptions.assign(user('both'), planCode, new Date(Date.now() + DAY), undefined, { forever: true }))
            .rejects.toEqual(expect.objectContaining({ code: 'invalid_request' }));
    });

    it('a purchase replaces the complimentary plan (even of the same plan): a new paid subscription that counts as new, the gift is never churn', async () => {
        const before = await now();
        const { subscription: gift, events } = await subscriptions.assign(user('buyer'), planCode, null, undefined, { forever: true });
        await events.publish();
        const during = await now();
        // Out of the counts, the plans and the mrr; in complimentary_active
        expect(during.complimentary_active).toBe(before.complimentary_active + 1);
        expect(during.counts.active).toBe(before.counts.active);
        expect(during.mrr[CURRENCY]).toBeUndefined();
        expect(during.plans.find(plan => plan.plan_code === planCode)).toBeUndefined();

        const paid = await subscriptions.applyFreeCharge({ ownerId: user('buyer'), tenantId: null, userId: user('buyer') }, planCode, (await getPrice(prices.monthly))!,
            null, 'subscription', 900, null, undefined, null, { key: `${run}:buy`, hash: 'h', userId: user('buyer') });
        await paid.events.publish();
        expect(paid.subscription!.id).not.toBe(gift.id);
        expect(paid.subscription).toEqual(expect.objectContaining({ complimentary: false, replaces_subscription_id: gift.id, status: 'active' }));
        expect(await row(gift.id)).toEqual(expect.objectContaining({ status: 'canceled', cancel_reason: 'plan_replaced', current_owner: null }));
        const afterBuy = await now();
        expect(afterBuy.complimentary_active).toBe(before.complimentary_active);
        expect(afterBuy.counts.active).toBe(before.counts.active + 1);
        expect(afterBuy.mrr[CURRENCY]).toBe(900);

        // New paid in a range: the purchase that replaced a gift counts, the gift itself never does; the end of a gift is never churn
        const range = { from: past(DAY), to: new Date(Date.now() + DAY + (++ticks)) };
        const inRange = await metrics.compute(range);
        const { subscription: other, events: more } = await subscriptions.assign(user('ending'), planCode, null);
        await more.publish();
        await (await subscriptions.adminUpdate(other.id, { status: 'expired' })).events.publish();
        const later = await metrics.compute({ from: range.from, to: new Date(range.to.getTime() + (++ticks)) });
        expect(later.new_subscriptions).toBe(inRange.new_subscriptions);
        expect(later.churned).toBe(inRange.churned);
        expect(inRange.new_subscriptions).toBeGreaterThanOrEqual(1);
    });

    it('an agency with a complimentary plan covers its client workspaces (parent billing)', async () => {
        setTenancyModeForTests('multi');
        Object.assign(config.TENANCY, { SUB_ACCOUNTS: true, SUB_ACCOUNT_BILLING: 'parent' });
        const agency = randomUUID();
        const workspace = randomUUID();
        organizations.push(workspace, agency);
        const dataSource = await ds();
        await dataSource.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', NULL)", [agency, `${run} agency`]);
        await dataSource.query("INSERT INTO organizations (id, name, status, created_by, parent_id, billing_mode) VALUES (?, ?, 'active', NULL, ?, 'parent')", [workspace, `${run} workspace`, agency]);
        const payer = user('agency');
        const { events } = await runWithTenant(agency, () => subscriptions.assign(payer, planCode, null, undefined, { owner: ownerOfOrganization(agency, payer), forever: true }));
        await events.publish();
        expect(await runWithTenant(workspace, () => subscriptions.planCodeOf(payer))).toBe(planCode);
        expect((await subscriptions.records.currentOf(agency))?.complimentary).toBe(true);
        setTenancyModeForTests(null);
    });
});

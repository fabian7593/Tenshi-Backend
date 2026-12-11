import request from 'supertest';
import { Express } from 'express';
import { EntityManager, In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { withoutTenant } from '@TenshiJS/tenancy/TenantContext';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { PlanIntent } from '@TenshiJS/entity/PlanIntent';
import { Consent } from '@TenshiJS/entity/Consent';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { paymentServices } from '@TenshiJS/payments';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    end to end, in multi-tenant mode: PER-SEAT BILLING (2.1r). A plan costs 7.00 per person and month, and the company buys seats:
      - buy 3 (21.00), the 4th person gets 402 with per_seat, raise to 5 with half the period left (7.00 now, same billing date), and the
        invitation goes out; raising twice, on the last day (free), with the next period paid, paid too late, and with Stripe renewing;
      - a raise, an undo or a cancel made while the maintenance runs is never lost;
      - lower to 2 with 3 in use (409), lower to 4 (it waits for the end of the period), undo it;
      - each renewal charges amount x seats, also with fewer seats that wait, paid early or at the end; the receipts and the MRR say the same;
      - a coupon is over the total; without a quantity the seats in use are bought; a trial changes seats with no charge;
      - a gift of the platform with seats; a workspace its agency pays for; a plan without a price per seat works as always.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const PEOPLE = ['owner', 'ana', 'buyer', 'trier', 'twice', 'late', 'stripe', 'gifted', 'agent', 'flat'];
const emailOf = (who: string) => `${run}-${who}@example.com`;
/** team is paid per seat (with a trial price too), flat is a tier with 3 members, agency is per seat with a client workspace */
const PLANS = { team: `seat-team-${run}`, flat: `seat-flat-${run}`, agency: `seat-agency-${run}` };
const TEAM = 'Team';

describeWithDb('e2e: per-seat billing (buy, raise, lower, renew, coupon, receipt, metrics)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const couponIds: number[] = [];
    const prices: Record<string, number> = {};
    const original = { seats: config.TENANCY.SEATS, sub: config.TENANCY.SUB_ACCOUNTS, billing: config.TENANCY.SUB_ACCOUNT_BILLING, trial: config.PLANS.TRIAL_PAYMENT_METHOD,
                       notices: config.NOTIFICATIONS.BILLING_UPDATES_ENABLED };
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const fits = (body: unknown, route: string, method: string) => expect(responseProblems(body, route, method)).toEqual([]);
    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    const card = { provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };
    const post = (path: string, who: string, body: Record<string, unknown>, key: string = newKey()) => api().post(path).set(as(who)).set('Idempotency-Key', key).send(body);
    const buy = (who: string, body: Record<string, unknown>, key?: string) => post('/me/subscription', who, { ...card, ...body }, key);
    const setSeats = (who: string, quantity: unknown, key?: string) => post('/me/subscription/seats', who, { ...card, quantity }, key);
    const mine = async (who: string) => {
        const answer = await api().get('/me/subscription').set(as(who));
        expect(answer.status).toBe(200);
        fits(answer.body, '/me/subscription', 'get');
        return answer.body.data;
    };
    const invite = (who: string, name: string) => api().post('/organization_invitation/add').set(as(who)).send({ email: emailOf(name), send_email: false });
    const subscriptionOf = async (who: string) => (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ current_owner: orgs[who] });
    const paymentsOf = async (who: string, purpose: string): Promise<Array<{ amount: number; quantity: number | null; discount: number }>> =>
        (await sql('SELECT amount, quantity, discount_amount FROM payments WHERE user_id = ? AND purpose = ? AND status = ? ORDER BY id', [ids[who], purpose, 'succeeded']))
            .map((row: any) => ({ amount: Number(row.amount), quantity: row.quantity === null ? null : Number(row.quantity), discount: Number(row.discount_amount ?? 0) }));
    const periodsOf = async (who: string): Promise<Array<{ quantity: number; period_start: Date; period_end: Date }>> =>
        sql('SELECT quantity, period_start, period_end FROM subscription_periods WHERE subscription_id = ? ORDER BY period_start', [(await subscriptionOf(who)).id]);
    const receiptsOf = async (who: string) => {
        const list = (await api().get('/me/receipts').set(as(who))).body.data as any[];
        return Promise.all(list.map(async row => (await api().get(`/me/receipts/get?id=${row.id}`).set(as(who))).body.data));
    };
    const whole = (time: number) => new Date(Math.floor(time / 1000) * 1000);
    /** The period of [who] (and its record) started [startedAgo] ms ago and ends in [endsIn] ms. */
    const age = async (who: string, startedAgo: number, endsIn: number) => {
        const { id } = await subscriptionOf(who);
        const dates = [whole(Date.now() - startedAgo), whole(Date.now() + endsIn)];
        // The periods before it were earlier too (two of them never start at the same moment)
        await sql('UPDATE subscription_periods SET period_start = period_start - INTERVAL 60 DAY, period_end = period_end - INTERVAL 60 DAY WHERE subscription_id = ? ORDER BY period_start', [id]);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [...dates, id]);
        await sql('UPDATE subscription_periods SET period_start = ?, period_end = ? WHERE subscription_id = ? ORDER BY id DESC LIMIT 1', [...dates, id]);
        await sql("UPDATE subscription_changes SET effective_at = ? WHERE subscription_id = ? AND status = 'scheduled'", [dates[1], id]);
    };
    const maintenance = async () => {
        const { events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
    };
    /** The period ends and Tenshi renews by itself with the saved method (each end is another minute: one end is charged once). */
    let renewals = 0;
    const renewByItself = async (who: string) => {
        await age(who, 30 * DAY, -60_000 * ++renewals);
        await maintenance();
        await paymentServices().maintenance.chargeRenewal((await subscriptionOf(who)).id);
    };
    const enter = async (who: string, organizationId: string) => {
        const entered = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect({ who, status: entered.status }).toEqual({ who, status: 200 });
        tokens[who] = entered.body.data.access_token;
    };
    const addPrice = (planId: number, body: Record<string, unknown>) => api().post('/plan_price/add').set(as('root')).send({ plan_id: planId, type: 'recurring', currency: 'USD', interval: 'month', ...body });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.TENANCY.SEATS = true;
        config.TENANCY.SUB_ACCOUNTS = true;
        config.TENANCY.SUB_ACCOUNT_BILLING = 'parent';
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        resetCapabilitiesCacheForTests();
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        const login = async (email: string, password: string) => (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.root = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Seats ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = await login(emailOf(who), PASSWORD);
            if (who === 'ana') continue;
            const company = await api().post('/organization/add').set(as(who)).send({ name: `Seats ${who} ${run}` });
            expect(company.status).toBe(200);
            orgs[who] = company.body.data.id;
            await enter(who, orgs[who]);
        }
    });

    afterAll(async () => {
        config.TENANCY.SEATS = original.seats;
        config.TENANCY.SUB_ACCOUNTS = original.sub;
        config.TENANCY.SUB_ACCOUNT_BILLING = original.billing;
        config.PLANS.TRIAL_PAYMENT_METHOD = original.trial;
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = original.notices;
        resetCapabilitiesCacheForTests();
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM receipts WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM payments WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
        if (couponIds.length > 0) await ds.query('DELETE FROM coupons WHERE id IN (?)', [couponIds]);
        await ds.query('DELETE FROM organization_client_assignments WHERE agency_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organization_agency_rules WHERE agency_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organizations WHERE id IN (?) AND parent_id IS NOT NULL', [organizations]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_limits WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        await restoreAdminRole();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [config.TENANCY.OWNER_ROLE, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email', 'event:credits:period-grant']]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        const people = (await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'], withDeleted: true })).map(user => String(user.id));
        await ds.getRepository(PlanIntent).delete({ user_id: In(people) });
        await ds.getRepository(Consent).delete({ user_id: In(people) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('the platform makes a price per seat: never a lifetime one, and only while there are seats; GET /plans says it', async () => {
        for (const [key, name, limits] of [['team', TEAM, { members: 2 }], ['flat', 'Flat', { members: 3 }], ['agency', 'Agency', { members: 2, client_workspaces: 1 }]] as const) {
            const plan = await api().post('/plan/add').set(as('root')).send({ code: PLANS[key], name, limits });
            expect({ status: plan.status, body: plan.body.data }).toEqual(expect.objectContaining({ status: 200 }));
            planIds.push(plan.body.data.id);
            if (key === 'flat') prices.flat = (await addPrice(plan.body.data.id, { amount: 2000 })).body.data.id;
            if (key === 'agency') prices.agency = (await addPrice(plan.body.data.id, { amount: 900, per_seat: true })).body.data.id;
        }
        const [team] = planIds;
        const month = await addPrice(team, { amount: 700, per_seat: true });
        expect(month.status).toBe(200);
        expect(month.body.data).toEqual(expect.objectContaining({ amount: 700, per_seat: true }));
        prices.month = month.body.data.id;
        prices.year = (await addPrice(team, { amount: 7200, per_seat: true, interval: 'year' })).body.data.id;
        prices.trial = (await addPrice(team, { amount: 800, per_seat: true, trial_days: 10 })).body.data.id;

        const lifetime = await addPrice(team, { amount: 9900, per_seat: true, type: 'lifetime', interval: null });
        expect(lifetime.status).toBe(400);
        expect(lifetime.body.data.errors).toEqual([expect.objectContaining({ field: 'per_seat' })]);
        config.TENANCY.SEATS = false;
        try {
            const off = await addPrice(team, { amount: 700, per_seat: true });
            expect(off.status).toBe(400);
            expect(off.body.data.errors).toEqual([expect.objectContaining({ field: 'per_seat' })]);
            // With the seats off it is not on sale: there would be nothing to count
            expect((await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 })).status).toBe(400);
        } finally {
            config.TENANCY.SEATS = true;
        }
        getPlanCatalog().invalidate();
        const listed = (await api().get('/plans').set('x-api-key', apiKey)).body.data.plans.find((plan: any) => plan.code === PLANS.team);
        expect(listed).toEqual(expect.objectContaining({ price: 700, per_seat: true }));
        expect(listed.prices.map((price: any) => [price.id, price.per_seat])).toEqual(expect.arrayContaining([[prices.month, true], [prices.year, true]]));
    });

    it('the choice made before paying keeps the seats: PUT /me/plan_intent, GET /me/context and the registration', async () => {
        const choose = (body: Record<string, unknown>) => api().put('/me/plan_intent').set(as('owner')).send({ plan_code: PLANS.team, ...body });
        const chosen = await choose({ price_id: prices.month, quantity: 5 });
        expect(chosen.status).toBe(200);
        fits(chosen.body, '/me/plan_intent', 'put');
        expect(chosen.body.data).toEqual(expect.objectContaining({ plan_code: PLANS.team, price_id: prices.month, quantity: 5 }));
        const context = await api().get('/me/context').set(as('owner'));
        fits(context.body, '/me/context', 'get');
        expect(context.body.data.plan_intent).toEqual(expect.objectContaining({ price_id: prices.month, quantity: 5 }));
        // Validated like the purchase; a refused one leaves the choice as it was
        const problem = async (body: Record<string, unknown>) => (await choose(body)).body.data.errors.map((error: any) => `${error.field}:${error.code}`);
        for (const quantity of [0, -1, 1.5, '3', 100_001]) expect(await problem({ price_id: prices.month, quantity })).toEqual(['quantity:out_of_range']);
        expect(await problem({ plan_code: PLANS.flat, price_id: prices.flat, quantity: 5 })).toEqual(['quantity:invalid']);
        expect((await api().get('/me/context').set(as('owner'))).body.data.plan_intent.quantity).toBe(5);
        // Without a price the plan is enough (it sells by seat), and without seats there is nothing to keep
        expect((await choose({ quantity: 2 })).body.data).toEqual(expect.objectContaining({ price_id: null, quantity: 2 }));
        expect((await choose({ price_id: prices.month })).body.data.quantity).toBeNull();

        // A visitor that picks 5 seats and signs up finds them
        const email = emailOf('visitor');
        const registered = await api().post('/auth/register').set('x-api-key', apiKey).send({ first_name: 'Ana', last_name: 'Visitor', email, password: PASSWORD, consents: requiredConsents(),
            plan_intent: { plan_code: PLANS.team, price_id: prices.month, quantity: 5 } });
        expect(registered.status).toBe(200);
        expect(await sql('SELECT price_id, quantity FROM plan_intents WHERE user_id = (SELECT id FROM users WHERE email = ?)', [email])).toEqual([{ price_id: prices.month, quantity: 5 }]);
    });

    it('buying 3 seats charges 3 x 7.00, and 3 people fit: the 4th gets 402 with per_seat', async () => {
        for (const quantity of [0, -1, 1.5, '3', 100_001]) {
            const refused = await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity });
            expect({ quantity, status: refused.status }).toEqual({ quantity, status: 400 });
            expect(refused.body.data.errors).toEqual([expect.objectContaining({ field: 'quantity' })]);
        }
        const key = newKey();
        const bought = await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 }, key);
        expect(bought.status).toBe(200);
        fits(bought.body, '/me/subscription', 'post');
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: 2100, amount_display: '21.00', quantity: 3, status: 'succeeded', purpose: 'subscription' }));
        expect(bought.body.data.subscription).toEqual(expect.objectContaining({ plan_code: PLANS.team, quantity: 3, status: 'active' }));
        // The same key answers the same payment: one charge
        expect((await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 }, key)).body.data.payment.id).toBe(bought.body.data.payment.id);
        expect((await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity: 4 }, key)).status).toBe(422);
        expect(await paymentsOf('owner', 'subscription')).toEqual([{ amount: 2100, quantity: 3, discount: 0 }]);

        const now = await mine('owner');
        expect(now.seats).toEqual({ per_seat: true, quantity: 3, limit: 3, used: 1, available: 2 });
        expect(now.subscription.price).toEqual(expect.objectContaining({ amount: 700, per_seat: true, total: 2100, total_display: '21.00' }));
        expect(now.subscription.next_charge).toEqual(expect.objectContaining({ quantity: 3, amount: 2100, total: 2100 }));

        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.ana })).status).toBe(200);
        expect((await invite('owner', 'third')).status).toBe(200);
        const fourth = await invite('owner', 'fourth');
        expect(fourth.status).toBe(402);
        // The limit is what was bought (3), not the limit of the plan (2)
        expect(fourth.body.data).toEqual(expect.objectContaining({ reason: 'seats_limit', metric: 'members', limit: 3, used: 3, per_seat: true, plan: PLANS.team }));
        const usage = await api().get('/me/usage').set(as('owner'));
        fits(usage.body, '/me/usage', 'get');
        expect(usage.body.data.seats).toEqual({ per_seat: true, quantity: 3, limit: 3, used: 3, available: 0 });
        expect(usage.body.data.metrics).toContainEqual(expect.objectContaining({ metric: 'members', limit: 3, used: 3, remaining: 0 }));
    });

    it('raising to 5 with half the period left charges 7.00 (2 seats x 7.00 / 2), once; the billing date stays and the invitation goes out', async () => {
        await age('owner', 15 * DAY, 15 * DAY);
        const before = (await mine('owner')).subscription;
        const quote = await api().get('/me/subscription/seats/quote?quantity=5').set(as('owner'));
        expect(quote.status).toBe(200);
        fits(quote.body, '/me/subscription/seats/quote', 'get');
        expect(quote.body.data).toEqual(expect.objectContaining({ kind: 'upgrade', applies: 'now', from_quantity: 3, to_quantity: 5, current_amount: 2100, new_amount: 3500, credit: 0, over: [],
            new_period_start: before.current_period_start, new_period_end: before.current_period_end, added_seats_until: before.current_period_end }));
        // 7.00 to the cent in ChangeDecision.test.ts; here some seconds of the period have passed (a cent at most)
        expect(quote.body.data.charge_now).toBeGreaterThanOrEqual(699);
        expect(quote.body.data.charge_now).toBeLessThanOrEqual(700);

        const key = newKey();
        const raised = await setSeats('owner', 5, key);
        expect(raised.status).toBe(200);
        fits(raised.body, '/me/subscription/seats', 'post');
        const { change, payment, subscription } = raised.body.data;
        expect(change).toEqual(expect.objectContaining({ kind: 'upgrade', status: 'applied', credit: 0, from_quantity: 3, to_quantity: 5, from_price_id: prices.month, to_price_id: prices.month,
            added_seats_until: before.current_period_end }));
        expect([699, 700]).toContain(change.charge);
        expect(payment).toEqual(expect.objectContaining({ amount: change.charge, quantity: 5, purpose: 'change', status: 'succeeded' }));
        expect(subscription).toEqual(expect.objectContaining({ quantity: 5, current_period_start: before.current_period_start, current_period_end: before.current_period_end }));
        expect((await mine('owner')).subscription.next_charge).toEqual(expect.objectContaining({ quantity: 5, amount: 3500, total: 3500 }));
        // No new period: the one in course has the new seats
        expect(await periodsOf('owner')).toEqual([expect.objectContaining({ quantity: 5 })]);
        expect((await setSeats('owner', 5, key)).body.data.change.id).toBe(change.id);
        expect(await paymentsOf('owner', 'change')).toEqual([{ amount: change.charge, quantity: 5, discount: 0 }]);

        expect((await invite('owner', 'fourth')).status).toBe(200);
        expect((await mine('owner')).seats).toEqual({ per_seat: true, quantity: 5, limit: 5, used: 4, available: 1 });

        const again = await setSeats('owner', 5);
        expect(again.status).toBe(400);
        expect((await setSeats('owner', undefined)).body.data.errors).toEqual([expect.objectContaining({ field: 'quantity', code: 'required' })]);
        expect((await api().get('/me/subscription/seats/quote').set(as('owner'))).status).toBe(400);
    });

    it('a person without organization.billing neither sees the price of more seats nor buys them', async () => {
        await enter('ana', orgs.owner);
        expect((await setSeats('ana', 9)).status).toBe(403);
        expect((await api().get('/me/subscription/seats/quote?quantity=9').set(as('ana'))).status).toBe(403);
    });

    it('lowering needs the people to fit (409), waits for the end of the period, and can be undone', async () => {
        const list = await api().get('/organization_invitation/get_all').set(as('owner'));
        const pending = list.body.data.find((row: any) => row.email === emailOf('fourth') && row.status === 'pending');
        expect((await api().delete(`/organization_invitation/delete?id=${pending.id}`).set(as('owner'))).status).toBe(200);

        const over = [{ metric: 'members', limit: 2, used: 3, members: 2, invitations: 1 }];
        const tooFew = await setSeats('owner', 2);
        expect(tooFew.status).toBe(409);
        expect(tooFew.body.data).toEqual(expect.objectContaining({ reason: 'plan_over_limit', over }));
        expect((await api().get('/me/subscription/seats/quote?quantity=2').set(as('owner'))).body.data.over).toEqual(over);
        const fit = await api().get(`/me/subscription/fit?plan_code=${PLANS.team}&quantity=2`).set(as('owner'));
        expect(fit.body.data).toEqual({ plan_code: PLANS.team, fits: false, over, quantity: 2 });

        const lowered = await setSeats('owner', 4);
        expect(lowered.status).toBe(200);
        expect(lowered.body.data.change).toEqual(expect.objectContaining({ kind: 'downgrade', status: 'scheduled', charge: 0, from_quantity: 5, to_quantity: 4 }));
        expect(lowered.body.data.payment).toBeNull();
        const waiting = await mine('owner');
        expect(waiting.subscription).toEqual(expect.objectContaining({ quantity: 5 }));
        expect(waiting.subscription.scheduled_change).toEqual(expect.objectContaining({ price_id: prices.month, quantity: 4, amount: 2800, amount_display: '28.00' }));
        expect(waiting.subscription.next_charge).toEqual(expect.objectContaining({ quantity: 4, amount: 2800, total: 2800 }));
        expect(waiting.seats.limit).toBe(5);

        const undone = await api().post('/me/subscription/change/cancel').set(as('owner')).send({});
        expect(undone.status).toBe(200);
        expect(undone.body.data).toEqual(expect.objectContaining({ quantity: 5, scheduled_change: null }));
        expect(undone.body.data.next_charge).toEqual(expect.objectContaining({ quantity: 5, total: 3500 }));
    });

    it('the renewal charges 5 x 7.00, and with fewer seats waiting it charges those and the company has them', async () => {
        await renewByItself('owner');
        expect(await paymentsOf('owner', 'renewal')).toEqual([{ amount: 3500, quantity: 5, discount: 0 }]);
        expect(await subscriptionOf('owner')).toEqual(expect.objectContaining({ quantity: 5, status: 'active' }));

        expect((await setSeats('owner', 4)).body.data.change.status).toBe('scheduled');
        await renewByItself('owner');
        expect((await paymentsOf('owner', 'renewal'))[1]).toEqual({ amount: 2800, quantity: 4, discount: 0 });
        expect(await subscriptionOf('owner')).toEqual(expect.objectContaining({ quantity: 4, scheduled_price_id: null, scheduled_quantity: null }));
        expect((await mine('owner')).seats).toEqual({ per_seat: true, quantity: 4, limit: 4, used: 3, available: 1 });
    });

    it('people that came after the lowering was asked for: the ones that do not fit are paused when it applies', async () => {
        expect((await setSeats('owner', 3)).body.data.change.status).toBe('scheduled');
        // 4 in use while it waits: the 4 seats are still paid
        expect((await invite('owner', 'late')).status).toBe(200);
        await renewByItself('owner');
        expect(await subscriptionOf('owner')).toEqual(expect.objectContaining({ quantity: 3 }));
        for (let attempt = 0; attempt < 50 && (await mine('owner')).seats.used > 3; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        expect((await mine('owner')).seats).toEqual(expect.objectContaining({ limit: 3, used: expect.any(Number) }));
        expect((await mine('owner')).seats.used).toBeLessThanOrEqual(3);
        // Nobody was asked to pay more: 3 x 7.00
        expect((await paymentsOf('owner', 'renewal'))[2]).toEqual({ amount: 2100, quantity: 3, discount: 0 });
    });

    it('paying the next period early charges the seats that wait, and the seats of now stay until the old end', async () => {
        expect((await setSeats('owner', 4)).body.data.change.status).toBe('applied');
        expect((await setSeats('owner', 3)).body.data.change.status).toBe('scheduled');
        await sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?', [(await subscriptionOf('owner')).id]);
        const paid = await post('/me/subscription/renew', 'owner', card);
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: 2100, quantity: 3, purpose: 'renewal' }));
        expect((await mine('owner')).seats.limit).toBe(4);
        // Another number of seats is not a renewal: it has its own route
        const other = await buy('owner', { plan_code: PLANS.team, price_id: prices.month, quantity: 9 });
        expect(other.status).toBe(400);
        expect(other.body.data.errors).toEqual([expect.objectContaining({ field: 'quantity', code: 'invalid' })]);
    });

    it('raising with the next period paid charges the added seats of the time left and the ones of the paid period; no date moves', async () => {
        // 4 seats now and the next period paid for 3 (above); half of the period in course is left, then the paid one (30 days)
        const { id } = await subscriptionOf('owner');
        const now = Math.floor(Date.now() / 1000) * 1000;
        const [start, end, paidEnd] = [now - 15 * DAY, now + 15 * DAY, now + 45 * DAY].map(time => new Date(time));
        // The paid period gets its record when it starts: the last one is the period in course
        await sql('UPDATE subscription_periods SET period_start = ?, period_end = ? WHERE subscription_id = ? ORDER BY id DESC LIMIT 1', [start, end, id]);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [end, paidEnd, id]);
        await sql("UPDATE subscription_changes SET effective_at = ? WHERE subscription_id = ? AND status = 'scheduled'", [end, id]);

        const quote = (await api().get('/me/subscription/seats/quote?quantity=6').set(as('owner'))).body.data;
        // 2 more seats for the 15 of 30 days left (7.00) and 3 more for the whole paid period (21.00)
        expect(quote).toEqual(expect.objectContaining({ credit: 0, new_period_start: end.toISOString(), new_period_end: paidEnd.toISOString(), added_seats_until: paidEnd.toISOString() }));
        expect([2799, 2800]).toContain(quote.charge_now);
        const raised = await setSeats('owner', 6);
        expect(raised.status).toBe(200);
        expect(raised.body.data.change).toEqual(expect.objectContaining({ status: 'applied', from_quantity: 4, to_quantity: 6, added_seats_until: paidEnd.toISOString() }));
        expect([2799, 2800]).toContain(raised.body.data.payment.amount);
        const after = await subscriptionOf('owner');
        expect(after).toEqual(expect.objectContaining({ quantity: 6, scheduled_price_id: null, scheduled_quantity: null }));
        expect(new Date(after.current_period_end as Date).getTime()).toBe(paidEnd.getTime());
        expect((await periodsOf('owner')).slice(-2).map(period => Number(period.quantity))).toEqual([expect.any(Number), 6]);
        const shown = await mine('owner');
        expect(shown.seats.limit).toBe(6);
        expect(shown.subscription.scheduled_change).toBeNull();
        expect(shown.subscription.next_charge).toEqual(expect.objectContaining({ quantity: 6, total: 4200 }));
    });

    it('the receipts say the seats and the price of each one', async () => {
        const receipts = await receiptsOf('owner');
        const lines = receipts.map(receipt => receipt.lines[0]);
        expect(lines).toContainEqual({ description: `${TEAM} (monthly): 3 seats × $7.00`, quantity: 3, amount: 2100, amount_display: '21.00' });
        expect(lines).toContainEqual({ description: `${TEAM} (monthly): 5 seats × $7.00`, quantity: 5, amount: 3500, amount_display: '35.00' });
        expect(lines).toContainEqual({ description: `${TEAM} (monthly): 4 seats × $7.00`, quantity: 4, amount: 2800, amount_display: '28.00' });
        // The prorated charge is one amount: its line says the seats that were added and until when they are paid
        const [change] = await paymentsOf('owner', 'change');
        expect(lines).toContainEqual(expect.objectContaining({ quantity: 1, amount: change.amount,
            description: expect.stringMatching(new RegExp(`^${TEAM}: 2 added seats × \\$7\\.00, until [A-Z][a-z]+ \\d{1,2}, \\d{4} \\(prorated\\)$`)) }));
        for (const receipt of receipts) expect(receipt.total).toBe(receipt.lines[0].amount - receipt.discount - receipt.credit_applied);
        const pdf = await api().get(`/me/receipts/pdf?id=${receipts[0].id}`).set(as('owner'));
        expect(pdf.status).toBe(200);
    });

    it('a coupon is over the total, and the quote, the purchase, the next charge and the receipt agree', async () => {
        const code = `SEATS${run}`.toUpperCase().slice(0, 40);
        const coupon = await api().post('/coupon/add').set(as('root')).send({ code, name: 'Ten', discount_type: 'percent', percent_off: 10, duration: 'forever' });
        expect(coupon.status).toBe(200);
        couponIds.push(coupon.body.data.id);
        const quote = await api().get(`/me/coupons/quote?code=${code}&price_id=${prices.month}&quantity=5`).set(as('buyer'));
        fits(quote.body, '/me/coupons/quote', 'get');
        expect(quote.body.data).toEqual(expect.objectContaining({ quantity: 5, price: 3500, discount_amount: 350, total: 3150 }));
        const bought = await buy('buyer', { plan_code: PLANS.team, price_id: prices.month, quantity: 5, coupon_code: code });
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: 3150, quantity: 5 }));
        expect((await mine('buyer')).subscription.next_charge).toEqual(expect.objectContaining({ amount: 3500, discount: 350, total: 3150 }));
        const [receipt] = await receiptsOf('buyer');
        expect(receipt).toEqual(expect.objectContaining({ total: 3150, discount: 350, lines: [expect.objectContaining({ quantity: 5, amount: 3500 })] }));
        await renewByItself('buyer');
        expect(await paymentsOf('buyer', 'renewal')).toEqual([{ amount: 3150, quantity: 5, discount: 350 }]);
    });

    it('the metrics: the MRR is amount x seats minus the coupon, and paid_seats is how many are paid', async () => {
        const answer = await api().get('/subscriptions/metrics').set(as('root'));
        expect(answer.status).toBe(200);
        fits(answer.body, '/subscriptions/metrics', 'get');
        const team = answer.body.data.plans.find((plan: any) => plan.plan_code === PLANS.team);
        const owner = await subscriptionOf('owner');
        // owner: its seats of now x 7.00; buyer: 5 x 7.00 - 10 %
        expect(team).toEqual(expect.objectContaining({ subscribers: 2, paid_seats: Number(owner.quantity) + 5, mrr: { USD: Number(owner.quantity) * 700 + 3150 } }));
        expect(answer.body.data.paid_seats).toBeGreaterThanOrEqual(team.paid_seats);
    });

    it('a free trial has its seats and changes them with no charge; without a quantity, the seats in use are bought', async () => {
        const trial = await buy('trier', { plan_code: PLANS.team, price_id: prices.trial, trial: true, quantity: 2 });
        expect(trial.status).toBe(200);
        expect(trial.body.data).toEqual(expect.objectContaining({ payment: null, subscription: expect.objectContaining({ status: 'trialing', quantity: 2 }) }));
        const ends = (await mine('trier')).subscription.trial_ends_at;
        const more = await setSeats('trier', 6);
        expect(more.body.data).toEqual(expect.objectContaining({ payment: null, change: expect.objectContaining({ status: 'applied', charge: 0, to_quantity: 6 }) }));
        const fewer = await setSeats('trier', 1);
        expect(fewer.body.data).toEqual(expect.objectContaining({ payment: null, change: expect.objectContaining({ status: 'applied', charge: 0, to_quantity: 1 }) }));
        const after = (await mine('trier')).subscription;
        expect(after).toEqual(expect.objectContaining({ status: 'trialing', quantity: 1, trial_ends_at: ends }));
        expect(after.next_charge).toEqual(expect.objectContaining({ quantity: 1, total: 800 }));
        expect(await paymentsOf('trier', 'change')).toEqual([]);
    });

    it('raising twice, and on the last day: each raise pays only its seats, a few cents are not charged; a plan upgrade then credits every seat', async () => {
        expect((await buy('twice', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 })).status).toBe(200);
        const raise = async (quantity: number, daysLeft: number) => {
            await age('twice', (30 - daysLeft) * DAY, daysLeft * DAY);
            const { current_period_start, current_period_end } = (await mine('twice')).subscription;
            const answer = await setSeats('twice', quantity);
            expect(answer.status).toBe(200);
            fits(answer.body, '/me/subscription/seats', 'post');
            expect(answer.body.data.change).toEqual(expect.objectContaining({ kind: 'upgrade', status: 'applied', credit: 0, to_quantity: quantity, added_seats_until: current_period_end }));
            expect(answer.body.data.subscription).toEqual(expect.objectContaining({ quantity, current_period_start, current_period_end }));
            return answer.body.data;
        };
        expect([699, 700]).toContain((await raise(5, 15)).payment.amount);
        // 10 days later, one more: 42.00 x 5/30 (7.00) minus 35.00 x 5/30 (5.83)
        expect([116, 117]).toContain((await raise(6, 5)).payment.amount);
        // On the last day one more seat is 0.23, less than any provider takes (PLANS.MIN_PRORATED_CHARGE): it is added at once, free
        const last = await raise(7, 1);
        expect(last).toEqual(expect.objectContaining({ payment: null, change: expect.objectContaining({ charge: 0 }) }));
        expect(await paymentsOf('twice', 'change')).toHaveLength(2);
        expect((await mine('twice')).seats).toEqual(expect.objectContaining({ quantity: 7, limit: 7 }));
        expect((await periodsOf('twice')).map(period => Number(period.quantity))).toEqual([7]);

        // To a plan of 9.00 per seat: a new period from now, and the credit is what was paid for the 7 seats it has: 49.00 x 15/30 minus the 0.23
        // of the last one, which was never charged (ADR 0033)
        await age('twice', 15 * DAY, 15 * DAY);
        const upgraded = (await post('/me/subscription/change', 'twice', { ...card, price_id: prices.agency })).body.data;
        expect(upgraded.change).toEqual(expect.objectContaining({ kind: 'upgrade', status: 'applied', to_quantity: 7, added_seats_until: null }));
        expect([2425, 2426, 2427]).toContain(upgraded.change.credit);
        expect(upgraded.payment.amount).toBe(7 * 900 - upgraded.change.credit);
        expect(new Date(upgraded.subscription.current_period_start).getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it('a raise paid by another way waits for its payment; paid when its time is over, the seats do not change and the money is a credit', async () => {
        await buy('late', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 });
        await age('late', 15 * DAY, 15 * DAY);
        const saved = (await subscriptionOf('late')).payment_method_ref;
        const keepMethod = async (reference: string | null) => sql('UPDATE subscriptions SET payment_method_ref = ? WHERE tenant_id = ?', [reference, orgs.late]);
        const ask = async (quantity: number) => {
            // With a saved method the raise is charged to it at once: this company pays in the checkout of the provider
            await keepMethod(null);
            const answer = await post('/me/subscription/seats', 'late', { provider: 'fake', flow: 'redirect', quantity });
            expect(answer.body.data).toEqual(expect.objectContaining({ change: expect.objectContaining({ status: 'pending_payment' }), payment: expect.objectContaining({ status: 'pending' }) }));
            return answer.body.data;
        };
        const pay = (paymentId: number) => withoutTenant('test: the provider says it was paid', () => paymentServices().payments.applyStatus(paymentId, { status: 'succeeded' }));
        const statusOf = async (changeId: number) => (await sql('SELECT status FROM subscription_changes WHERE id = ?', [changeId]))[0].status;

        const first = await ask(4);
        expect((await subscriptionOf('late')).quantity).toBe(3);
        await pay(first.payment.id);
        expect((await subscriptionOf('late')).quantity).toBe(4);
        expect(await statusOf(first.change.id)).toBe('applied');

        // The transfer of the second one arrives when the period it was for is over and the next one was already charged
        const second = await ask(6);
        await sql('UPDATE subscription_changes SET added_seats_until = ? WHERE id = ?', [new Date(Date.now() - DAY), second.change.id]);
        await keepMethod(saved);
        await renewByItself('late');
        await pay(second.payment.id);
        const after = await subscriptionOf('late');
        expect(after).toEqual(expect.objectContaining({ quantity: 4, credit_balance: second.payment.amount }));
        expect(await statusOf(second.change.id)).toBe('canceled');
        expect((await mine('late')).subscription.next_charge).toEqual(expect.objectContaining({ quantity: 4, amount: 2800, credit: second.payment.amount, total: 2800 - second.payment.amount }));
        // Its receipt never says seats it did not buy
        const receipt = (await receiptsOf('late')).find(row => row.total === second.payment.amount && row.payment.id === second.payment.id);
        expect(receipt.lines[0].description).not.toContain('seat');
    });

    it('a row read before a raise, an undo or a cancel made at the same moment is read again with its lock: the maintenance loses nothing', async () => {
        const { id } = await subscriptionOf('late');
        /** [write] changes the locked row while the maintenance, which already read it with no lock, waits for it. */
        const whileMaintenanceRuns = async (write: (locked: Subscription, manager: EntityManager) => Promise<unknown>) => {
            let locked: () => void = () => undefined;
            let goOn: () => void = () => undefined;
            const isLocked = new Promise<void>(resolve => { locked = resolve; });
            const released = new Promise<void>(resolve => { goOn = resolve; });
            const writer = (await Database.getInstance()).transaction(async (manager) => {
                const row = await manager.findOneOrFail(Subscription, { where: { id }, lock: { mode: 'pessimistic_write' } });
                locked();
                await released;
                await write(row, manager);
            });
            await isLocked;
            const running = maintenance();
            await new Promise(resolve => setTimeout(resolve, 700));
            goOn();
            await writer;
            await running;
        };
        const row = async () => (await sql('SELECT status, quantity, scheduled_price_id, scheduled_quantity, cancel_at_period_end FROM subscriptions WHERE id = ?', [id]))[0];

        expect((await setSeats('late', 2)).body.data.change.status).toBe('scheduled');
        await age('late', 30 * DAY, -60_000 * ++renewals);
        await whileMaintenanceRuns((locked, manager) => paymentServices().subscriptions.addSeats(locked, { to_quantity: 6, added_seats_until: locked.current_period_end, user_id: ids.late }, manager, { paymentId: null, owed: 0 }));
        expect(await row()).toEqual(expect.objectContaining({ quantity: 6, scheduled_price_id: null, scheduled_quantity: null }));

        await age('late', 15 * DAY, 15 * DAY);
        expect((await setSeats('late', 3)).body.data.change.status).toBe('scheduled');
        await age('late', 30 * DAY, -60_000 * ++renewals);
        await whileMaintenanceRuns((_locked, manager) => manager.update(Subscription, { id }, { cancel_at_period_end: true }));
        // It ends as the owner asked: the fewer seats that waited were for a period that never starts
        expect(await row()).toEqual(expect.objectContaining({ status: 'canceled', quantity: 6 }));
    });

    it('a subscription Stripe renews: more seats only change its quantity there, so it charges the new total on the same date', async () => {
        await buy('stripe', { plan_code: PLANS.team, price_id: prices.month, quantity: 3 });
        await age('stripe', 15 * DAY, 15 * DAY);
        const { id } = await subscriptionOf('stripe');
        await sql('UPDATE subscriptions SET provider = ?, provider_subscription_id = ?, payment_method_ref = NULL WHERE id = ?', ['stripe', `sub_${run}`, id]);
        const stub: any = { name: 'stripe', capabilities: () => ({ flows: ['embedded'], subscriptions: true, recurringCharges: false, setupPaymentMethod: true }),
                            changeRecurringPlan: jest.fn(async () => ({ approvalUrl: null, ended: false })), cancelSubscription: jest.fn(async () => undefined) };
        const real = PaymentProviderFactory.forName.bind(PaymentProviderFactory);
        const spy = jest.spyOn(PaymentProviderFactory, 'forName').mockImplementation((name: string) => (name === 'stripe' ? stub : real(name)));
        try {
            const before = (await mine('stripe')).subscription;
            const raised = await setSeats('stripe', 5);
            expect([699, 700]).toContain(raised.body.data.payment.amount);
            expect(stub.changeRecurringPlan).toHaveBeenCalledTimes(1);
            expect(stub.changeRecurringPlan).toHaveBeenLastCalledWith(expect.objectContaining({ providerSubscriptionId: `sub_${run}`, when: 'next_cycle', nextBillingAt: null, quantity: 5 }));
            // The last day, with no charge: Stripe is told as well
            await age('stripe', 29 * DAY, DAY);
            expect((await setSeats('stripe', 6)).body.data.payment).toBeNull();
            expect(stub.changeRecurringPlan).toHaveBeenLastCalledWith(expect.objectContaining({ when: 'next_cycle', nextBillingAt: null, quantity: 6 }));
            expect(stub.cancelSubscription).not.toHaveBeenCalled();
            const after = (await mine('stripe')).subscription;
            // Stripe charges the next period by itself, and next_charge says how much (2.1v): 6 x 7.00
            expect(after).toEqual(expect.objectContaining({ quantity: 6, renews_automatically: before.renews_automatically, next_charge: expect.objectContaining({ quantity: 6, total: 4200, charged_by: 'provider' }), price: expect.objectContaining({ total: 4200 }) }));
            expect((await subscriptionOf('stripe')).provider_subscription_id).toBe(`sub_${run}`);
        } finally {
            spy.mockRestore();
        }
    });

    it('a plan without a price per seat works as always, and can change to one per seat and back', async () => {
        const wrong = await buy('flat', { plan_code: PLANS.flat, price_id: prices.flat, quantity: 4 });
        expect(wrong.status).toBe(400);
        expect(wrong.body.data.errors).toEqual([expect.objectContaining({ field: 'quantity' })]);
        const bought = await buy('flat', { plan_code: PLANS.flat, price_id: prices.flat });
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: 2000, quantity: null }));
        expect((await mine('flat')).seats).toEqual({ per_seat: false, quantity: null, limit: 3, used: 1, available: 2 });
        expect((await setSeats('flat', 5)).status).toBe(400);
        expect((await invite('flat', 'f1')).status).toBe(200);
        expect((await invite('flat', 'f2')).status).toBe(200);
        const full = await invite('flat', 'f3');
        expect(full.status).toBe(402);
        expect(full.body.data).toEqual(expect.objectContaining({ limit: 3, per_seat: false }));

        // To the plan per seat: 3 in use, so 3 x 7.00 = 21.00, more than 20.00: an upgrade. Fewer than the ones in use do not fit
        const tooFew = await post('/me/subscription/change', 'flat', { ...card, price_id: prices.month, quantity: 2 });
        expect(tooFew.status).toBe(409);
        const changed = await post('/me/subscription/change', 'flat', { ...card, price_id: prices.month });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change).toEqual(expect.objectContaining({ kind: 'upgrade', status: 'applied', from_quantity: null, to_quantity: 3 }));
        expect(changed.body.data.change.charge).toBe(2100 - changed.body.data.change.credit);
        expect((await mine('flat')).seats).toEqual({ per_seat: true, quantity: 3, limit: 3, used: 3, available: 0 });
        // And back to the plan of 20.00: cheaper, at the end of the period, with its own limit of members
        const back = await post('/me/subscription/change', 'flat', { ...card, price_id: prices.flat });
        expect(back.body.data.change).toEqual(expect.objectContaining({ kind: 'downgrade', status: 'scheduled', from_quantity: 3, to_quantity: null }));
        await renewByItself('flat');
        expect(await subscriptionOf('flat')).toEqual(expect.objectContaining({ plan_code: PLANS.flat, quantity: null }));
        expect((await paymentsOf('flat', 'renewal'))).toEqual([{ amount: 2000, quantity: null, discount: 0 }]);
    });

    it('a gift of the platform can carry seats: they are the limit, nothing is paid and only the platform changes them', async () => {
        const gift = await api().post('/subscriptions').set(as('root')).send({ organization_id: orgs.gifted, plan_code: PLANS.team, forever: true, quantity: 2 });
        expect(gift.status).toBe(200);
        fits(gift.body, '/subscriptions', 'post');
        expect(gift.body.data).toEqual(expect.objectContaining({ complimentary: true, quantity: 2 }));
        expect((await mine('gifted')).seats).toEqual({ per_seat: false, quantity: 2, limit: 2, used: 1, available: 1 });
        expect((await invite('gifted', 'g1')).status).toBe(200);
        const full = await invite('gifted', 'g2');
        expect(full.body.data).toEqual(expect.objectContaining({ reason: 'seats_limit', limit: 2, per_seat: false }));
        const own = await setSeats('gifted', 5);
        expect(own.status).toBe(409);
        expect(own.body.data.reason).toBe('complimentary');
        const given = await api().put(`/subscriptions/${gift.body.data.id}`).set(as('root')).send({ quantity: 3 });
        expect(given.status).toBe(200);
        expect((await invite('gifted', 'g2')).status).toBe(200);
        // A paid one is of its owner: the platform cannot change what it charges
        const paid = await api().put(`/subscriptions/${(await subscriptionOf('buyer')).id}`).set(as('root')).send({ quantity: 9 });
        expect(paid.status).toBe(409);
        expect(paid.body.data).toEqual({ reason: 'paid_subscription', errors: [expect.objectContaining({ field: 'quantity' })] });
        expect((await subscriptionOf('buyer')).quantity).toBe(5);
        // Buying replaces the gift, with the seats in use when no number is sent
        const bought = await buy('gifted', { plan_code: PLANS.team, price_id: prices.month });
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ amount: 2100, quantity: 3 }));
        expect((await mine('gifted')).seats).toEqual({ per_seat: true, quantity: 3, limit: 3, used: 3, available: 0 });
    });

    it('buying fewer seats than the people there are answers 409; buying replaces nothing then', async () => {
        const few = await buy('gifted', { plan_code: PLANS.agency, price_id: prices.agency, quantity: 2 });
        expect(few.status).toBe(409);
        expect(few.body.data).toEqual(expect.objectContaining({ reason: 'plan_over_limit', over: [expect.objectContaining({ metric: 'members', limit: 2, used: 3 })] }));
        expect(await subscriptionOf('gifted')).toEqual(expect.objectContaining({ plan_code: PLANS.team, quantity: 3 }));
    });

    it('a client workspace its agency pays for has the seats of the agency and buys none (409 covered_by_agency)', async () => {
        expect((await buy('agent', { plan_code: PLANS.agency, price_id: prices.agency, quantity: 2 })).body.data.payment.amount).toBe(1800);
        const client = await api().post('/organization/clients').set(as('agent')).send({ name: `Seats client ${run}` });
        expect({ status: client.status, body: client.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        orgs.client = client.body.data.id;
        await enter('agent', orgs.client);
        const covered = await mine('agent');
        expect(covered).toEqual(expect.objectContaining({ subscription: null, covered_by_agency: true }));
        expect(covered.seats).toEqual(expect.objectContaining({ quantity: 2, limit: 2 }));
        const own = await setSeats('agent', 5);
        expect(own.status).toBe(409);
        expect(own.body.data.reason).toBe('covered_by_agency');
        expect((await api().get('/me/subscription/seats/quote?quantity=5').set(as('agent'))).status).toBe(409);
        await enter('agent', orgs.agent);
    });

    it('the notices and the audit: a change of seats is told as seats, not as a change of plan', async () => {
        const told = async (): Promise<string[]> => (await sql("SELECT email_message AS text FROM user_notifications WHERE user_receive = ? AND notification = 'SUBSCRIPTION_CHANGED' ORDER BY id", [ids.owner]))
            .map((row: any) => row.text);
        for (let attempt = 0; attempt < 50 && (await told()).length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        const texts = await told();
        expect(texts[0]).toContain(`The seats on your ${TEAM} plan went from 3 to 5.`);
        expect(texts[1]).toMatch(/You keep 5 seats until .*; then your Team plan has 4\./);
    });
});

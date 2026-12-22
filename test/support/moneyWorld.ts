import { createHmac } from 'crypto';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { paymentServices, runPaymentReconciliation, runSubscriptionMaintenance } from '@TenshiJS/payments';
import { FAKE_TOKENS, FakeProvider } from '@TenshiJS/payments/providers/FakeProvider';
import { StripeProvider } from '@TenshiJS/payments/providers/StripeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { createApp } from '@TenshiJS/app/App';
import { useDirectAdd } from './directAdd';
import { snapshotAdminRole } from './rbac';
import { deleteBillingRecordsOf, deleteNoticesOf } from './billing';

/*
    The stage of the end to end tests of the money rules (ADR 0033), in multi-tenant mode: one company per person, the plans Team (7.00 a
    seat each month, 70.00 a seat each year) and Big (90.00 each month, with its price at Stripe too), the fake provider, the manual one,
    and the REAL Stripe adapter over a Stripe that lives in memory (every call is kept, nothing leaves the process): the webhooks are signed
    and go in through the public route. It only removes the rows it created.
*/

export const DAY = 86_400_000;
export const CARD = { provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };
/** A payment a person approves later */
export const TRANSFER = { provider: 'manual', manual_method: 'BANK_TRANSFER' };
/** A page of the provider: who pays it, and when, is said later (see fakeSays) */
export const CHECKOUT = { provider: 'fake', flow: 'redirect' };
const PASSWORD = 'Valid#Pass1';
const WEBHOOK_SECRET = 'whsec_not_real';
const FAKE_SECRET = 'fake_not_real';
const KEY = 'sk_test_not_real';

/** A DATETIME keeps whole seconds. */
export const whole = (time: number) => new Date(Math.floor(time / 1000) * 1000);

/** Stripe in memory: what it was asked, the state of what it holds, and the refusals a test asks for. */
export class StripeInMemory {
    readonly calls: Array<{ method: string; path: string; form: Record<string, string> }> = [];
    readonly objects = new Map<string, any>();
    /** The paths (a part of them) Stripe answers with a status that is not 200 */
    readonly refusals = new Map<string, number>();
    private sequence = 0;

    constructor(private readonly run: string) {}

    /** How many times [method] was called on a path that contains [part]. */
    count(method: string, part: string): number {
        return this.calls.filter(call => call.method === method && call.path.includes(part)).length;
    }

    readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
        const path = decodeURIComponent(new URL(input).pathname);
        const method = String(init.method ?? 'GET');
        const form = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
        this.calls.push({ method, path, form });
        for (const [part, status] of this.refusals) {
            if (`${method} ${path}`.includes(part)) return this.answer(status, { error: { code: 'refused_in_test' } });
        }
        if (method === 'POST' && path === '/v1/checkout/sessions') {
            const id = `cs_${this.run}_${++this.sequence}`;
            const session = { id, url: `https://checkout.stripe.com/${id}`, status: 'open', payment_status: 'unpaid', amount_total: null, currency: 'usd', client_reference_id: form.client_reference_id };
            this.objects.set(id, session);
            return this.answer(200, session);
        }
        // /v1/subscriptions/<id>, /v1/checkout/sessions/<id>, /v1/checkout/sessions/<id>/expire
        const id = path.split('/').find(part => this.objects.has(part));
        const found = id === undefined ? undefined : this.objects.get(id);
        if (path.endsWith('/expire') && found) Object.assign(found, { status: 'expired' });
        if (method === 'DELETE' && found) Object.assign(found, { status: 'canceled' });
        return found ? this.answer(200, found) : this.answer(404, { error: { code: 'resource_missing' } });
    };

    private answer(status: number, body: unknown): Response {
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }
}

export async function createMoneyWorld(run: string, people: string[]) {
    const config = ConfigManager.getInstance().getConfig();
    const startedAt = new Date(Date.now() - 5000);
    const apiKey = config.SERVER.SECRET_API_KEY;
    const emailOf = (who: string) => `${run}-${who}@example.com`;
    const plans = { team: `money-team-${run}`, big: `money-big-${run}` };
    const prices: Record<string, number> = {};
    const planIds: number[] = [];
    const couponIds: number[] = [];
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const savedProviders = { ...config.PAYMENTS.PROVIDERS };
    const original = { seats: config.TENANCY.SEATS, notices: config.NOTIFICATIONS.BILLING_UPDATES_ENABLED };
    const stripe = new StripeInMemory(run);
    let sequence = 0;

    jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
    config.TENANCY.SEATS = true;
    config.PAYMENTS.PROVIDERS.STRIPE = { ENABLED: true, SECRET_KEY: KEY, WEBHOOK_SECRET } as any;
    config.PAYMENTS.PROVIDERS.FAKE = { ...(config.PAYMENTS.PROVIDERS.FAKE as any), WEBHOOK_SECRET: FAKE_SECRET } as any;
    config.PAYMENTS.PROVIDERS.MANUAL = { ...(config.PAYMENTS.PROVIDERS.MANUAL as any), ENABLED: true } as any;
    PaymentProviderFactory.useProvider('stripe', new StripeProvider({ ENABLED: true, SECRET_KEY: KEY, WEBHOOK_SECRET } as any, { timeoutMs: 5000, fetchImpl: stripe.fetch }));
    resetCapabilitiesCacheForTests();
    const restoreAdminRole = await snapshotAdminRole();
    const app: Express = await createApp({ entities: [], routes: [] });
    const ds = await Database.getInstance();
    await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
    await getPermissionService().invalidate();

    const api = () => request(app);
    const sql = async (query: string, params: unknown[] = []): Promise<any> => (await Database.getInstance()).query(query, params);
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const newKey = () => `${run}-key-${++sequence}`;
    const post = (path: string, who: string, body: Record<string, unknown>, key: string = newKey()) => api().post(path).set(as(who)).set('Idempotency-Key', key).send(body);
    const login = async (email: string, password: string) => (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;

    tokens.root = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
    /** [who] signs in and enters its company (again, when a suspension ended its sessions). */
    const enter = async (who: string) => {
        tokens[who] = await login(emailOf(who), PASSWORD);
        const entered = await api().post('/me/organization').set(as(who)).send({ organization_id: orgs[who] });
        expect({ who, status: entered.status }).toEqual({ who, status: 200 });
        tokens[who] = entered.body.data.access_token;
    };
    for (const who of people) {
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: `Money ${who}`, password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids[who] = String(user.id);
        tokens[who] = await login(emailOf(who), PASSWORD);
        const company = await api().post('/organization/add').set(as(who)).send({ name: `Money ${who} ${run}` });
        orgs[who] = company.body.data.id;
        await enter(who);
    }
    for (const [key, name] of [['team', 'Team'], ['big', 'Big']] as const) {
        const plan = await api().post('/plan/add').set(as('root')).send({ code: plans[key], name });
        expect(plan.status).toBe(200);
        planIds.push(plan.body.data.id);
    }
    /** One more plan of this stage: its id. */
    const addPlan = async (code: string, name: string): Promise<number> => {
        const id = (await api().post('/plan/add').set(as('root')).send({ code, name })).body.data.id;
        planIds.push(id);
        return id;
    };
    /**
     * Runs [make] while the project charges in [currency]. The API makes prices, packs and coupons only in the currency of the project
     * (PAYMENTS.CURRENCY): one in another currency is what a project sold before it changed its currency.
     */
    const inCurrency = async <T>(currency: string, make: () => Promise<T>): Promise<T> => {
        const saved = config.PAYMENTS.CURRENCY;
        config.PAYMENTS.CURRENCY = currency;
        try {
            return await make();
        } finally {
            config.PAYMENTS.CURRENCY = saved;
        }
    };
    const addPrice = async (planId: number, body: Record<string, unknown>): Promise<number> =>
        (await api().post('/plan_price/add').set(as('root')).send({ plan_id: planId, type: 'recurring', interval: 'month', ...body })).body.data.id;
    prices.month = await addPrice(planIds[0], { amount: 700, per_seat: true, provider_price_ids: { stripe: `price_team_${run}` } });
    prices.year = await addPrice(planIds[0], { amount: 7000, per_seat: true, interval: 'year' });
    prices.big = await addPrice(planIds[1], { amount: 9000 });
    prices.bigStripe = await addPrice(planIds[1], { amount: 9000, provider_price_ids: { stripe: `price_big_${run}` } });
    prices.bigEuro = await inCurrency('EUR', () => addPrice(planIds[1], { amount: 8000, currency: 'EUR' }));

    const subscriptionOf = async (who: string) => (await sql('SELECT * FROM subscriptions WHERE current_owner = ?', [orgs[who]]))[0];
    const lastSubscriptionOf = async (who: string) => (await sql('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1', [orgs[who]]))[0];
    /** The credit of the company over all its subscriptions, whatever row holds it */
    const creditOf = async (who: string) => Number((await sql('SELECT COALESCE(SUM(credit_balance), 0) AS credit FROM subscriptions WHERE tenant_id = ?', [orgs[who]]))[0].credit);
    const paymentsOf = async (who: string): Promise<any[]> => sql('SELECT * FROM payments WHERE organization_id = ? ORDER BY id', [orgs[who]]);
    const receiptsOf = async (who: string): Promise<any[]> => sql('SELECT * FROM receipts WHERE user_id = ? ORDER BY id', [ids[who]]);
    /** What the platform was told (the error log), with [text] in it */
    const errorsWith = async (text: string): Promise<number> =>
        Number((await sql("SELECT COUNT(*) AS n FROM logs WHERE type = 'ERROR' AND created_date >= ? AND message LIKE ?", [startedAt, `%${text}%`]))[0].n);
    const buy = async (who: string, body: Record<string, unknown>, key?: string) => {
        const answer = await post('/me/subscription', who, { ...CARD, ...body }, key);
        expect({ status: answer.status, message: answer.body.message }).toEqual(expect.objectContaining({ status: 200 }));
        return answer.body.data;
    };

    /** The period of [who] started [startedAgo] ms ago and ends in [endsIn] ms (its record too; the ones before it, earlier). */
    const age = async (who: string, startedAgo: number, endsIn: number) => {
        const { id } = await subscriptionOf(who);
        const dates = [whole(Date.now() - startedAgo), whole(Date.now() + endsIn)];
        await sql('UPDATE subscription_periods SET period_start = period_start - INTERVAL 60 DAY, period_end = period_end - INTERVAL 60 DAY WHERE subscription_id = ? ORDER BY period_start', [id]);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [...dates, id]);
        await sql('UPDATE subscription_periods SET period_start = ?, period_end = ? WHERE subscription_id = ? ORDER BY id DESC LIMIT 1', [...dates, id]);
        return dates;
    };

    let events = 0;
    /** A signed webhook of Stripe, from the public route to the end of its job. */
    const stripeSays = async (type: string, object: Record<string, unknown>, eventId: string = `evt_${run}_${++events}`) => {
        const body = JSON.stringify({ id: eventId, type, data: { object } });
        const at = Math.floor(Date.now() / 1000);
        const signature = `t=${at},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${at}.${body}`).digest('hex')}`;
        const received = await api().post('/payments/webhooks/stripe').set('content-type', 'application/json').set('stripe-signature', signature).send(body);
        expect(received.status).toBe(200);
        const [row] = await sql('SELECT id FROM payment_events WHERE provider = ? AND provider_event_id = ?', ['stripe', eventId]);
        await paymentServices().webhooks.processEvent(Number(row.id));
        return (await sql('SELECT * FROM payment_events WHERE id = ?', [row.id]))[0];
    };

    /** A signed webhook of the fake provider about [payment] (a row of payments), from the public route to the end of its job. */
    const fakeSays = async (type: string, payment: any, more: Record<string, unknown> = {}, eventId: string = `evt_${run}_${++events}`) => {
        const { body, headers } = FakeProvider.signedWebhook(FAKE_SECRET, { id: eventId, type,
            data: { payment_id: payment.provider_payment_id, reference: payment.reference, amount: Number(payment.amount), currency: payment.currency, ...more } });
        const received = await api().post('/payments/webhooks/fake').set(headers).send(body);
        expect(received.status).toBe(200);
        const [row] = await sql('SELECT id FROM payment_events WHERE provider = ? AND provider_event_id = ?', ['fake', eventId]);
        await paymentServices().webhooks.processEvent(Number(row.id));
        return (await sql('SELECT * FROM payment_events WHERE id = ?', [row.id]))[0];
    };

    /** The row of the payment that [answer] (200) started. */
    const paymentOf = async (answer: any): Promise<any> => {
        expect({ status: answer.status, message: answer.body.message, info: answer.body.info }).toEqual(expect.objectContaining({ status: 200 }));
        return (await sql('SELECT * FROM payments WHERE id = ?', [answer.body.data.payment.id]))[0];
    };
    /** The platform approves or rejects a manual payment. */
    const review = (id: number, what: 'approve' | 'reject') => api().post(`/payments/${id}/${what}`).set(as('root')).send({ reason: 'not in the bank', note: 'seen in the bank' });
    const refund = (id: number, amount?: number) => post(`/payments/${id}/refund`, 'root', amount === undefined ? {} : { amount });
    /** The company pays by hand from now on (no saved method). */
    const byHand = (who: string) => sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE current_owner = ?', [orgs[who]]);

    /** The company has [plan] (paid with the fake provider) and Stripe renews it from now on as [subscriptionId]. */
    const renewedByStripe = async (who: string, body: Record<string, unknown>, subscriptionId: string) => {
        await buy(who, body);
        stripe.objects.set(subscriptionId, { id: subscriptionId, status: 'active' });
        await sql("UPDATE subscriptions SET provider = 'stripe', provider_subscription_id = ?, payment_method_ref = NULL WHERE current_owner = ?", [subscriptionId, orgs[who]]);
    };

    const close = async () => {
        config.TENANCY.SEATS = original.seats;
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = original.notices;
        config.PAYMENTS.PROVIDERS = savedProviders;
        PaymentProviderFactory.reset();
        resetCapabilitiesCacheForTests();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM payment_events WHERE provider_event_id LIKE ?', [`evt_${run}%`]);
        await ds.query('DELETE FROM receipts WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.query('DELETE FROM payment_proofs WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.query('DELETE FROM payments WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
        if (couponIds.length > 0) await ds.query('DELETE FROM coupons WHERE id IN (?)', [couponIds]);
        await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
        await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        getPlanCatalog().invalidate();
        await restoreAdminRole();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [config.TENANCY.OWNER_ROLE, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email', 'event:credits:period-grant']]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    };

    return { api, as, post, buy, newKey, sql, age, plans, prices, planIds, couponIds, ids, orgs, startedAt, stripe, stripeSays, fakeSays, renewedByStripe, emailOf, enter, addPlan, addPrice, inCurrency, paymentOf, review, refund, byHand,
             subscriptionOf, lastSubscriptionOf, creditOf, paymentsOf, receiptsOf, errorsWith, close,
             maintenance: runSubscriptionMaintenance, reconciliation: runPaymentReconciliation };
}

export type MoneyWorld = Awaited<ReturnType<typeof createMoneyWorld>>;

/** Called at the top of a test file: the multi-tenant mode is read when the modules load. */
export function useMoneyWorldMode(): void {
    ConfigManager.getInstance().getConfig().TENANCY.MODE = 'multi';
    useDirectAdd();
}

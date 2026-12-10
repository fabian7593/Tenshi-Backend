import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanFeature } from '@TenshiJS/entity/PlanFeature';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { FakeProvider } from '@TenshiJS/payments/providers/FakeProvider';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    End to end, in multi-tenant mode: a payment made at the custom domain of a company comes back to that domain (return_host, 2.1r.2). Every
    route that opens the page of a provider takes it (buy, renew, change, seats, a pack of credits); only the origin of the two addresses
    changes. It is never an open redirect: the domain of another company, a made-up one, one that does not work now, the switch off or
    something that is not even a text go to the main domain, the payment is never refused, and the page of the fake provider checks the domain
    again when the button is pressed. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PLAN = `back-plan-${run}`;
const PLAN_SEATS = `back-seats-${run}`;
const FRONT = 'https://app.saas-of-the-tests.com';
// The names of this run: a row another run left never collides
const zone = `${run.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;
const DOMAINS = { A: `app.acme-${zone}`, B: `app.beta-${zone}` } as const;
type Company = keyof typeof DOMAINS;

interface Started {
    id: number;
    reference: string;
    /** The page of the fake provider the answer sends the customer to */
    page: string;
    /** What the provider was asked */
    asked: { returnUrl: string; cancelUrl: string; metadata: Record<string, string> };
}

describeWithDb('e2e: a payment comes back to the domain where it was made', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const prices: Record<string, number> = {};
    const planIds: number[] = [];
    let packId = 0;
    let createPayment: jest.SpyInstance;
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 4, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const original = {
        branding: config.TENANCY.ORG_BRANDING, domains: config.TENANCY.CUSTOM_DOMAINS, target: config.TENANCY.CUSTOM_DOMAIN_TARGET, seats: config.TENANCY.SEATS, sub: config.TENANCY.SUB_ACCOUNTS,
        front: config.COMPANY.FRONT_END_HOST, returnUrl: config.PAYMENTS.RETURN_URL, cancelUrl: config.PAYMENTS.CANCEL_URL,
    };
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    const domainStatus = (company: Company, status: string) => sql('UPDATE organizations SET custom_domain_status = ? WHERE id = ?', [status, orgs[company]]);
    const at = (company: Company) => `https://${DOMAINS[company]}`;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    /** Starts a payment as the owner of [company] with the fake provider; it is always accepted. */
    const start = async (company: Company, path: string, body: Record<string, unknown>, key: string = newKey()): Promise<Started> => {
        const res = await api().post(path).set(as(company)).set('Idempotency-Key', key).send({ provider: 'fake', flow: 'redirect', ...body });
        expect({ path, status: res.status, reason: res.body.data?.reason }).toEqual({ path, status: 200, reason: undefined });
        // Nobody is told where it comes back
        expect(JSON.stringify(res.body)).not.toContain('return_domain');
        const { payment, next_action: action } = res.body.data;
        const url = new URL(action.url ?? action.iframe_url);
        return { id: payment.id, reference: payment.reference, page: url.pathname + url.search, asked: createPayment.mock.calls[createPayment.mock.calls.length - 1][0] };
    };
    const buyPack = (company: Company, body: Record<string, unknown>, key?: string) => start(company, `/me/credits/packs/${packId}/purchase`, body, key);
    const addressesAt = (origin: string, { reference }: Started) => ({
        returnUrl: `${origin}/billing/return?payment=${reference}`, cancelUrl: `${origin}/billing/plans?canceled=1&payment=${reference}`,
    });
    /** Reads the page of the fake provider and presses one of its buttons, like a browser. */
    const press = async ({ page }: Started, result: string) => {
        const html = await api().get(page);
        expect(html.status).toBe(200);
        const token = /name="token" value="([0-9a-f]+)"/.exec(html.text)?.[1] ?? '';
        const view = /name="view" value="([^"]+)"/.exec(html.text)?.[1] ?? '';
        const provider = new URL(page, FRONT).searchParams.get('payment');
        const pressed = await api().post(`/payments/fake/checkout/${provider}/${result}`).type('form').send({ token, view });
        return { policy: String(html.headers['content-security-policy']), pressed };
    };
    const directive = (policy: string, name: string) => (new RegExp(`${name} ([^;]*)`).exec(policy)?.[1] ?? '').split(' ');

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        createPayment = jest.spyOn(FakeProvider.prototype, 'createPayment');
        Object.assign(config.TENANCY, { ORG_BRANDING: 'white_label', CUSTOM_DOMAINS: true, CUSTOM_DOMAIN_TARGET: 'domains.saas-of-the-tests.com', SEATS: true });
        config.COMPANY.FRONT_END_HOST = FRONT;
        Object.assign(config.PAYMENTS, { RETURN_URL: `${FRONT}/billing/return`, CANCEL_URL: `${FRONT}/billing/plans?canceled=1` });
        resetCapabilitiesCacheForTests();
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        for (const [code, price] of [[PLAN, { amount: 1500 }], [PLAN_SEATS, { amount: 1000, per_seat: true }]] as const) {
            const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code, name: `Plan ${code}`, is_public: true, sort_order: 9 }));
            planIds.push(plan.id);
            const saved = await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', currency: 'USD', interval: 'month', interval_count: 1, ...price }));
            prices[code] = saved.id;
            for (const feature of ['branding', 'white_label', 'custom_domain']) await ds.getRepository(PlanFeature).save(Object.assign(new PlanFeature(), { plan_id: plan.id, feature }));
        }
        getPlanCatalog().invalidate();
        packId = (await ds.getRepository(CreditPack).save(Object.assign(new CreditPack(), { name: `Pack ${run}`, credits: 100, price: 500, currency: 'USD', is_active: true }))).id;
        for (const company of Object.keys(DOMAINS) as Company[]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(company), first_name: 'Ana', last_name: `Ejemplo ${company}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[company] = String(user.id);
            tokens[company] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(company), password: PASSWORD })).body.data.access_token;
            orgs[company] = (await api().post('/organization/add').set(as(company)).send({ name: `Vuelta ${company} ${run}` })).body.data.id;
            tokens[company] = (await api().post('/me/organization').set(as(company)).send({ organization_id: orgs[company] })).body.data.access_token;
            await runWithTenant(orgs[company], () => new SubscriptionService().assign(ids[company], PLAN, null));
            // How a domain is proved has its own test (OrganizationDomain.e2e.test.ts)
            await sql("UPDATE organizations SET custom_domain = ?, custom_domain_status = 'verified', custom_domain_verified_at = NOW() WHERE id = ?", [DOMAINS[company], orgs[company]]);
        }
    });

    beforeEach(() => resetRateLimitForTests());

    afterAll(async () => {
        await worker.stop(2000);
        Object.assign(config.TENANCY, { ORG_BRANDING: original.branding, CUSTOM_DOMAINS: original.domains, CUSTOM_DOMAIN_TARGET: original.target, SEATS: original.seats, SUB_ACCOUNTS: original.sub });
        config.COMPANY.FRONT_END_HOST = original.front;
        Object.assign(config.PAYMENTS, { RETURN_URL: original.returnUrl, CANCEL_URL: original.cancelUrl });
        resetCapabilitiesCacheForTests();
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        if (userIds.length > 0) {
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
            await ds.query('DELETE FROM receipts WHERE user_id IN (?)', [userIds]);
            await ds.query('DELETE FROM payments WHERE user_id IN (?)', [userIds]);
        }
        if (organizations.length > 0) {
            const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(organizations) } })).map(wallet => wallet.id);
            if (wallets.length > 0) {
                for (const entity of [CreditLedgerEntry, CreditReservation, CreditLot]) await ds.getRepository(entity).delete({ wallet_id: In(wallets) });
                await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
            }
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        if (packId > 0) await ds.getRepository(CreditPack).delete({ id: packId });
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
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
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('every route that opens the page of a provider comes back to the domain of the company: buy, renew, change, seats and a pack of credits', async () => {
        const steps: Array<{ path: string; body: Record<string, unknown>; result: string }> = [
            // The Host as a browser writes it; what is bought is paid, so the next step has something to renew and change
            { path: '/me/subscription', body: { plan_code: PLAN, return_host: `${DOMAINS.A.toUpperCase()}:443` }, result: 'pay_once' },
            { path: '/me/subscription/renew', body: { return_host: DOMAINS.A }, result: 'cancel' },
            { path: '/me/subscription/change', body: { price_id: prices[PLAN_SEATS], quantity: 2, return_host: DOMAINS.A }, result: 'pay_once' },
            { path: '/me/subscription/seats', body: { quantity: 4, return_host: DOMAINS.A }, result: 'pay_once' },
            // A whole address counts for its name only: nothing else of it goes into the links
            { path: `/me/credits/packs/${packId}/purchase`, body: { return_host: `https://${DOMAINS.A}/x?next=//evil.example` }, result: 'cancel' },
        ];
        for (const { path, body, result } of steps) {
            const started = await start('A', path, body);
            const expected = addressesAt(at('A'), started);
            expect({ path, ...started.asked }).toEqual(expect.objectContaining({ path, ...expected }));
            expect(started.asked.metadata).not.toHaveProperty('return_domain');

            const { policy, pressed } = await press(started, result);
            // The browser lets the form go back there, and only there
            expect(directive(policy, 'form-action')).toEqual(["'self'", at('A')]);
            expect({ path, status: pressed.status, location: pressed.headers.location }).toEqual({ path, status: 303, location: result === 'cancel' ? expected.cancelUrl : expected.returnUrl });
            await worker.runUntilIdle();
        }
        const { subscription, seats } = (await api().get('/me/subscription').set(as('A'))).body.data;
        expect([subscription.plan_code, seats.quantity]).toEqual([PLAN_SEATS, 4]);
    });

    it('never an open redirect: the domain of another company, a made-up one or any other thing goes to the main domain, and the payment is not refused', async () => {
        const others: unknown[] = [undefined, null, '', 42, [DOMAINS.A], { host: DOMAINS.A }, 'localhost', DOMAINS.B, `app.unknown-${zone}`, 'evil.example',
                                   `https://evil.example/${DOMAINS.A}`, `evil.example#${DOMAINS.A}`, `${DOMAINS.A}.evil.example`, `${DOMAINS.A}@evil.example`, 'x'.repeat(3000)];
        for (const host of others) {
            const started = await buyPack('A', { return_host: host });
            expect({ host, ...started.asked }).toEqual(expect.objectContaining({ host, ...addressesAt(FRONT, started) }));
        }
        const last = await buyPack('A', { return_host: DOMAINS.B });
        const { policy, pressed } = await press(last, 'cancel');
        expect(directive(policy, 'form-action')).toEqual(["'self'", FRONT]);
        expect(pressed.headers.location).toBe(addressesAt(FRONT, last).cancelUrl);
    });

    it('a domain that does not work now (waiting, failed) or the switch off: the main domain', async () => {
        try {
            for (const status of ['pending', 'failed']) {
                await domainStatus('A', status);
                const started = await buyPack('A', { return_host: DOMAINS.A });
                expect(started.asked).toEqual(expect.objectContaining(addressesAt(FRONT, started)));
            }
            await domainStatus('A', 'verified');
            config.TENANCY.CUSTOM_DOMAINS = false;
            const off = await buyPack('A', { return_host: DOMAINS.A });
            expect(off.asked).toEqual(expect.objectContaining(addressesAt(FRONT, off)));
        } finally {
            config.TENANCY.CUSTOM_DOMAINS = true;
            await domainStatus('A', 'verified');
        }
    });

    it('the page of the fake provider checks the domain again: one lost since the payment started, or another one written in the row, is not used', async () => {
        const lost = await buyPack('A', { return_host: DOMAINS.A });
        expect(lost.asked).toEqual(expect.objectContaining(addressesAt(at('A'), lost)));
        await domainStatus('A', 'pending');
        try {
            const { policy, pressed } = await press(lost, 'cancel');
            expect(directive(policy, 'form-action')).toEqual(["'self'", FRONT]);
            expect(pressed.headers.location).toBe(addressesAt(FRONT, lost).cancelUrl);
        } finally {
            await domainStatus('A', 'verified');
        }
        for (const host of ['evil.example', DOMAINS.B]) {
            await sql('UPDATE payments SET metadata = ? WHERE id = ?', [JSON.stringify({ return_domain: host }), lost.id]);
            expect((await press(lost, 'cancel')).pressed.headers.location).toBe(addressesAt(FRONT, lost).cancelUrl);
        }
    });

    it('the embedded page may be framed by the domain of the company and tells only that page; without a valid domain, the main one', async () => {
        for (const [host, origin] of [[DOMAINS.A, at('A')], [DOMAINS.B, FRONT]] as const) {
            const started = await buyPack('A', { flow: 'embedded', return_host: host });
            const { policy, pressed } = await press(started, 'cancel');
            expect(directive(policy, 'frame-ancestors').filter(item => item.includes(zone))).toEqual(host === DOMAINS.A ? [origin] : []);
            expect(pressed.status).toBe(200);
            expect(pressed.text).toContain(`, ${JSON.stringify(origin)});`);
        }
    });

    it('the same Idempotency-Key from another domain is the same payment, never a 422', async () => {
        const key = newKey();
        const first = await buyPack('A', { return_host: DOMAINS.A }, key);
        const calls = createPayment.mock.calls.length;
        const again = await buyPack('A', { return_host: undefined }, key);
        expect([again.id, again.page]).toEqual([first.id, first.page]);
        expect(createPayment.mock.calls.length).toBe(calls);
    });

    it('a client workspace comes back to the domain of its agency, or to its own; once handed over, not to the one of the agency', async () => {
        const backOf = async (company: Company, host: string) => {
            const started = await buyPack(company, { return_host: host });
            return new URL(started.asked.returnUrl).origin;
        };
        expect(await backOf('B', DOMAINS.A)).toBe(FRONT);
        config.TENANCY.SUB_ACCOUNTS = true;
        try {
            await sql('UPDATE organizations SET parent_id = ? WHERE id = ?', [orgs.A, orgs.B]);
            expect([await backOf('B', DOMAINS.A), await backOf('B', DOMAINS.B)]).toEqual([at('A'), at('B')]);
            // The agency does not open at the domain of its client
            expect(await backOf('A', DOMAINS.B)).toBe(FRONT);
            await sql('UPDATE organizations SET transferred_at = NOW() WHERE id = ?', [orgs.B]);
            expect(await backOf('B', DOMAINS.A)).toBe(FRONT);
        } finally {
            config.TENANCY.SUB_ACCOUNTS = original.sub;
            await sql('UPDATE organizations SET parent_id = NULL, transferred_at = NULL WHERE id = ?', [orgs.B]);
        }
    });
});

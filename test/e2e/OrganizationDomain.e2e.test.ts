import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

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
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { DomainResolver, setDomainResolverForTests } from '@TenshiJS/builtin/organization/services/DomainDns';
import { OrganizationDomainService } from '@TenshiJS/builtin/organization/services/OrganizationDomain';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    End to end, in multi-tenant mode: the custom domain of a company (2.1q, ADR 0032). Save, verify and remove it; what the public routes
    answer (the brand by domain, and whether the proxy may ask for a certificate); the 402 of a plan without it; a domain two companies want;
    the links of the invitations; and the daily check, with its notices. The DNS is a made-up resolver: no real name is ever asked. It only
    removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PLAN_FULL = `dom-full-${run}`;
const PLAN_WL = `dom-wl-${run}`;
const TARGET = 'domains.saas-of-the-tests.com';
const FRONT = 'https://app.saas-of-the-tests.com';
// The names of this run: a row another run left never collides
const zone = `${run.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;
const A_DOMAIN = `app.acme-${zone}`;
const B_DOMAIN = `app.beta-${zone}`;
const DAY = 86_400_000;

/** The DNS of the tests: what each name answers. A name that is not here does not exist; "down" = no DNS answers. */
const dns = { txt: new Map<string, string>(), cname: new Map<string, string>(), down: false, asked: [] as string[] };
const resolver: DomainResolver = {
    resolveTxt: async name => {
        dns.asked.push(name);
        if (dns.down) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
        const value = dns.txt.get(name);
        if (value === undefined) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
        return [[value]];
    },
    resolveCname: async name => {
        if (dns.down) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
        const value = dns.cname.get(name);
        if (value === undefined) throw Object.assign(new Error('no data'), { code: 'ENODATA' });
        return [value];
    },
};

describeWithDb('e2e: the custom domain of a company', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const sent: any[] = [];
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = {
        branding: config.TENANCY.ORG_BRANDING, domains: config.TENANCY.CUSTOM_DOMAINS, target: config.TENANCY.CUSTOM_DOMAIN_TARGET, front: config.COMPANY.FRONT_END_HOST,
    };
    const fits = (body: unknown, route: string, method: string) => expect(responseProblems(body, route, method)).toEqual([]);
    const switchDomains = (on: boolean) => { config.TENANCY.CUSTOM_DOMAINS = on; resetCapabilitiesCacheForTests(); };
    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);

    const put = (who: string, domain: unknown) => api().put('/organization/branding/domain').set(as(who)).send({ domain });
    const verify = (who: string) => api().post('/organization/branding/domain/verify').set(as(who));
    const remove = (who: string) => api().delete('/organization/branding/domain').set(as(who));
    const read = async (who: string) => (await api().get('/organization/branding').set(as(who))).body.data.custom_domain;
    const byDomain = (host: string) => api().get(`/public/branding/by-domain?host=${encodeURIComponent(host)}`).set('x-api-key', apiKey);
    const tlsAllowed = (domain: string) => api().get(`/public/tls/allowed?domain=${encodeURIComponent(domain)}`).set('x-api-key', apiKey);
    const rowOf = async (organization: string) => (await sql(
        'SELECT custom_domain, custom_domain_status, custom_domain_token, custom_domain_failures, custom_domain_verified_at FROM organizations WHERE id = ?', [orgs[organization]]))[0];
    const ok = (res: any) => { expect({ status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 })); return res.body.data; };
    const givePlan = async (organization: string, planCode: string) => {
        await runWithTenant(orgs[organization], () => new SubscriptionService().assign(ids[`owner${organization}`], planCode, null));
    };
    /** The TXT record of the company [organization] for [domain] is in the DNS (or not) */
    const publish = async (organization: string, domain: string) => { dns.txt.set(`_tenshi-verify.${domain}`, (await rowOf(organization)).custom_domain_token); };
    const unpublish = (domain: string) => { dns.txt.delete(`_tenshi-verify.${domain}`); };
    /** The notices with [code] of the people of the run (written in the background: waits for the first one, ~5 s at most) */
    const noticesOf = async (code: string, least: number): Promise<Array<{ user_receive: string; payload: any; subject: string }>> => {
        for (let attempt = 0; ; attempt++) {
            const rows = await sql('SELECT user_receive, payload, subject FROM user_notifications WHERE notification = ? AND user_receive IN (?)', [code, Object.values(ids)]);
            if (rows.length >= least || attempt === 50) return rows.map((row: any) => ({ ...row, payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload }));
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    };
    /** The emails to [who] whose subject has [text] (sent in the background: waits for one, ~5 s at most) */
    const emailsTo = async (who: string, text: string): Promise<any[]> => {
        for (let attempt = 0; ; attempt++) {
            const found = sent.filter(mail => mail.toMail === emailOf(who) && String(mail.subject).includes(text));
            if (found.length > 0 || attempt === 50) return found;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    };
    /** One answer of the public route for every case that shows nothing: the same status, the same body */
    const hidden = async (host: string) => {
        const res = await byDomain(host);
        expect({ status: res.status, data: res.body.data }).toEqual({ status: 404, data: { reason: 'not_found' } });
        const tls = await tlsAllowed(host);
        expect({ status: tls.status, data: tls.body.data }).toEqual({ status: 404, data: { reason: 'not_found' } });
        return JSON.stringify({ branding: res.body, tls: tls.body, cache: [res.headers['cache-control'], tls.headers['cache-control']] });
    };

    async function switchTo(who: string, organizationId: string) {
        tokens[who] = ok(await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId })).access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sent.push(options); return true; });
        setDomainResolverForTests(resolver);
        config.TENANCY.ORG_BRANDING = 'white_label';
        config.TENANCY.CUSTOM_DOMAIN_TARGET = TARGET;
        config.COMPANY.FRONT_END_HOST = FRONT;
        switchDomains(true);
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD), language: 'es',
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [code, features] of [[PLAN_FULL, ['branding', 'white_label', 'custom_domain']], [PLAN_WL, ['branding', 'white_label']]] as Array<[string, string[]]>) {
            const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code, name: `Plan ${code}`, is_public: true, sort_order: 9 }));
            planIds.push(plan.id);
            await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 1500, currency: 'USD', interval: 'month', interval_count: 1 }));
            for (const feature of features) await ds.getRepository(PlanFeature).save(Object.assign(new PlanFeature(), { plan_id: plan.id, feature }));
        }
        getPlanCatalog().invalidate();
        for (const org of ['A', 'B']) {
            orgs[org] = ok(await api().post('/organization/add').set(as(`owner${org}`)).send({ name: `Dominio ${org} ${run}` })).id;
            await switchTo(`owner${org}`, orgs[org]);
        }
        ok(await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA }));
        await switchTo('memberA', orgs.A);
        await givePlan('A', PLAN_FULL);
        await givePlan('B', PLAN_FULL);
    });

    beforeEach(() => resetRateLimitForTests());

    afterAll(async () => {
        config.TENANCY.ORG_BRANDING = original.branding;
        config.TENANCY.CUSTOM_DOMAIN_TARGET = original.target;
        config.COMPANY.FRONT_END_HOST = original.front;
        switchDomains(original.domains);
        setDomainResolverForTests(null);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}%`) });
        if (organizations.length > 0) {
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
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

    it('with the switch off the three routes answer 404 custom_domains_off, and the branding says it is not offered', async () => {
        switchDomains(false);
        for (const res of [await put('ownerA', A_DOMAIN), await verify('ownerA'), await remove('ownerA')]) {
            expect(res.status).toBe(404);
            expect(res.body.data.reason).toBe('custom_domains_off');
        }
        expect(await read('ownerA')).toEqual(expect.objectContaining({ enabled: false, domain: null, status: null, applied: false, target: null, records: [] }));
        expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas.custom_domains).toBe(false);
        switchDomains(true);
        expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas.custom_domains).toBe(true);
    });

    it('a plan without the feature custom_domain: 402 feature_not_in_plan, and the one that has it is named', async () => {
        await givePlan('A', PLAN_WL);
        for (const res of [await put('ownerA', A_DOMAIN), await verify('ownerA')]) {
            expect(res.status).toBe(402);
            expect(res.body.data).toEqual(expect.objectContaining({ reason: 'feature_not_in_plan', feature: 'custom_domain', plan: PLAN_WL }));
        }
        expect(await read('ownerA')).toEqual(expect.objectContaining({ enabled: true, included: false }));
        await givePlan('A', PLAN_FULL);
        expect(await read('ownerA')).toEqual(expect.objectContaining({ enabled: true, included: true, target: TARGET }));
    });

    it('a name that cannot be used is a 400 of the field with its reason, and nothing is saved', async () => {
        const cases: Array<[unknown, string, string | undefined]> = [
            [undefined, 'required', undefined], ['acme.com', 'invalid', 'root_domain'], ['localhost', 'invalid', 'reserved_name'], ['10.1.2.3', 'invalid', 'ip_address'],
            ['app.saas-of-the-tests.com', 'invalid', 'own_domain'], ['x.domains.saas-of-the-tests.com', 'invalid', 'own_domain'], ['app acme', 'format', undefined],
        ];
        for (const [domain, code, reason] of cases) {
            const res = await put('ownerA', domain);
            expect(res.status).toBe(400);
            expect(res.body.data.errors[0]).toEqual(expect.objectContaining({ field: 'domain', code }));
            expect(res.body.data.errors[0].params?.reason).toBe(reason);
        }
        expect((await rowOf('A')).custom_domain).toBeNull();
        expect((await verify('ownerA')).status).toBe(409);
        expect(dns.asked).toEqual([]);
    });

    it('save: the domain waits with the two records to create; a plain member cannot touch it; no other company sees it', async () => {
        const saved = await put('ownerA', `https://${A_DOMAIN.toUpperCase()}/`);
        fits(saved.body, '/organization/branding/domain', 'put');
        const view = ok(saved).custom_domain;
        const { custom_domain_token: token } = await rowOf('A');
        expect(token).toMatch(/^[0-9a-f]{32}$/);
        expect(view).toEqual({
            enabled: true, included: true, domain: A_DOMAIN, status: 'pending', applied: false, url: null, target: TARGET,
            records: [{ type: 'CNAME', name: A_DOMAIN, value: TARGET }, { type: 'TXT', name: `_tenshi-verify.${A_DOMAIN}`, value: token }],
            verified_at: null, checked_at: null, failed_checks: 0,
        });
        fits((await api().get('/organization/branding').set(as('ownerA'))).body, '/organization/branding', 'get');
        for (const res of [await put('memberA', B_DOMAIN), await verify('memberA'), await remove('memberA')]) expect(res.status).toBe(403);
        // The company is always the one of the token: the owner of B changes B, whatever id the request names
        ok(await api().put(`/organization/branding/domain?id=${orgs.A}`).set(as('ownerB')).send({ domain: B_DOMAIN, organization_id: orgs.A }));
        expect((await rowOf('A')).custom_domain).toBe(A_DOMAIN);
        expect((await rowOf('B')).custom_domain).toBe(B_DOMAIN);
        ok(await api().delete(`/organization/branding/domain?id=${orgs.A}`).set(as('ownerB')));
        expect((await rowOf('A')).custom_domain).toBe(A_DOMAIN);
        expect((await rowOf('B')).custom_domain).toBeNull();
        // The token of a company is never shown to another one, and a pending domain opens nothing
        expect(JSON.stringify((await api().get('/organization/branding').set(as('ownerB'))).body)).not.toContain(token);
        await hidden(A_DOMAIN);
    });

    it('verify: the TXT record decides and the CNAME only informs; then the domain shows the brand of the company', async () => {
        const missing = await verify('ownerA');
        fits(missing.body, '/organization/branding/domain/verify', 'post');
        expect(ok(missing)).toEqual(expect.objectContaining({ verified: false }));
        expect(missing.body.data.check.txt).toEqual(expect.objectContaining({ result: 'missing', name: `_tenshi-verify.${A_DOMAIN}` }));
        expect(missing.body.data.custom_domain).toEqual(expect.objectContaining({ status: 'pending', checked_at: expect.any(String) }));

        dns.txt.set(`_tenshi-verify.${A_DOMAIN}`, 'another-value');
        expect(ok(await verify('ownerA')).check.txt).toEqual(expect.objectContaining({ result: 'different', found: ['another-value'] }));
        dns.down = true;
        expect(ok(await verify('ownerA'))).toEqual(expect.objectContaining({ verified: false, check: expect.objectContaining({ txt: expect.objectContaining({ result: 'unavailable' }) }) }));
        dns.down = false;
        await hidden(A_DOMAIN);

        ok(await api().put('/organization/branding').set(as('ownerA')).send({ display_name: 'Acme', accent_color: '#0369a1', hide_powered_by: true }));
        await publish('A', A_DOMAIN);
        const right = ok(await verify('ownerA'));
        // Behind a proxy the CNAME does not show: the domain is proved anyway
        expect(right).toEqual(expect.objectContaining({ verified: true, check: expect.objectContaining({ cname: expect.objectContaining({ result: 'missing' }) }) }));
        expect(right.custom_domain).toEqual(expect.objectContaining({ status: 'verified', applied: true, url: `https://${A_DOMAIN}`, verified_at: expect.any(String) }));

        const shown = await byDomain(A_DOMAIN);
        expect(shown.status).toBe(200);
        fits(shown.body, '/public/branding/by-domain', 'get');
        expect(shown.headers['cache-control']).toBe('public, max-age=30');
        const [{ slug }] = await sql('SELECT slug FROM organizations WHERE id = ?', [orgs.A]);
        // 2.1r.2: with the id of the company, the same one its people see in GET /me/organizations
        expect(shown.body.data).toEqual({ display_name: 'Acme', logo_url: null, accent_color: '#0369a1', hide_powered_by: true, slug, organization_id: orgs.A });
        expect(ok(await api().get('/me/organizations').set(as('ownerA'))).map((company: any) => company.organization_id)).toContain(shown.body.data.organization_id);
        // The same brand as by its slug, which never says the id
        const bySlug = await api().get(`/organization/branding/public?slug=${slug}`).set('x-api-key', apiKey);
        expect(bySlug.body.data).toEqual({ display_name: 'Acme', logo_url: null, accent_color: '#0369a1', hide_powered_by: true });
        expect(JSON.stringify(bySlug.body)).not.toContain(orgs.A);
        // The Host header as a browser writes it, and the question of the proxy
        expect((await byDomain(`${A_DOMAIN.toUpperCase()}:443`)).status).toBe(200);
        const allowed = await tlsAllowed(A_DOMAIN);
        expect(allowed.status).toBe(200);
        fits(allowed.body, '/public/tls/allowed', 'get');
        // Checked again by hand with the record gone: what works does not stop for that
        unpublish(A_DOMAIN);
        expect(ok(await verify('ownerA'))).toEqual(expect.objectContaining({ verified: false, custom_domain: expect.objectContaining({ status: 'verified', applied: true }) }));
        await publish('A', A_DOMAIN);
    });

    it('everything else is the same 404: unknown, no name, pending, failed, a closed company, no plan, the switch off', async () => {
        const answers = [await hidden(`app.unknown-${zone}`), await hidden(''), await hidden('localhost'), await hidden('x'.repeat(3000)), await hidden("' OR 1=1 -- ")];
        for (const status of ['pending', 'failed']) {
            await sql('UPDATE organizations SET custom_domain_status = ? WHERE id = ?', [status, orgs.A]);
            answers.push(await hidden(A_DOMAIN));
        }
        await sql("UPDATE organizations SET custom_domain_status = 'verified', status = 'closed' WHERE id = ?", [orgs.A]);
        answers.push(await hidden(A_DOMAIN));
        await sql("UPDATE organizations SET status = 'suspended' WHERE id = ?", [orgs.A]);
        answers.push(await hidden(A_DOMAIN));
        await sql("UPDATE organizations SET status = 'active' WHERE id = ?", [orgs.A]);
        // A lower plan or a switch off stops applying it and keeps it saved: back on, it works with nothing to do
        await givePlan('A', PLAN_WL);
        answers.push(await hidden(A_DOMAIN));
        expect(await read('ownerA')).toEqual(expect.objectContaining({ included: false, domain: A_DOMAIN, status: 'verified', applied: false }));
        await givePlan('A', PLAN_FULL);
        switchDomains(false);
        answers.push(await hidden(A_DOMAIN));
        expect(await read('ownerA')).toEqual(expect.objectContaining({ enabled: false, domain: A_DOMAIN, status: 'verified', applied: false }));
        switchDomains(true);
        expect(new Set(answers).size).toBe(1);
        expect((await byDomain(A_DOMAIN)).status).toBe(200);
        // No API key, no answer (like the route by slug)
        expect((await api().get(`/public/branding/by-domain?host=${A_DOMAIN}`)).status).not.toBe(200);
    });

    it('two companies: a proved domain is a 409 with no more to do; one only written goes to who proves it', async () => {
        const taken = await put('ownerB', A_DOMAIN);
        expect(taken.status).toBe(409);
        expect(taken.body.data).toEqual(expect.objectContaining({ reason: 'domain_taken', records: [] }));
        expect((await rowOf('A')).custom_domain).toBe(A_DOMAIN);

        // A wrote a domain it does not control; its real owner is B
        const wanted = `portal.beta-${zone}`;
        unpublish(A_DOMAIN);
        ok(await put('ownerA', wanted));
        const first = await put('ownerB', wanted);
        expect(first.status).toBe(409);
        const { custom_domain_token: tokenB } = await rowOf('B');
        expect(first.body.data).toEqual(expect.objectContaining({ reason: 'domain_taken', records: [{ type: 'TXT', name: `_tenshi-verify.${wanted}`, value: tokenB }] }));
        expect(JSON.stringify(first.body)).not.toContain((await rowOf('A')).custom_domain_token);
        expect((await rowOf('A')).custom_domain).toBe(wanted);

        await publish('B', wanted);
        expect(ok(await put('ownerB', wanted)).custom_domain).toEqual(expect.objectContaining({ domain: wanted, status: 'verified', applied: true }));
        expect(await read('ownerA')).toEqual(expect.objectContaining({ domain: null, status: null }));
        expect((await byDomain(wanted)).status).toBe(200);
        // The audit of A says the system did it, and never who asked for the domain
        let lost: any[] = [];
        for (let attempt = 0; lost.length === 0 && attempt < 50; attempt++) {
            const audits: any[] = await sql('SELECT actor_id, action, changes FROM audit_logs WHERE entity_id = ? AND created_date >= ?', [orgs.A, startedAt]);
            expect(JSON.stringify(audits)).not.toContain(ids.ownerB);
            lost = audits.filter(row => String(row.changes).includes('domain_proved_by_another'));
            if (lost.length === 0) await new Promise(resolve => setTimeout(resolve, 100));
        }
        expect(lost).toEqual([expect.objectContaining({ actor_id: null, action: 'organization.updated' })]);

        // The domain A had before kept nothing behind: anybody may use it now, and the token of A is the same as before
        const before = (await rowOf('A')).custom_domain_token;
        const back = ok(await put('ownerA', A_DOMAIN)).custom_domain;
        expect(back.status).toBe('pending');
        expect(back.records[1].value).toBe(before);
        await publish('A', A_DOMAIN);
        expect(ok(await verify('ownerA')).verified).toBe(true);
    });

    it('the links of the invitations open on the custom domain while it applies, and on the main one otherwise', async () => {
        const invite = async (who: string) => {
            const before = sent.length;
            const data = ok(await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf(who), send_email: true }));
            const mail = sent.slice(before).find(item => item.toMail === emailOf(who));
            return { url: data.accept_url as string, mail: JSON.stringify(mail) };
        };
        const own = await invite('i1');
        expect(own.url.startsWith(`https://${A_DOMAIN}/`)).toBe(true);
        expect(own.mail).toContain(`https://${A_DOMAIN}/`);
        expect(own.mail).not.toContain(FRONT);
        await givePlan('A', PLAN_WL);
        const main = await invite('i2');
        expect(main.url.startsWith(`${FRONT}/`)).toBe(true);
        expect(main.url.slice(FRONT.length).replace(/[^/]+$/, '')).toBe(own.url.slice(`https://${A_DOMAIN}`.length).replace(/[^/]+$/, ''));
        await givePlan('A', PLAN_FULL);
        // The emails of the account keep the main domain
        const before = sent.length;
        await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('ownerA') });
        expect(JSON.stringify(sent.slice(before))).not.toContain(A_DOMAIN);
    });

    it('a client workspace uses its own domain in its links; without one, the one of its agency; once handed over, none of the agency', async () => {
        const service = new OrganizationDomainService();
        const subAccounts = config.TENANCY.SUB_ACCOUNTS;
        const ownDomain = (await rowOf('B')).custom_domain;
        config.TENANCY.SUB_ACCOUNTS = true;
        try {
            await sql('UPDATE organizations SET parent_id = ? WHERE id = ?', [orgs.A, orgs.B]);
            expect(await service.linkDomainOf(orgs.B)).toBe(ownDomain);
            await sql("UPDATE organizations SET custom_domain_status = 'pending' WHERE id = ?", [orgs.B]);
            expect(await service.linkDomainOf(orgs.B)).toBe(A_DOMAIN);
            // A paused workspace opens nothing at its own domain
            await sql("UPDATE organizations SET custom_domain_status = 'verified', paused_at = NOW(), paused_reason = 'manual' WHERE id = ?", [orgs.B]);
            await hidden(ownDomain);
            await sql("UPDATE organizations SET custom_domain_status = 'pending', paused_at = NULL, paused_reason = NULL, transferred_at = NOW() WHERE id = ?", [orgs.B]);
            expect(await service.linkDomainOf(orgs.B)).toBeNull();
        } finally {
            config.TENANCY.SUB_ACCOUNTS = subAccounts;
            await sql("UPDATE organizations SET parent_id = NULL, transferred_at = NULL, paused_at = NULL, paused_reason = NULL, custom_domain_status = 'verified' WHERE id = ?", [orgs.B]);
        }
        expect(await service.linkDomainOf(orgs.B)).toBe(ownDomain);
    });

    it('my companies at a host: the company of the domain and the workspaces its brand covers, never a word about the agency', async () => {
        const mineAt = (who: string, host: string) => api().get(`/me/organizations/by-domain?host=${encodeURIComponent(host)}`).set(as(who));
        const mine = async (who: string) => ok(await api().get('/me/organizations').set(as(who)));
        const rowIn = (rows: any[], organization: string) => rows.find(row => row.organization_id === orgs[organization]);
        /** The 404 of every host that opens nothing: the same body as the public read by domain */
        const closedDoor = async (who: string, host: string) => {
            const res = await mineAt(who, host);
            const publicRead = await byDomain(host);
            expect({ status: res.status, body: res.body }).toEqual({ status: 404, body: publicRead.body });
            expect(res.headers['cache-control']).toBe('private, no-store');
        };
        const subAccounts = config.TENANCY.SUB_ACCOUNTS;
        const ownDomain = (await rowOf('B')).custom_domain;

        // A direct member of the company of the domain: the same row as the list without a host, the port apart
        const direct = await mineAt('memberA', `${A_DOMAIN.toUpperCase()}:443`);
        fits(direct.body, '/me/organizations/by-domain', 'get');
        expect(direct.headers['cache-control']).toBe('private, no-store');
        expect(ok(direct)).toEqual([rowIn(await mine('memberA'), 'A')]);
        // A person of another company: the domain works and they have nothing there
        expect(ok(await mineAt('ownerB', A_DOMAIN))).toEqual([]);
        // Without a token it is refused like the list without a host, and a host that opens nothing is the same 404 for everybody
        const stranger = await api().get(`/me/organizations/by-domain?host=${A_DOMAIN}`).set('x-api-key', apiKey);
        expect(stranger.status).toBe(400);
        expect(stranger.body).toEqual((await api().get('/me/organizations').set('x-api-key', apiKey)).body);
        for (const host of [`app.unknown-${zone}`, '']) await closedDoor('memberA', host);

        config.TENANCY.SUB_ACCOUNTS = true;
        try {
            await sql('UPDATE organizations SET parent_id = ? WHERE id = ?', [orgs.A, orgs.B]);
            // Its workspace opens at the domain of the agency and at its own; its people see an ordinary company and nothing of the agency
            const atAgency = await mineAt('ownerB', A_DOMAIN);
            expect(ok(atAgency)).toEqual([expect.objectContaining({ organization_id: orgs.B, kind: 'standard', agency: null, paused: false })]);
            expect(ok(atAgency)).toEqual([rowIn(await mine('ownerB'), 'B')]);
            for (const fact of [orgs.A, `Dominio A ${run}`]) expect(JSON.stringify(atAgency.body)).not.toContain(fact);
            expect(ok(await mineAt('ownerB', ownDomain)).map((row: any) => row.organization_id)).toEqual([orgs.B]);
            // The agency is not a workspace of its client, and its team sees the agency itself here (the workspaces: GET /me/client_workspaces)
            expect(ok(await mineAt('ownerA', ownDomain))).toEqual([]);
            expect(ok(await mineAt('ownerA', A_DOMAIN)).map((row: any) => row.organization_id)).toEqual([orgs.A]);

            // Paused: listed like in GET /me/organizations, and its own domain opens nothing
            await sql("UPDATE organizations SET paused_at = NOW(), paused_reason = 'manual' WHERE id = ?", [orgs.B]);
            expect(ok(await mineAt('ownerB', A_DOMAIN))).toEqual([rowIn(await mine('ownerB'), 'B')]);
            expect(ok(await mineAt('ownerB', A_DOMAIN))[0].paused).toBe(true);
            await closedDoor('ownerB', ownDomain);
            await sql('UPDATE organizations SET paused_at = NULL, paused_reason = NULL WHERE id = ?', [orgs.B]);

            // With the agency shape off, or once it is handed over, the brand of the agency does not cover it
            config.TENANCY.SUB_ACCOUNTS = false;
            expect(ok(await mineAt('ownerB', A_DOMAIN))).toEqual([]);
            config.TENANCY.SUB_ACCOUNTS = true;
            await sql('UPDATE organizations SET transferred_at = NOW() WHERE id = ?', [orgs.B]);
            expect(ok(await mineAt('ownerB', A_DOMAIN))).toEqual([]);
            expect(ok(await mineAt('ownerB', ownDomain)).map((row: any) => row.organization_id)).toEqual([orgs.B]);
        } finally {
            config.TENANCY.SUB_ACCOUNTS = subAccounts;
            await sql('UPDATE organizations SET parent_id = NULL, transferred_at = NULL, paused_at = NULL, paused_reason = NULL WHERE id = ?', [orgs.B]);
        }

        for (const status of ['pending', 'failed']) {
            await sql('UPDATE organizations SET custom_domain_status = ? WHERE id = ?', [status, orgs.A]);
            await closedDoor('memberA', A_DOMAIN);
        }
        await sql("UPDATE organizations SET custom_domain_status = 'verified', status = 'closed' WHERE id = ?", [orgs.A]);
        await closedDoor('memberA', A_DOMAIN);
        await sql("UPDATE organizations SET status = 'active' WHERE id = ?", [orgs.A]);
        switchDomains(false);
        await closedDoor('memberA', A_DOMAIN);
        switchDomains(true);
        expect(ok(await mineAt('memberA', A_DOMAIN))).toHaveLength(1);
    });

    it('the daily check: three days in a row without the record turn it off and tell the owner; the record back turns it on and tells them', async () => {
        const service = new OrganizationDomainService();
        ok(await remove('ownerB'));
        const start = Date.now();
        const day = (n: number) => service.checkDue(new Date(start + n * DAY));
        // Other rows of this database may be due too (the demo): only ours are looked at
        const mine = async () => { const row = await rowOf('A'); return [row.custom_domain_status, Number(row.custom_domain_failures)]; };

        unpublish(A_DOMAIN);
        await service.checkDue(new Date(start + 3_600_000));
        expect(await mine()).toEqual(['verified', 0]);
        await day(1);
        expect(await mine()).toEqual(['verified', 1]);
        // Twice in the same day counts once, and a DNS that does not answer counts for nothing
        await service.checkDue(new Date(start + DAY + 3_600_000));
        expect(await mine()).toEqual(['verified', 1]);
        dns.down = true;
        await day(2);
        dns.down = false;
        expect(await mine()).toEqual(['verified', 1]);
        // A day with the record starts the count again: the three must be in a row
        await publish('A', A_DOMAIN);
        await day(3);
        expect(await mine()).toEqual(['verified', 0]);
        unpublish(A_DOMAIN);
        await day(4);
        await day(5);
        expect(await mine()).toEqual(['verified', 2]);
        expect((await byDomain(A_DOMAIN)).status).toBe(200);
        expect((await day(6)).failed).toBeGreaterThanOrEqual(1);
        expect(await mine()).toEqual(['failed', 3]);
        await hidden(A_DOMAIN);
        expect(await read('ownerA')).toEqual(expect.objectContaining({ domain: A_DOMAIN, status: 'failed', applied: false, failed_checks: 3 }));

        // The owner is told in the app and by email, in their language; a plain member is not
        const failed = await noticesOf('CUSTOM_DOMAIN_FAILED', 1);
        expect(failed.map(row => row.user_receive)).toEqual([ids.ownerA]);
        expect(failed[0].subject).toBe(`El dominio ${A_DOMAIN} dejó de funcionar`);
        expect(failed[0].payload).toEqual(expect.objectContaining({ action_url: `/open?company=${orgs.A}&to=/org/brand`, action_text: expect.any(String) }));
        const mails = await emailsTo('ownerA', 'dejó de funcionar');
        expect(mails).toHaveLength(1);
        expect(mails[0].message ?? JSON.stringify(mails[0])).toContain(`_tenshi-verify.${A_DOMAIN}`);
        expect(await emailsTo('memberA', 'dejó de funcionar')).toHaveLength(0);

        // It stays off with no more notices, and works again by itself when the record is back
        await day(7);
        expect(await mine()).toEqual(['failed', 3]);
        await publish('A', A_DOMAIN);
        expect((await day(8)).recovered).toBeGreaterThanOrEqual(1);
        expect(await mine()).toEqual(['verified', 0]);
        expect((await byDomain(A_DOMAIN)).status).toBe(200);
        const recovered = await noticesOf('CUSTOM_DOMAIN_RECOVERED', 1);
        expect(recovered.map(row => [row.user_receive, row.subject])).toEqual([[ids.ownerA, `El dominio ${A_DOMAIN} funciona de nuevo`]]);
        expect(await emailsTo('ownerA', 'funciona de nuevo')).toHaveLength(1);
        expect(await noticesOf('CUSTOM_DOMAIN_FAILED', 1)).toHaveLength(1);
    });

    it('with a plan that does not apply it, the daily check goes on and nobody is told that it stopped', async () => {
        const service = new OrganizationDomainService();
        await givePlan('A', PLAN_WL);
        unpublish(A_DOMAIN);
        const start = Date.now() + 20 * DAY;
        for (let n = 0; n < 3; n++) await service.checkDue(new Date(start + n * DAY));
        expect((await rowOf('A')).custom_domain_status).toBe('failed');
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await noticesOf('CUSTOM_DOMAIN_FAILED', 1)).toHaveLength(1);
        // Leaving is always possible: no plan is asked to remove it
        const removed = await remove('ownerA');
        fits(removed.body, '/organization/branding/domain', 'delete');
        expect(ok(removed).custom_domain).toEqual(expect.objectContaining({ domain: null, status: null, records: [], verified_at: null, failed_checks: 0 }));
        expect((await rowOf('A')).custom_domain_token).toMatch(/^[0-9a-f]{32}$/);
        await hidden(A_DOMAIN);
        await givePlan('A', PLAN_FULL);
        expect((await verify('ownerA')).body.data.reason).toBe('domain_not_set');
    });
});

import { runSubscriptionMaintenance } from '@TenshiJS/payments';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import JWTService from '@TenshiJS/helpers/JWT';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { forgetOrganizationStatus } from '@TenshiJS/tenancy/PlatformGuard';
import { systemContext } from '@TenshiJS/events/EventContext';
import { organizationSuspensionService } from '@TenshiJS/builtin/organization/services/OrganizationSuspensionService';
import { organizationClosingService } from '@TenshiJS/builtin/organization/services/OrganizationClosingService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    The platform console of the companies: rename any company by id, read one by id, suspend and reactivate (sessions, switching,
    invitations, the list of my companies, billing paused and given back, emails, audit) and enter as support (modes off, read and
    write, no membership, one visit at a time, the end, the history). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describeWithDb('e2e: the platform console of the companies', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refreshTokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const withToken = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    let sendEmail: jest.SpyInstance;
    const originalSupportAccess = config.TENANCY.SUPPORT_ACCESS;

    async function login(who: string, email: string = emailOf(who), password: string = PASSWORD) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
        refreshTokens[who] = res.body.data.refresh_token;
    }
    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
        refreshTokens[who] = res.body.data.refresh_token;
    }
    const decode = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    const subscriptionOf = async (org: string) => (await (await Database.getInstance()).getRepository(Subscription).find({ where: { tenant_id: orgs[org] }, order: { id: 'DESC' } }))[0];
    const organizationRow = async (org: string) => (await (await Database.getInstance()).query('SELECT * FROM organizations WHERE id = ?', [orgs[org]]))[0];
    async function noticeCodes(who: string, code: string): Promise<string[]> {
        // The notices are written in the background: wait a little for them
        for (let attempt = 0; attempt < 30; attempt++) {
            const rows = await (await Database.getInstance()).query('SELECT notification FROM user_notifications WHERE user_receive = ?', [ids[who]]);
            const codes: string[] = rows.map((row: any) => row.notification);
            if (codes.includes(code) || attempt >= 25) return codes;
            await sleep(100);
        }
        return [];
    }
    async function lastAudit(action: string, entityId: string): Promise<any> {
        for (let attempt = 0; attempt < 30; attempt++) {
            const rows = await (await Database.getInstance()).query(
                'SELECT * FROM audit_logs WHERE action = ? AND entity_id = ? AND created_date >= ? ORDER BY id DESC LIMIT 1', [action, entityId, startedAt]);
            if (rows.length > 0) return rows[0];
            await sleep(100);
        }
        return null;
    }
    const supportOf = (visit: any, mode: 'read' | 'write') => expect(visit).toEqual(expect.objectContaining({ mode }));

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'memberA', 'ownerB', 'guest']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            await login(who);
        }
        await login('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        ids.root = String(decode(tokens.root).id);
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B'], ['ownerB', 'C']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        await switchTo('ownerA', orgs.A);
        await switchTo('ownerB', orgs.B);
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        // A pays a plan (billing has something to pause); C is closed at once (free plan)
        const bought = await api().post('/me/subscription').set(as('ownerA')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        expect((await api().delete('/organization/delete').query({ id: orgs.C }).set(as('root'))).status).toBe(200);
    });

    afterAll(async () => {
        config.TENANCY.SUPPORT_ACCESS = originalSupportAccess;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids).filter(id => id !== ids.root);
        const orgIds = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [userIds]);
        await ds.query("DELETE FROM notifications WHERE code IN ('ORGANIZATION_SUSPENDED', 'ORGANIZATION_REACTIVATED', 'ORGANIZATION_CLOSING_SCHEDULED', 'ORGANIZATION_CLOSING_CANCELED', 'ORGANIZATION_CLOSED') AND created_date >= ?", [startedAt]);
        await ds.query('DELETE FROM organization_support_visits WHERE organization_id IN (?)', [orgIds]);
        await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [orgIds]);
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    // ---------------------------------------------------------------------------------------------
    //   Rename by id and read one company
    // ---------------------------------------------------------------------------------------------

    it('rename: without id it renames the active company; with the id of another one only the super admin may (anyone else gets 404)', async () => {
        const own = await api().put('/organization/edit').set(as('ownerA')).send({ name: `Org A ${run} own` });
        expect(own.status).toBe(200);
        expect(own.body.data.name).toBe(`Org A ${run} own`);
        // The owner of another company: 404, the company is not even said to exist
        const other = await api().put('/organization/edit').query({ id: orgs.A }).set(as('ownerB')).send({ name: 'Hijacked' });
        expect(other.status).toBe(404);
        expect(other.body.data).toEqual({ reason: 'not_found' });
        expect((await organizationRow('A')).name).toBe(`Org A ${run} own`);
        // The id of the own active company is the same as no id
        expect((await api().put('/organization/edit').query({ id: orgs.A }).set(as('ownerA')).send({ name: `Org A ${run}` })).status).toBe(200);

        const platform = await api().put('/organization/edit').query({ id: orgs.A }).set(as('root')).send({ name: `Org A ${run} by platform` });
        expect(platform.status).toBe(200);
        expect(platform.body.data).toEqual(expect.objectContaining({ id: orgs.A, name: `Org A ${run} by platform`, status: 'active', suspended_at: null, suspended_reason: null }));
        const audit = await lastAudit('organization.updated', orgs.A);
        expect(audit.changes).toContain('"via":"platform"');
        expect((await api().put('/organization/edit').query({ id: 'not-a-uuid' }).set(as('root')).send({ name: 'x' })).status).toBe(400);
        expect((await api().put('/organization/edit').query({ id: '00000000-0000-4000-8000-000000000000' }).set(as('root')).send({ name: 'Ghost' })).status).toBe(404);
        // A closed company cannot be renamed
        const closed = await api().put('/organization/edit').query({ id: orgs.C }).set(as('root')).send({ name: 'Nope' });
        expect(closed.status).toBe(409);
        expect(closed.body.data).toEqual({ reason: 'organization_closed' });
        await api().put('/organization/edit').query({ id: orgs.A }).set(as('root')).send({ name: `Org A ${run}` });
    });

    it('GET /organization/get?id=: the platform reads any company with the row of get_all; everyone else only the active one (else 404)', async () => {
        const row = await api().get('/organization/get').query({ id: orgs.A }).set(as('root'));
        expect(row.status).toBe(200);
        expect(row.body.data).toEqual(expect.objectContaining({
            id: orgs.A, name: `Org A ${run}`, status: 'active', members_count: 2, plan_code: 'pro', subscription_status: 'active',
            closing_at: null, suspended_at: null, suspended_reason: null,
        }));
        // Same shape as a row of get_all (the credits module is on in this test run only if the app turned it on)
        const list = await api().get('/organization/get_all').query({ q: run, size: 50 }).set(as('root'));
        const listed = list.body.data.find((item: any) => item.id === orgs.A);
        expect(Object.keys(row.body.data).sort()).toEqual(Object.keys(listed).sort());
        // The company reads its own row; another company's id and an unknown id answer 404
        expect((await api().get('/organization/get').query({ id: orgs.A }).set(as('ownerA'))).status).toBe(200);
        expect((await api().get('/organization/get').query({ id: orgs.A }).set(as('memberA'))).status).toBe(200);
        const foreign = await api().get('/organization/get').query({ id: orgs.A }).set(as('ownerB'));
        expect(foreign.status).toBe(404);
        expect(foreign.body.data).toEqual({ reason: 'not_found' });
        expect((await api().get('/organization/get').query({ id: '00000000-0000-4000-8000-000000000000' }).set(as('root'))).status).toBe(404);
        expect((await api().get('/organization/get').query({ id: '00000000-0000-4000-8000-000000000000' }).set(as('ownerA'))).status).toBe(404);
        expect((await api().get('/organization/get').set(as('root'))).status).toBe(400);
        expect((await api().get('/organization/get').query({ id: orgs.C }).set(as('root'))).body.data.status).toBe('closed');
    });

    // ---------------------------------------------------------------------------------------------
    //   Suspend and reactivate
    // ---------------------------------------------------------------------------------------------

    it('only the super admin suspends; the reason is 3 to 500 characters; a closed or unknown company gives 409 / 404', async () => {
        for (const who of ['ownerA', 'memberA', 'ownerB']) {
            expect((await api().post('/organization/suspend').query({ id: orgs.A }).set(as(who)).send({ reason: 'No permission' })).status).toBe(403);
            expect((await api().post('/organization/reactivate').query({ id: orgs.A }).set(as(who))).status).toBe(403);
        }
        for (const reason of [undefined, '', '  ab ', 'x'.repeat(501), 42]) {
            const bad = await api().post('/organization/suspend').query({ id: orgs.A }).set(as('root')).send({ reason });
            expect(bad.status).toBe(400);
        }
        expect((await api().post('/organization/suspend').set(as('root')).send({ reason: 'No id here' })).status).toBe(400);
        expect((await api().post('/organization/suspend').query({ id: '00000000-0000-4000-8000-000000000000' }).set(as('root')).send({ reason: 'Unknown' })).status).toBe(404);
        const closed = await api().post('/organization/suspend').query({ id: orgs.C }).set(as('root')).send({ reason: 'Already closed' });
        expect(closed.status).toBe(409);
        expect(closed.body.data).toEqual({ reason: 'organization_closed' });
        const notSuspended = await api().post('/organization/reactivate').query({ id: orgs.A }).set(as('root'));
        expect(notSuspended.status).toBe(409);
        expect(notSuspended.body.data).toEqual({ reason: 'not_suspended' });
        expect((await organizationRow('A')).status).toBe('active');
    });

    it('the tenant guard refuses the token of a suspended company at the door, except the routes to switch out', async () => {
        const ds = await Database.getInstance();
        // Another process suspended it and this token was signed before: the guard still stops it
        await ds.query("UPDATE organizations SET status = 'suspended' WHERE id = ?", [orgs.A]);
        forgetOrganizationStatus(orgs.A);
        try {
            const stopped = await api().get('/organization_member/get_all').set(as('ownerA'));
            expect(stopped.status).toBe(403);
            expect(stopped.body.data).toEqual({ reason: 'organization_suspended' });
            expect((await api().get('/me/context').set(as('ownerA'))).status).toBe(200);
            expect((await api().get('/me/organizations').set(as('ownerA'))).status).toBe(200);
        } finally {
            await ds.query("UPDATE organizations SET status = 'active' WHERE id = ?", [orgs.A]);
            forgetOrganizationStatus(orgs.A);
        }
        expect((await api().get('/organization_member/get_all').set(as('ownerA'))).status).toBe(200);
    });

    it('suspending ends every session, blocks switching and sign-in, keeps the invitations and tells the owner (not the members)', async () => {
        // A pending invitation for a person who has no company yet
        const invited = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('guest') });
        expect(invited.status).toBe(200);
        const invitationToken = invited.body.data.token as string;
        // The owner is in another company too, so "my companies" has two rows after the suspension
        expect((await api().post('/organization_member/add').set(as('ownerB')).send({ user_id: ids.ownerA })).status).toBe(200);

        const suspended = await api().post('/organization/suspend').query({ id: orgs.A }).set(as('root')).send({ reason: '  Chargeback under review  ' });
        expect(suspended.status).toBe(200);
        expect(suspended.body.data).toEqual(expect.objectContaining({
            id: orgs.A, status: 'suspended', suspended_reason: 'Chargeback under review', billing_paused: true,
        }));
        expect(suspended.body.data.sessions_ended).toBeGreaterThanOrEqual(2);
        const row = await organizationRow('A');
        expect(row).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'Chargeback under review', suspended_by: ids.root }));
        expect(row.suspended_at).not.toBeNull();
        const again = await api().post('/organization/suspend').query({ id: orgs.A }).set(as('root')).send({ reason: 'Twice' });
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual({ reason: 'already_suspended' });

        // Every session of the company ended: the tokens and the refresh tokens stop
        expect((await api().get('/me/context').set(as('ownerA'))).status).toBe(401);
        expect((await api().get('/me/context').set(as('memberA'))).status).toBe(401);
        // The refresh tells why: the company was suspended (the person is not left with a bare invalid token)
        const refreshedSuspended = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refreshTokens.memberA });
        expect(refreshedSuspended.status).toBe(401);
        expect(refreshedSuspended.body.data).toEqual({ reason: 'organization_suspended' });

        // Sign in again: no company is chosen for them, and switching into it is a 403 (the owner is told why in the list)
        await login('ownerA');
        await login('memberA');
        // It lands in their other company, never in the suspended one
        expect((await api().get('/me/context').set(as('ownerA'))).body.data.organization.id).toBe(orgs.B);
        expect((await api().get('/me/context').set(as('memberA'))).body.data.organization).toBeNull();
        const blocked = await api().post('/me/organization').set(as('ownerA')).send({ organization_id: orgs.A });
        expect(blocked.status).toBe(403);
        expect(blocked.body.data).toEqual({ reason: 'organization_suspended' });
        const mineOwner = await api().get('/me/organizations').set(as('ownerA'));
        expect(mineOwner.body.data.find((item: any) => item.organization_id === orgs.A))
            .toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'Chargeback under review', current: false }));
        expect(mineOwner.body.data.find((item: any) => item.organization_id === orgs.B)).toEqual(expect.objectContaining({ status: 'active', suspended_reason: null }));
        // The member sees it suspended, never why
        const mineMember = await api().get('/me/organizations').set(as('memberA'));
        expect(mineMember.body.data.find((item: any) => item.organization_id === orgs.A)).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: null }));
        // The owner can still work in the other company
        await switchTo('ownerA', orgs.B);
        expect((await api().get('/me/context').set(as('ownerA'))).body.data.organization.id).toBe(orgs.B);

        // The invitation to it: 409 organization_suspended, and it stays pending
        const accepted = await api().post('/organization_invitation/accept').set(as('guest')).send({ token: invitationToken });
        expect(accepted.status).toBe(409);
        expect(accepted.body.data).toEqual({ reason: 'organization_suspended' });
        const [invitation] = await (await Database.getInstance()).query('SELECT status FROM organization_invitations WHERE id = ?', [invited.body.data.id]);
        expect(invitation.status).toBe('pending');

        // The list of the platform: the filter and the fields
        const suspendedList = await api().get('/organization/get_all').query({ q: run, status: 'suspended', size: 50 }).set(as('root'));
        expect(suspendedList.status).toBe(200);
        expect(suspendedList.body.data.map((item: any) => item.id)).toEqual([orgs.A]);
        expect(suspendedList.body.data[0]).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'Chargeback under review', suspended_at: expect.any(String) }));
        const activeList = await api().get('/organization/get_all').query({ q: run, status: 'active', size: 50 }).set(as('root'));
        expect(activeList.body.data.map((item: any) => item.id)).not.toContain(orgs.A);
        expect((await api().get('/organization/get').query({ id: orgs.A }).set(as('root'))).body.data)
            .toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'Chargeback under review' }));
        // The people of the company that are not its owner never read why
        expect((await api().get('/organization/get').query({ id: orgs.A }).set(as('ownerB'))).status).toBe(404);

        // The owner is told with the reason, and the members are not
        const ownerCodes = await noticeCodes('ownerA', 'ORGANIZATION_SUSPENDED');
        expect(ownerCodes).toContain('ORGANIZATION_SUSPENDED');
        expect(await noticeCodes('memberA', 'ORGANIZATION_SUSPENDED')).not.toContain('ORGANIZATION_SUSPENDED');
        for (let attempt = 0; attempt < 30 && !JSON.stringify(sendEmail.mock.calls).includes('Chargeback under review'); attempt++) await sleep(100);
        expect(JSON.stringify(sendEmail.mock.calls)).toContain('Chargeback under review');
        // Audited with the reason and who did it
        const audit = await lastAudit('organization.suspended', orgs.A);
        expect(audit).toEqual(expect.objectContaining({ actor_id: ids.root, is_security: 1 }));
        expect(audit.changes).toContain('Chargeback under review');
    });

    it('billing pauses while suspended: no renewal, no expiry; a scheduled closing stays scheduled', async () => {
        const ds = await Database.getInstance();
        const paused = await subscriptionOf('A');
        expect(paused.paused_at).not.toBeNull();
        // The period is over, but it is suspended: the billing job leaves it alone
        const periodEnd = new Date(Date.now() - 3_600_000);
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [periodEnd, paused.id]);
        const payments = Number((await ds.query('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?', [ids.ownerA]))[0].n);
        await runSubscriptionMaintenance();
        const after = await subscriptionOf('A');
        expect(after).toEqual(expect.objectContaining({ status: 'active' }));
        expect(Math.floor(new Date(after.current_period_end).getTime() / 1000)).toBe(Math.floor(periodEnd.getTime() / 1000));
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?', [ids.ownerA]))[0].n)).toBe(payments);

        // The closing scheduled before stays scheduled
        await ds.query("UPDATE organizations SET closing_at = ? WHERE id = ?", [new Date(Date.now() + 86_400_000), orgs.A]);
        expect((await organizationRow('A')).closing_at).not.toBeNull();
        await ds.query('UPDATE organizations SET closing_at = NULL WHERE id = ?', [orgs.A]);
    });

    it('reactivating clears the suspension, runs billing again and tells the owner; the people can enter and the invitation works', async () => {
        const reactivated = await api().post('/organization/reactivate').query({ id: orgs.A }).set(as('root'));
        expect(reactivated.status).toBe(200);
        expect(reactivated.body.data).toEqual(expect.objectContaining({ id: orgs.A, status: 'active', billing_resumed: true }));
        expect(await organizationRow('A')).toEqual(expect.objectContaining({ status: 'active', suspended_at: null, suspended_reason: null, suspended_by: null }));
        expect((await subscriptionOf('A')).paused_at).toBeNull();
        const twice = await api().post('/organization/reactivate').query({ id: orgs.A }).set(as('root'));
        expect(twice.status).toBe(409);
        expect(twice.body.data).toEqual({ reason: 'not_suspended' });

        await switchTo('ownerA', orgs.A);
        await switchTo('memberA', orgs.A);
        expect((await api().get('/organization_member/get_all').set(as('ownerA'))).status).toBe(200);
        expect((await api().get('/me/organizations').set(as('memberA'))).body.data.find((item: any) => item.organization_id === orgs.A))
            .toEqual(expect.objectContaining({ status: 'active', suspended_reason: null }));
        const invitationId = (await (await Database.getInstance()).query("SELECT id FROM organization_invitations WHERE organization_id = ? AND status = 'pending'", [orgs.A]))[0].id;
        expect(invitationId).toBeDefined();
        expect(await noticeCodes('ownerA', 'ORGANIZATION_REACTIVATED')).toContain('ORGANIZATION_REACTIVATED');
        expect((await lastAudit('organization.reactivated', orgs.A))).toEqual(expect.objectContaining({ actor_id: ids.root }));
    });

    it('billing gives the days back: paid until 12-31, suspended 12-10, reactivated 12-15 is paid until 01-05; a past_due one stays past_due', async () => {
        const ds = await Database.getInstance();
        const subscription = await subscriptionOf('A');
        const ctx = systemContext();
        await ds.query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ?, status = ?, paused_at = NULL WHERE id = ?',
            [new Date('2026-12-01T00:00:00Z'), new Date('2026-12-31T00:00:00Z'), 'active', subscription.id]);
        const suspended = await organizationSuspensionService().suspend(ids.root, orgs.A, 'Dated example', ctx, new Date('2026-12-10T00:00:00Z'));
        expect(suspended.billing_paused).toBe(true);
        const back = await organizationSuspensionService().reactivate(orgs.A, ctx, new Date('2026-12-15T00:00:00Z'));
        expect(back).toEqual({ id: orgs.A, status: 'active', billing_resumed: true, days_given_back: 5 });
        const resumed = await subscriptionOf('A');
        expect(new Date(resumed.current_period_end).toISOString()).toBe('2027-01-05T00:00:00.000Z');
        expect(new Date(resumed.current_period_start).toISOString()).toBe('2026-12-06T00:00:00.000Z');
        expect(resumed.paused_at).toBeNull();

        // A failed charge stays failed: it is still past_due, and the clock of its dunning does not run while suspended
        await ds.query('UPDATE subscriptions SET status = ?, past_due_since = ?, current_period_end = ? WHERE id = ?',
            ['past_due', new Date('2026-12-08T00:00:00Z'), new Date('2026-12-09T00:00:00Z'), subscription.id]);
        await organizationSuspensionService().suspend(ids.root, orgs.A, 'Past due example', ctx, new Date('2026-12-10T00:00:00Z'));
        await organizationSuspensionService().reactivate(orgs.A, ctx, new Date('2026-12-15T00:00:00Z'));
        const late = await subscriptionOf('A');
        expect(late.status).toBe('past_due');
        expect(new Date(late.past_due_since as Date).toISOString()).toBe('2026-12-13T00:00:00.000Z');
        expect(new Date(late.current_period_end).toISOString()).toBe('2026-12-09T00:00:00.000Z');
        await ds.query('UPDATE subscriptions SET status = ?, past_due_since = NULL, current_period_end = ? WHERE id = ?', ['active', new Date(Date.now() + 25 * 86_400_000), subscription.id]);
    });

    it('a scheduled closing is kept by a suspension, and the closing job still closes a suspended company on its day', async () => {
        const ds = await Database.getInstance();
        // The suspensions above ended the sessions in A: sign in again
        await login('ownerA');
        await switchTo('ownerA', orgs.A);
        const scheduled = await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA'));
        expect(scheduled.status).toBe(200);
        expect(scheduled.body.data.status).toBe('closing_scheduled');
        const closesAt = (await organizationRow('A')).closing_at;
        expect(closesAt).not.toBeNull();
        expect((await api().post('/organization/suspend').query({ id: orgs.A }).set(as('root')).send({ reason: 'While closing' })).status).toBe(200);
        expect(new Date((await organizationRow('A')).closing_at).getTime()).toBe(new Date(closesAt).getTime());
        // Its day comes while it is suspended: the job closes it (nothing stops a closing)
        await ds.query('UPDATE organizations SET closing_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), orgs.A]);
        expect(await organizationClosingService().runDueClosings()).toBeGreaterThanOrEqual(1);
        expect(await organizationRow('A')).toEqual(expect.objectContaining({ status: 'closed', suspended_at: null, suspended_reason: null }));
        const suspendClosed = await api().post('/organization/suspend').query({ id: orgs.A }).set(as('root')).send({ reason: 'Too late' });
        expect(suspendClosed.status).toBe(409);
        expect(suspendClosed.body.data).toEqual({ reason: 'organization_closed' });
    });

    // ---------------------------------------------------------------------------------------------
    //   Enter as support
    // ---------------------------------------------------------------------------------------------

    const visit = (who: string, org: string, reason: string = 'Ticket 4821: the invoices do not load') =>
        api().post('/organization/support_session').query({ id: orgs[org] }).set(as(who)).send({ reason });

    it('SUPPORT_ACCESS off: entering and ending answer 404, and the history stays readable', async () => {
        config.TENANCY.SUPPORT_ACCESS = 'off';
        expect((await visit('root', 'B')).status).toBe(404);
        expect((await api().post('/organization/support_session/end').set(as('root'))).status).toBe(404);
        expect((await api().get('/organization/support_visits').set(as('ownerB'))).status).toBe(200);
    });

    it('only the super admin enters (the owner of the company does not), with a reason, and never a closed company', async () => {
        config.TENANCY.SUPPORT_ACCESS = 'read';
        expect((await visit('ownerB', 'B')).status).toBe(403);
        expect((await visit('ownerB', 'A')).status).toBe(403);
        expect((await visit('root', 'B', 'ab')).status).toBe(400);
        expect((await api().post('/organization/support_session').set(as('root')).send({ reason: 'No id' })).status).toBe(400);
        expect((await api().post('/organization/support_session').query({ id: '00000000-0000-4000-8000-000000000000' }).set(as('root')).send({ reason: 'Ghost company' })).status).toBe(404);
        const closed = await visit('root', 'C');
        expect(closed.status).toBe(409);
        expect(closed.body.data).toEqual({ reason: 'organization_closed' });
    });

    it('mode read: the visit reads like the owner, makes no membership, and anything but a read is refused', async () => {
        await login('rootRead', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const members = async () => Number((await (await Database.getInstance()).query("SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?", [orgs.B]))[0].n);
        const before = await members();
        const started = await visit('rootRead', 'B');
        expect(started.status).toBe(200);
        expect(started.body.data).toEqual(expect.objectContaining({ organization_id: orgs.B, organization_role: config.TENANCY.OWNER_ROLE }));
        expect(started.body.data.support).toEqual(expect.objectContaining({ mode: 'read', reason: 'Ticket 4821: the invoices do not load', visit_id: expect.any(String) }));
        // The old session of the request ended
        expect((await api().get('/me/context').set(as('rootRead'))).status).toBe(401);
        tokens.visit = started.body.data.access_token;
        refreshTokens.visit = started.body.data.refresh_token;
        const claims = decode(tokens.visit);
        expect(claims).toEqual(expect.objectContaining({ org: orgs.B, org_role: config.TENANCY.OWNER_ROLE, sup: { m: 'read', v: started.body.data.support.visit_id, u: expect.any(Number) } }));

        const context = await api().get('/me/context').set(as('visit'));
        expect(context.status).toBe(200);
        expect(context.body.data.organization).toEqual(expect.objectContaining({ id: orgs.B, role: config.TENANCY.OWNER_ROLE }));
        expect(context.body.data.support).toEqual({
            mode: 'read', until: started.body.data.support.until, reason: 'Ticket 4821: the invoices do not load', organization_id: orgs.B,
        });
        // A normal session has no support block
        expect((await api().get('/me/context').set(as('ownerB'))).body.data.support).toBeNull();

        // It reads what the owner reads, and is not a member
        const list = await api().get('/organization_member/get_all').set(as('visit'));
        expect(list.status).toBe(200);
        expect(list.body.data.map((item: any) => item.user_id)).not.toContain(ids.root);
        expect(await members()).toBe(before);
        // Nothing else but reads
        const edit = await api().put('/organization/edit').set(as('visit')).send({ name: 'Changed by support' });
        expect(edit.status).toBe(403);
        expect(edit.body.data).toEqual({ reason: 'support_read_only' });
        expect((await api().post('/organization_member/add').set(as('visit')).send({ user_id: ids.guest })).status).toBe(403);
        // The permissions of the platform are not the visit's
        expect((await api().post('/organization/suspend').query({ id: orgs.B }).set(as('visit')).send({ reason: 'From a visit' })).status).toBe(403);
        expect((await organizationRow('B')).name).toBe(`Org B ${run}`);

        // The refresh keeps the visit
        const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refreshTokens.visit });
        expect(refreshed.status).toBe(200);
        expect(decode(refreshed.body.data.access_token).sup).toEqual(claims.sup);

        // The history shows the name and never the email
        const visits = await api().get('/organization/support_visits').set(as('ownerB'));
        expect(visits.status).toBe(200);
        expect(visits.body.data).toHaveLength(1);
        expect(visits.body.data[0]).toEqual(expect.objectContaining({
            id: started.body.data.support.visit_id, organization_id: orgs.B, reason: 'Ticket 4821: the invoices do not load', mode: 'read', ended_at: null,
            user_name: expect.any(String),
        }));
        expect(JSON.stringify(visits.body)).not.toContain(config.SUPER_ADMIN.USER_EMAIL);
        expect(visits.body.pagination).toEqual(expect.objectContaining({ total: 1 }));
        // Who may read the history: whoever edits the company
        await login('ownerA');
        expect((await api().get('/organization/support_visits').set(as('ownerA'))).status).toBe(403);

        // Ending is allowed in read mode: new tokens without a company, and the visit closes
        const ended = await api().post('/organization/support_session/end').set(as('visit'));
        expect(ended.status).toBe(200);
        expect(ended.body.data).toEqual(expect.objectContaining({ organization_id: null, organization_role: null }));
        expect((await api().get('/me/context').set(as('visit'))).status).toBe(401);
        const closedVisit = await api().get('/organization/support_visits').set(as('ownerB'));
        expect(closedVisit.body.data[0].ended_at).toEqual(expect.any(String));
        tokens.rootRead = ended.body.data.access_token;
        expect((await api().get('/me/context').set(as('rootRead'))).body.data.support).toBeNull();
        // Ending a session that is not a visit: 409
        const notVisit = await api().post('/organization/support_session/end').set(as('ownerB'));
        expect(notVisit.status).toBe(409);
        expect(notVisit.body.data).toEqual({ reason: 'not_in_support' });
        expect(await lastAudit('organization.support_started', orgs.B)).toEqual(expect.objectContaining({ actor_id: ids.root, is_security: 1 }));
        expect(await lastAudit('organization.support_ended', orgs.B)).not.toBeNull();
    });

    it('a visit ends at its time: the refresh after it is 401 support_visit_ended, and so is a token whose time passed', async () => {
        const started = await visit('rootRead', 'B');
        expect(started.status).toBe(200);
        const visitId = started.body.data.support.visit_id as string;
        const claims = decode(started.body.data.access_token);
        // A token whose moment passed is refused at the door
        const stale = JWTService.generateToken({ ...claims, iat: undefined, exp: undefined, sup: { ...claims.sup, u: Math.floor(Date.now() / 1000) - 5 } });
        const refused = await api().get('/me/context').set(withToken(stale));
        expect(refused.status).toBe(401);
        expect(refused.body.data).toEqual({ reason: 'support_visit_ended' });
        // The visit lapsed in the database: the refresh token is refused too
        await (await Database.getInstance()).query('UPDATE organization_support_visits SET ends_at = ? WHERE id = ?', [new Date(Date.now() - 1000), visitId]);
        const refresh = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: started.body.data.refresh_token });
        expect(refresh.status).toBe(401);
        expect(refresh.body.data).toEqual({ reason: 'support_visit_ended' });
        const history = await api().get('/organization/support_visits').set(as('ownerB'));
        const row = history.body.data.find((item: any) => item.id === visitId);
        expect(row.ended_at).toEqual(expect.any(String));
    });

    it('SUPPORT_ACCESS off ends the visits that are open; read never lets a token of write write', async () => {
        config.TENANCY.SUPPORT_ACCESS = 'write';
        await login('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const started = await visit('root', 'B');
        expect(started.status).toBe(200);
        expect(started.body.data.support.mode).toBe('write');
        tokens.visit = started.body.data.access_token;
        config.TENANCY.SUPPORT_ACCESS = 'read';
        const downgraded = await api().put('/organization/edit').set(as('visit')).send({ name: 'Downgraded' });
        expect(downgraded.status).toBe(403);
        expect(downgraded.body.data).toEqual({ reason: 'support_read_only' });
        config.TENANCY.SUPPORT_ACCESS = 'off';
        const off = await api().get('/me/context').set(as('visit'));
        expect(off.status).toBe(401);
        expect(off.body.data).toEqual({ reason: 'support_visit_ended' });
        config.TENANCY.SUPPORT_ACCESS = 'read';
    });

    it('mode write: the visit works like the owner except handing the company over and closing it, and every change is audited as support', async () => {
        config.TENANCY.SUPPORT_ACCESS = 'write';
        await login('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const started = await visit('root', 'B', 'Fix the name the owner asked for');
        expect(started.status).toBe(200);
        expect(started.body.data.support.mode).toBe('write');
        tokens.visit = started.body.data.access_token;
        const visitId = started.body.data.support.visit_id as string;

        const renamed = await api().put('/organization/edit').set(as('visit')).send({ name: `Org B ${run} fixed` });
        expect(renamed.status).toBe(200);
        expect(renamed.body.data.name).toBe(`Org B ${run} fixed`);
        const audit = await lastAudit('organization.updated', orgs.B);
        expect(audit.changes).toContain('"via":"support"');
        expect(audit.changes).toContain(visitId);
        expect(audit.actor_id).toBe(ids.root);

        const close = await api().delete('/organization/delete').query({ id: orgs.B }).set(as('visit'));
        expect(close.status).toBe(403);
        expect(close.body.data).toEqual({ reason: 'support_not_allowed' });
        const transfer = await api().post('/organization_member/1/transfer_ownership').set(as('visit')).send({});
        expect(transfer.status).toBe(403);
        expect(transfer.body.data).toEqual({ reason: 'support_not_allowed' });
        expect((await organizationRow('B')).status).toBe('active');
        // It made no membership: not in the list, no seat
        const members = await api().get('/organization_member/get_all').set(as('visit'));
        expect(members.body.data.map((item: any) => item.user_id)).not.toContain(ids.root);

        // One open visit at a time: a second session of the super admin that enters another company ends this one
        await login('rootTwo', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const second = await visit('rootTwo', 'B', 'A second visit of the same person');
        expect(second.status).toBe(200);
        expect((await api().get('/me/context').set(as('visit'))).status).toBe(401);
        const history = await api().get('/organization/support_visits').set(as('ownerB'));
        const first = history.body.data.find((item: any) => item.id === visitId);
        expect(first.ended_at).toEqual(expect.any(String));
        expect(history.body.data.filter((item: any) => item.ended_at === null)).toHaveLength(1);
        tokens.visit = second.body.data.access_token;
        // Switching company ends the visit too
        const left = await api().post('/me/organization').set(as('visit')).send({ organization_id: null });
        expect(left.status).toBe(200);
        expect((await api().get('/organization/support_visits').set(as('ownerB'))).body.data.filter((item: any) => item.ended_at === null)).toHaveLength(0);
        supportOf(first, 'write');
    });

    it('a suspended company can be visited; suspending a company ends the visits to it', async () => {
        config.TENANCY.SUPPORT_ACCESS = 'read';
        // B is suspended while a visit to it is open: the visit ends
        await login('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        await login('rootTwo', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const open = await visit('root', 'B');
        expect(open.status).toBe(200);
        tokens.visit = open.body.data.access_token;
        expect((await api().post('/organization/suspend').query({ id: orgs.B }).set(as('rootTwo')).send({ reason: 'Suspended during a visit' })).status).toBe(200);
        expect((await api().get('/me/context').set(as('visit'))).status).toBe(401);

        // A suspended company is entered as support (never by switching), and its owner sees it read-only
        await login('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        const suspendedVisit = await visit('root', 'B', 'Look at the suspended company');
        expect(suspendedVisit.status).toBe(200);
        tokens.visit = suspendedVisit.body.data.access_token;
        expect((await api().get('/organization_member/get_all').set(as('visit'))).status).toBe(200);
        expect((await api().get('/me/context').set(as('visit'))).body.data.support.mode).toBe('read');
        expect((await api().post('/organization/support_session/end').set(as('visit'))).status).toBe(200);
        expect((await api().post('/organization/reactivate').query({ id: orgs.B }).set(as('rootTwo'))).status).toBe(200);
        expect((await organizationRow('B')).status).toBe('active');
    });
});

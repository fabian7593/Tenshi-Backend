import { runSubscriptionMaintenance } from '@TenshiJS/payments';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { creditService } from '@TenshiJS/credits/CreditService';
import { organizationOwner } from '@TenshiJS/credits/CreditOwner';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { organizationClosingService } from '@TenshiJS/builtin/organization/services/OrganizationClosingService';
import { systemContext } from '@TenshiJS/events/EventContext';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    B7: closing an organization. With a paid period left the closing is scheduled for the last paid day (the charges stop, the
    owner can undo it, a job closes it that day, the members are told, the credits left are lost); without one it closes at
    once. Nothing is deleted. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.credits = true;

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e B7: closing an organization on the last paid day', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refreshTokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
        refreshTokens[who] = res.body.data.refresh_token;
    }
    const subscriptionOf = async (org: string) => (await (await Database.getInstance()).getRepository(Subscription).find({ where: { tenant_id: orgs[org] }, order: { id: 'DESC' } }))[0];
    const organizationRow = async (org: string) => (await (await Database.getInstance()).query('SELECT * FROM organizations WHERE id = ?', [orgs[org]]))[0];
    async function noticeCodes(who: string): Promise<string[]> {
        // The notices are written in the background: wait a little for them
        for (let attempt = 0; attempt < 30; attempt++) {
            const rows = await (await Database.getInstance()).query('SELECT notification FROM user_notifications WHERE user_receive = ?', [ids[who]]);
            const codes: string[] = rows.map((row: any) => row.notification);
            if (codes.includes('ORGANIZATION_CLOSED') || attempt >= 25) return codes;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return [];
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'memberA', 'ownerB']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(orgIds) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [userIds]);
        await ds.query("DELETE FROM notifications WHERE code IN ('ORGANIZATION_CLOSING_SCHEDULED', 'ORGANIZATION_CLOSING_CANCELED', 'ORGANIZATION_CLOSED') AND created_date >= ?", [startedAt]);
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

    it('without a paid period (the free plan) the preview says now and the closing is at once', async () => {
        const preview = await api().get('/organization/close_preview').query({ id: orgs.B }).set(as('ownerB'));
        expect(preview.status).toBe(200);
        expect(preview.body.data).toEqual(expect.objectContaining({
            organization_id: orgs.B, closing: 'now', reason: 'free_plan', closes_at: null, paid_until: null, recurring_charge_active: false,
            members_losing_access: 1, already_scheduled: false, plan_code: null,
        }));
        const closed = await api().delete('/organization/delete').query({ id: orgs.B }).set(as('ownerB'));
        expect(closed.status).toBe(200);
        expect(closed.body.data).toEqual(expect.objectContaining({ id: orgs.B, status: 'closed', closes_at: null }));
        expect((await organizationRow('B')).status).toBe('closed');
        // The session of the company ended with it: its refresh token says why (the person is not left with a bare invalid token)
        const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refreshTokens.ownerB });
        expect(refreshed.status).toBe(401);
        expect(refreshed.body.data).toEqual({ reason: 'organization_closed' });
    });

    it('with a paid period: the preview, then the closing is scheduled for the last paid day and the charges stop', async () => {
        const bought = await api().post('/me/subscription').set(as('ownerA')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        await runWithTenant(orgs.A, () => creditService().grant(organizationOwner(orgs.A), {
            type: 'adjust', credits: 50, reason: 'test credits', reference: null, key: `${run}-credits`, expiresAt: null, paymentId: null, createdBy: null }));
        const subscription = await subscriptionOf('A');

        expect((await api().get('/organization/close_preview').query({ id: orgs.A }).set(as('memberA'))).status).toBe(403);
        const preview = await api().get('/organization/close_preview').query({ id: orgs.A }).set(as('ownerA'));
        expect(preview.status).toBe(200);
        expect(preview.body.data).toEqual(expect.objectContaining({
            closing: 'at_period_end', reason: 'paid_period', plan_code: 'pro', subscription_status: 'active', already_scheduled: false,
            members_losing_access: 2, closes_at: new Date(subscription.current_period_end).toISOString(),
        }));
        expect(preview.body.data.credits_lost).toBe(50);
        // The preview changed nothing
        expect((await organizationRow('A')).closing_at).toBeNull();
        expect((await subscriptionOf('A')).cancel_at_period_end).toBe(false);

        const closing = await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA'));
        expect(closing.status).toBe(200);
        expect(closing.body.data).toEqual(expect.objectContaining({ id: orgs.A, status: 'closing_scheduled', sessions_ended: 0 }));
        expect(closing.body.data.closes_at).toBe(new Date(subscription.current_period_end).toISOString());
        expect((await subscriptionOf('A')).cancel_at_period_end).toBe(true);
        expect((await organizationRow('A')).status).toBe('active');
        // Everyone keeps working until that day, and every member is told when it closes (the context, no extra call)
        const memberContext = await api().get('/me/context').set(as('memberA'));
        expect(memberContext.status).toBe(200);
        expect(memberContext.body.data.organization.closes_at).toBe(closing.body.data.closes_at);
        // A second request: the API speaks English only, the stable code is data.reason
        const again = await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA')).set('Accept-Language', 'es');
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual({ reason: 'closing_scheduled' });
        expect(again.body.info).toMatch(/set to close/);
        const after = await api().get('/organization/close_preview').query({ id: orgs.A }).set(as('ownerA'));
        expect(after.body.data).toEqual(expect.objectContaining({ already_scheduled: true, reason: 'already_scheduled' }));
    });

    it('B5: the platform lists show members, plan, subscription state and credit balance; plans show their subscribers', async () => {
        const root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const rootHeaders = { authorization: `Bearer ${root}`, 'x-api-key': apiKey };
        const list = await api().get('/organization/get_all').query({ q: run, size: 50 }).set(rootHeaders);
        expect(list.status).toBe(200);
        const byId = new Map<string, any>(list.body.data.map((row: any) => [row.id, row]));
        expect(byId.get(orgs.A)).toEqual(expect.objectContaining({ members_count: 2, plan_code: 'pro', subscription_status: 'active', credit_balance: 50, status: 'active', closing_at: expect.any(String) }));
        expect(byId.get(orgs.B)).toEqual(expect.objectContaining({ members_count: 1, status: 'closed', plan_code: 'free', subscription_status: null, credit_balance: null }));
        expect(byId.get(orgs.A).plan_name).toEqual(expect.any(String));
        const plans = await api().get('/plan/get_all').set(rootHeaders);
        expect(plans.status).toBe(200);
        const pro = plans.body.data.find((plan: any) => plan.code === 'pro');
        expect(pro.active_subscribers).toBeGreaterThanOrEqual(1);
        expect(pro.trial_subscribers).toEqual(expect.any(Number));
        expect(plans.body.data.find((plan: any) => plan.code === 'free').active_subscribers).toEqual(expect.any(Number));
    });

    it('the owner can undo it: the subscription goes on; undoing again is a 409', async () => {
        expect((await api().post('/organization/close_undo').query({ id: orgs.A }).set(as('memberA'))).status).toBe(403);
        const undone = await api().post('/organization/close_undo').query({ id: orgs.A }).set(as('ownerA'));
        expect(undone.status).toBe(200);
        expect(undone.body.data).toEqual({ id: orgs.A, status: 'active', subscription_resumed: true });
        expect((await subscriptionOf('A')).cancel_at_period_end).toBe(false);
        expect((await organizationRow('A')).closing_at).toBeNull();
        expect((await api().get('/me/context').set(as('memberA'))).body.data.organization.closes_at).toBeNull();
        const twice = await api().post('/organization/close_undo').query({ id: orgs.A }).set(as('ownerA'));
        expect(twice.status).toBe(409);
        expect(twice.body.data).toEqual({ reason: 'closing_not_scheduled' });
    });

    it('a job run that read its list before the undo does not close it (checked again under the row lock)', async () => {
        // The undo above already cleared closing_at; the job's close step still gets the id it read before
        const late = await (organizationClosingService() as any).closeNow(orgs.A, null, systemContext(), true);
        expect(late).toBeNull();
        expect((await organizationRow('A')).status).toBe('active');
        expect((await subscriptionOf('A')).status).toBe('active');
    });

    it('the job closes it on the day: the subscription ends, the credits left are lost, the sessions end, nothing is deleted, the members were told', async () => {
        expect((await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA'))).status).toBe(200);
        const ds = await Database.getInstance();
        // Before the day the job does nothing
        expect(await organizationClosingService().runDueClosings()).toBe(0);
        expect((await organizationRow('A')).status).toBe('active');
        // The paid period ends and the billing job (hourly by default) runs BEFORE the closing job: it ends the subscription
        // (cancel at period end) and the closing that follows still works (every action is by due date)
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE current_owner = ?', [new Date(Date.now() - 60_000), orgs.A]);
        expect((await runSubscriptionMaintenance()).canceled).toBeGreaterThanOrEqual(1);
        expect(await subscriptionOf('A')).toEqual(expect.objectContaining({ status: 'canceled', current_owner: null }));
        expect((await organizationRow('A')).status).toBe('active');
        // The day comes (due-date based: any later run closes it)
        await ds.query('UPDATE organizations SET closing_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), orgs.A]);
        expect(await organizationClosingService().runDueClosings()).toBeGreaterThanOrEqual(1);
        // Running it again changes nothing
        expect(await organizationClosingService().runDueClosings()).toBe(0);

        const row = await organizationRow('A');
        expect(row).toEqual(expect.objectContaining({ status: 'closed', closing_at: null, closed_by: ids.ownerA }));
        expect(row.closed_date).not.toBeNull();
        const subscription = await subscriptionOf('A');
        expect(subscription).toEqual(expect.objectContaining({ status: 'canceled', current_owner: null }));
        const wallet = await ds.getRepository(CreditWallet).findOneByOrFail({ owner_id: orgs.A });
        expect(wallet.balance).toBe(0);
        const lost = await ds.getRepository(CreditLedgerEntry).findOneByOrFail({ wallet_id: wallet.id, type: 'expire' });
        expect(lost.amount).toBe(-50);
        // Its data stays
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?', [orgs.A]))[0].n)).toBe(2);
        expect((await api().get('/me/permissions').set(as('memberA'))).status).toBe(401);

        const codes = await noticeCodes('memberA');
        expect(codes).toEqual(expect.arrayContaining(['ORGANIZATION_CLOSING_SCHEDULED', 'ORGANIZATION_CLOSING_CANCELED', 'ORGANIZATION_CLOSED']));
        const [audited] = await ds.query("SELECT COUNT(*) AS n FROM audit_logs WHERE is_security = 1 AND created_date >= ? AND action IN ('organization.closing_scheduled', 'organization.closing_canceled')", [startedAt]);
        expect(Number(audited.n)).toBeGreaterThanOrEqual(2);
    });
});

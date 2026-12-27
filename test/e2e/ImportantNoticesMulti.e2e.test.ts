import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { creditService } from '@TenshiJS/credits/CreditService';
import { createApp } from '@TenshiJS/app/App';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { snapshotAdminRole } from '../support/rbac';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteNoticesOf } from '../support/billing';
import { useDirectAdd } from '../support/directAdd';

/*
    3.1.27, the notices that were missing, in multi-tenant mode: what somebody else changes in the access of a person to a company
    (added, paused, back, out, owner), each told once to that person and to nobody else; and the credits of a company that ran out, told to
    the people who pay and not to the member who was using them, once until credits come in again. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const PEOPLE = ['owner', 'next', 'member'];
const emailOf = (who: string) => `${run}-${who}@example.com`;
const company = `Company ${run}`;

describeWithDb('e2e multi-tenant: the notices about the access to a company and its credits (3.1.27)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const memberIds: Record<string, number> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sent: IEmailOptions[] = [];
    const updates = config.NOTIFICATIONS.BILLING_UPDATES_ENABLED;
    let organizationId = '';
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    const sql = async (query: string, params: unknown[]) => (await Database.getInstance()).query(query, params);
    const enter = async (who: string) => {
        tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp();
        const ds = await Database.getInstance();
        // This database was made in single mode: the admin becomes the administrator of a company (put back in afterAll)
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        tokens.owner = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('owner'), password: PASSWORD })).body.data.access_token;
        const created = await api().post('/organization/add').set(as('owner')).send({ name: company });
        expect(created.status).toBe(200);
        organizationId = created.body.data.id;
        await enter('owner');
    });

    afterAll(async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = updates;
        await restoreAdminRole();
        const ds = await Database.getInstance();
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: organizationId } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM organization_members WHERE organization_id = ?', [organizationId]);
        await ds.query('DELETE FROM organizations WHERE id = ?', [organizationId]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    /** The codes of the notices [who] got, in order: waits until [expected] are there, then a moment more to see no repeat. */
    const codesOf = async (who: string, expected: number): Promise<string[]> => {
        const read = async () => (await sql('SELECT notification FROM user_notifications WHERE user_receive = ? ORDER BY id', [ids[who]])).map((row: any) => row.notification);
        for (let attempt = 0; attempt < 40 && (await read()).length < expected; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        await new Promise(resolve => setTimeout(resolve, 400));
        return read();
    };
    const exhaustedOf = async (who: string, expected: number) => (await codesOf(who, expected)).filter(code => code === 'CREDITS_EXHAUSTED').length;

    it('who makes the company gets nothing; each change of the access of a member is told to them, and only to them', async () => {
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.member })).status).toBe(200);
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.next, role_code: config.ROLES.ADMIN_ROLE })).status).toBe(200);
        for (const row of await sql('SELECT id, user_id FROM organization_members WHERE organization_id = ?', [organizationId])) {
            for (const who of PEOPLE) if (ids[who] === row.user_id) memberIds[who] = Number(row.id);
        }
        const change = (body: object) => api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('owner')).send(body);
        expect((await change({ status: 'suspended' })).status).toBe(200);
        expect((await change({ status: 'active' })).status).toBe(200);
        expect(await codesOf('member', 3)).toEqual(['ORGANIZATION_ACCESS_ADDED', 'ORGANIZATION_ACCESS_PAUSED', 'ORGANIZATION_ACCESS_BACK']);
        expect(await codesOf('next', 1)).toEqual(['ORGANIZATION_ACCESS_ADDED']);
        expect(await codesOf('owner', 0)).toEqual([]);
        expect(sent.filter(mail => mail.toMail === emailOf('member') && mail.subject === `Your access to ${company} is on pause`)).toHaveLength(1);
    });

    it('credits that ran out are told to who pays, not to the member who was using them, once until credits come in again', async () => {
        const owner = { type: 'organization' as const, id: organizationId, tenantId: organizationId };
        const ask = () => creditService().reserve(owner, 500, 'test', run, ids.member).then(() => 'held', (error: any) => error.code);
        expect(await ask()).toBe('insufficient_credits');
        expect(await ask()).toBe('insufficient_credits');
        expect(await exhaustedOf('owner', 1)).toBe(1);
        const [notice] = await sql('SELECT email_message AS message FROM user_notifications WHERE user_receive = ? AND notification = ?', [ids.owner, 'CREDITS_EXHAUSTED']);
        expect(notice.message).toContain(`${company} does not have enough AI credits: there are 0 left and the last request needed 500.`);

        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        expect((await api().post(`/credits/wallets/organization/${organizationId}/adjust`).set(as('admin')).set('Idempotency-Key', `${run}-adjust`).send({ amount: 100, reason: 'a gift' })).status).toBe(200);
        expect(await ask()).toBe('insufficient_credits');
        expect(await exhaustedOf('owner', 2)).toBe(2);
        expect(await exhaustedOf('member', 0)).toBe(0);
    });

    it('a company handed over is told to its new owner and to the one before', async () => {
        expect((await api().post(`/organization_member/${memberIds.next}/transfer_ownership`).set(as('owner'))).status).toBe(200);
        // They manage the company, so they already had three: added, and the two of the credits
        expect((await codesOf('next', 4)).filter(code => code.startsWith('ORGANIZATION_OWNER'))).toEqual(['ORGANIZATION_OWNER_NOW']);
        expect((await codesOf('owner', 3)).filter(code => code.startsWith('ORGANIZATION_OWNER'))).toEqual(['ORGANIZATION_OWNER_BEFORE']);
        const [told] = await sql('SELECT email_message AS message FROM user_notifications WHERE user_receive = ? AND notification = ?', [ids.next, 'ORGANIZATION_OWNER_NOW']);
        expect(told.message).toContain(`Ana Ejemplo owner handed ${company} over to you.`);
    });

    it('who is taken out is told; who leaves by themselves is not', async () => {
        await enter('next');
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.member }).set(as('next'))).status).toBe(200);
        expect((await codesOf('member', 4)).filter(code => code === 'ORGANIZATION_ACCESS_REMOVED')).toHaveLength(1);
        await enter('owner');
        expect((await api().post('/me/organization/leave').set(as('owner')).send({ organization_id: organizationId })).status).toBe(200);
        expect((await codesOf('owner', 3)).filter(code => code === 'ORGANIZATION_ACCESS_REMOVED')).toHaveLength(0);
    });
});

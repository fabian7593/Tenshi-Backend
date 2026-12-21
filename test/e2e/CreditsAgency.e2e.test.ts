import request from 'supertest';
import { randomUUID } from 'crypto';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { eventBus } from '@TenshiJS/events/EventBus';
import { creditService } from '@TenshiJS/credits/CreditService';
import { organizationOwner } from '@TenshiJS/credits/CreditOwner';
import { creditPayerOf } from '@TenshiJS/credits/CreditPayer';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    The clients of an agency use the credits of the agency (TENANCY.SUB_ACCOUNT_CREDITS "shared", the default): two clients at once never use more
    than there are, the client reads who pays and what it used and none of the numbers of the agency, a refusal says to ask the agency, a failure
    gives the credits back to the agency, and a client that pays for itself, the client of another agency or the setting "own" use their own wallet.
    The action product_description costs 5 credits (POST /examples/credits/product-description). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const COST = 5;
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: the clients of an agency use the credits of the agency', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const names: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    /** The events run in the background: the time they need */
    const settled = () => new Promise(resolve => setTimeout(resolve, 400));

    async function company(name: string, parent: string | null = null, billing: 'parent' | 'each' | null = null): Promise<void> {
        orgs[name] = randomUUID();
        names[name] = `${name} ${run}`;
        await sql("INSERT INTO organizations (id, name, slug, status, created_by, parent_id, billing_mode) VALUES (?, ?, ?, 'active', ?, ?, ?)",
            [orgs[name], names[name], `${name}-${run}`.toLowerCase(), run, parent === null ? null : orgs[parent], billing]);
    }

    /** A person who works in [organization] with [role]. */
    async function person(who: string, organization: string, role: string): Promise<void> {
        const user = await (await Database.getInstance()).getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids[who] = String(user.id);
        await sql("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)", [orgs[organization], ids[who], role, run]);
        tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        const entered = await api().post('/me/organization').set(as(who)).send({ organization_id: orgs[organization] });
        expect(entered.status).toBe(200);
        tokens[who] = entered.body.data.access_token;
    }

    const give = (organization: string, amount: number) => api().post(`/credits/wallets/organization/${orgs[organization]}/adjust`).set(as('root'))
        .set('Idempotency-Key', newKey()).send({ amount, reason: 'credits of the test' });
    /** The action is charged when its answer already left (spendCredits): it waits until nothing is held */
    async function spend(who: string) {
        const res = await api().post('/examples/credits/product-description').set(as(who)).send({ product: 'A mug' });
        for (let attempt = 0; attempt < 50; attempt++) {
            const [held] = await sql("SELECT COUNT(*) AS n FROM credit_reservations r JOIN credit_wallets w ON w.id = r.wallet_id WHERE r.status = 'active' AND w.owner_id IN (?)", [Object.values(orgs)]);
            if (Number(held.n) === 0) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return res;
    }
    const mine = async (who: string) => (await api().get('/me/credits').set(as(who))).body.data;
    const available = async (organization: string) => (await creditService().balanceOf(organizationOwner(orgs[organization]))).available;
    /** Leaves the agency with exactly [amount] credits. */
    async function agencyWith(amount: number): Promise<void> {
        const left = await available('Agency');
        if (left !== amount) expect((await give('Agency', amount - left)).status).toBe(200);
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.TENANCY.SUB_ACCOUNTS = true;
        config.TENANCY.SUB_ACCOUNT_CREDITS = 'shared';
        app = await createApp();
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        await company('Agency');
        await company('Cafe', 'Agency', 'parent');
        await company('Clinic', 'Agency', 'parent');
        await company('Payer', 'Agency', 'each');
        await company('Other');
        await company('Shop', 'Other', 'parent');
        await person('owner', 'Agency', config.TENANCY.OWNER_ROLE);
        await person('team', 'Agency', config.TENANCY.MEMBER_ROLE);
        await person('cafe', 'Cafe', config.ROLES.ADMIN_ROLE);
        await person('clinic', 'Clinic', config.TENANCY.MEMBER_ROLE);
        await person('payer', 'Payer', config.ROLES.ADMIN_ROLE);
        await person('shop', 'Shop', config.ROLES.ADMIN_ROLE);
    });

    afterAll(async () => {
        config.TENANCY.SUB_ACCOUNTS = false;
        config.TENANCY.SUB_ACCOUNT_CREDITS = 'shared';
        await settled();
        const ds = await Database.getInstance();
        const [userIds, orgIds] = [Object.values(ids), Object.values(orgs)];
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In([...orgIds, ...userIds]) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.query('DELETE FROM credit_caps WHERE wallet_id IN (?)', [wallets]);
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['webhook.deliver']]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('a client uses the wallet of its agency; it reads who pays and what it used, and no number of the agency', async () => {
        await agencyWith(100);
        expect((await spend('cafe')).status).toBe(200);
        expect(await available('Agency')).toBe(100 - COST);
        expect(await available('Cafe')).toBe(0);

        const res = await api().get('/me/credits').set(as('cafe'));
        expect(res.body.data).toEqual({
            owner: { type: 'organization', id: orgs.Cafe }, balance: null, reserved: null, available: null, total: null, low: false, expiring_soon: [],
            paid_by_agency: { name: names.Agency, has_credits: true, used_this_month: COST },
        });
        expect(responseProblems(res.body, '/me/credits', 'get')).toEqual([]);
        const history = await api().get('/me/credits/history').set(as('cafe'));
        expect(history.body.data.rows).toEqual([expect.objectContaining({ type: 'consume', amount: -COST, balance_after: null, reserved_after: null, available_after: null, used_by: null })]);
        expect(responseProblems(history.body, '/me/credits/history', 'get')).toEqual([]);
        // The other client saw nothing of it, and the agency reads who used them
        expect((await api().get('/me/credits/history').set(as('clinic'))).body.data.rows).toEqual([]);
        expect((await mine('clinic')).paid_by_agency.used_this_month).toBe(0);
        const agency = await api().get('/me/credits/history').set(as('owner'));
        expect(agency.body.data.rows[0]).toEqual(expect.objectContaining({ type: 'consume', amount: -COST, used_by: { id: orgs.Cafe, name: names.Cafe } }));
        const filtered = await api().get(`/me/credits/history?used_by_organization_id=${orgs.Clinic}`).set(as('owner'));
        expect(filtered.body.data.rows).toEqual([]);
        // Without the holds, only what moved the credits; a filter by type still finds them
        const typesOf = async (query: string) => (await api().get(`/me/credits/history?${query}`).set(as('owner'))).body.data.rows.map((row: { type: string }) => row.type);
        expect(await typesOf('size=50')).toEqual(['consume', 'release', 'reserve', 'adjust']);
        expect(await typesOf('size=50&holds=false')).toEqual(['consume', 'adjust']);
        expect(await typesOf('size=50&holds=false&type=reserve')).toEqual(['reserve']);
    });

    it('the agency reads how much each client used this month, the most first, and only who manages the billing', async () => {
        await agencyWith(100);
        expect((await spend('clinic')).status).toBe(200);
        expect((await spend('clinic')).status).toBe(200);
        expect((await spend('team')).status).toBe(200);
        const res = await api().get('/me/credits/clients').set(as('owner'));
        expect(res.body.data).toEqual({
            month: new Date().toISOString().slice(0, 7), shared: true, total: COST * 4, own: COST,
            clients: [{ id: orgs.Clinic, name: names.Clinic, used: COST * 2 }, { id: orgs.Cafe, name: names.Cafe, used: COST }],
        });
        expect(responseProblems(res.body, '/me/credits/clients', 'get')).toEqual([]);
        expect((await api().get('/me/credits/clients').set(as('team'))).status).toBe(403);
        const client = await api().get('/me/credits/clients').set(as('cafe'));
        expect({ status: client.status, data: client.body.data }).toEqual({ status: 409, data: { reason: 'credits_paid_by_agency', agency: names.Agency } });
    });

    it('two clients and the agency at once never use more than there are, and the ledger proves it', async () => {
        await agencyWith(COST * 3);
        const answers = await Promise.all(['cafe', 'clinic', 'owner', 'cafe', 'clinic', 'team'].map(who => spend(who)));
        expect(answers.map(res => res.status).sort()).toEqual([200, 200, 200, 402, 402, 402]);
        expect(await available('Agency')).toBe(0);
        const wallet = await (await Database.getInstance()).getRepository(CreditWallet).findOneByOrFail({ owner_id: orgs.Agency });
        const [sum] = await sql('SELECT SUM(amount) AS total FROM credit_ledger WHERE wallet_id = ?', [wallet.id]);
        expect({ balance: wallet.balance, reserved: wallet.reserved, ledger: Number(sum.total) }).toEqual({ balance: 0, reserved: 0, ledger: 0 });
    });

    it('without credits the client is told to ask its agency, with none of its numbers; who pays is told once', async () => {
        await agencyWith(0);
        await settled();
        const told: any[] = [];
        eventBus.on('credits.exhausted', event => { told.push(event); }, { name: `test:${run}` });
        await sql('UPDATE credit_wallets SET exhausted_notified_at = NULL WHERE owner_id = ?', [orgs.Agency]);
        const refused = await spend('cafe');
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual({ reason: 'insufficient_credits', action: 'product_description', credits: COST, paid_by_agency: names.Agency });
        expect((await mine('cafe')).paid_by_agency.has_credits).toBe(false);
        await spend('clinic');
        await settled();
        expect(told.filter(event => event.ownerId === orgs.Agency)).toEqual([expect.objectContaining({ organizationId: orgs.Agency })]);
        const notices = await sql("SELECT DISTINCT user_receive AS id FROM user_notifications WHERE user_receive IN (?) AND notification = 'CREDITS_EXHAUSTED'", [Object.values(ids)]);
        expect(notices.map((row: { id: string }) => String(row.id))).toEqual([ids.owner]);
        // The agency itself keeps its own answer: what it has and what it can do
        const own = await spend('owner');
        expect(own.status).toBe(402);
        expect(own.body.data).toEqual(expect.objectContaining({ reason: 'insufficient_credits', available: 0 }));
    });

    it('at 80 % used who pays is told once, and again only after there were enough', async () => {
        const told: any[] = [];
        eventBus.on('credits.low', event => { if (event.ownerId === orgs.Other) told.push(event); }, { name: `test-low:${run}` });
        const mark = async () => (await sql('SELECT low_notified_at FROM credit_wallets WHERE owner_id = ?', [orgs.Other]))[0].low_notified_at;
        // A wallet of its own: the credits of the other tests do not change the percent
        expect((await give('Other', 50)).status).toBe(200);
        for (let index = 0; index < 7; index++) expect((await spend('shop')).status).toBe(200);
        await settled();
        expect({ told: told.length, mark: await mark() }).toEqual({ told: 0, mark: null });
        expect((await spend('shop')).status).toBe(200);
        await settled();
        expect(told).toEqual([expect.objectContaining({ organizationId: orgs.Other, available: 10, total: 50, usedPercent: 80 })]);
        expect((await spend('shop')).status).toBe(200);
        await settled();
        expect(told).toHaveLength(1);
        // Enough again: the next time they are low it is told again
        expect((await give('Other', 1000)).status).toBe(200);
        expect((await spend('shop')).status).toBe(200);
        await settled();
        expect(await mark()).toBeNull();
    });

    it('work that fails gives the credits back to the agency, also when the workspace was handed over meanwhile', async () => {
        await agencyWith(20);
        const payer = await runWithTenant(orgs.Cafe, () => creditPayerOf(ids.cafe));
        expect(payer).toEqual({ owner: organizationOwner(orgs.Agency), usedBy: orgs.Cafe });
        const hold = await creditService().reserve(payer!.owner, 12, 'chat', null, ids.cafe, null, payer!.usedBy);
        expect(await available('Agency')).toBe(8);
        await sql('UPDATE organizations SET transferred_at = NOW() WHERE id = ?', [orgs.Cafe]);
        try {
            // From now on the client pays for itself; what was held goes back where it came from
            expect(await runWithTenant(orgs.Cafe, () => creditPayerOf(ids.cafe))).toEqual({ owner: organizationOwner(orgs.Cafe), usedBy: null });
            await creditService().release(hold.id, 'released');
            expect(await available('Agency')).toBe(20);
            expect(await available('Cafe')).toBe(0);
        } finally {
            await sql('UPDATE organizations SET transferred_at = NULL WHERE id = ?', [orgs.Cafe]);
        }
    });

    it('a client that pays for itself and the client of another agency never touch the credits of this one', async () => {
        await agencyWith(50);
        expect((await spend('payer')).status).toBe(402);
        expect((await give('Payer', 10)).status).toBe(200);
        expect((await spend('payer')).status).toBe(200);
        expect(await mine('payer')).toEqual(expect.objectContaining({ available: 10 - COST, paid_by_agency: null }));
        await spend('shop');
        expect(await available('Agency')).toBe(50);
        expect((await mine('shop')).paid_by_agency.name).toBe(names.Other);
    });

    it('nothing is bought, chosen or capped in the workspace of the client, and the platform cannot give it credits it could not use', async () => {
        const refused = async (res: request.Test) => {
            const answer = await res;
            expect({ status: answer.status, data: answer.body.data }).toEqual({ status: 409, data: { reason: 'credits_paid_by_agency', agency: names.Agency } });
        };
        expect((await api().get('/me/credits/packs').set(as('cafe'))).body.data).toEqual([]);
        await refused(api().post('/me/credits/packs/1/purchase').set(as('cafe')).set('Idempotency-Key', newKey()).send({ provider: 'fake' }));
        await refused(api().get('/me/credits/packs/1/quote').set(as('cafe')));
        await refused(api().get('/me/credits/auto-pay').set(as('cafe')));
        await refused(api().put('/me/credits/auto-pay').set(as('cafe')).send({ mode: 'top_up', pack_id: 1, threshold: 10, max_per_month: 3 }));
        await refused(api().delete('/me/credits/auto-pay').set(as('cafe')));
        await refused(api().post('/me/credits/auto-pay/retry').set(as('cafe')));
        await refused(api().put('/me/credits/caps').set(as('cafe')).send({ scope: 'wallet', monthly_credits: 10 }));
        const caps = await api().get('/me/credits/caps').set(as('cafe'));
        expect(caps.body.data).toEqual(expect.objectContaining({ wallet: null, roles: null, people: null, paid_by_agency: names.Agency }));
        await refused(give('Cafe', 10));
        const wallet = await api().get(`/credits/wallets/organization/${orgs.Cafe}`).set(as('root'));
        expect(wallet.body.data).toEqual(expect.objectContaining({ available: 0, paid_by: { id: orgs.Agency, name: names.Agency } }));
    });

    it('the monthly cap of the agency counts its clients, and refuses them without its numbers', async () => {
        await agencyWith(100);
        const wallet = await (await Database.getInstance()).getRepository(CreditWallet).findOneByOrFail({ owner_id: orgs.Agency });
        const [used] = await sql("SELECT COALESCE(SUM(consumed), 0) AS used FROM credit_reservations WHERE wallet_id = ? AND status = 'settled'", [wallet.id]);
        expect((await api().put('/me/credits/caps').set(as('owner')).send({ scope: 'wallet', monthly_credits: Number(used.used) + COST })).status).toBe(200);
        expect((await spend('cafe')).status).toBe(200);
        const refused = await spend('clinic');
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual({ reason: 'insufficient_credits', action: 'product_description', credits: COST, paid_by_agency: names.Agency });
        expect((await spend('owner')).body.data.reason).toBe('credit_cap');
        expect((await api().put('/me/credits/caps').set(as('owner')).send({ scope: 'wallet', monthly_credits: null })).status).toBe(200);
    });

    it('with "own" each client has its own wallet, as before', async () => {
        await agencyWith(100);
        config.TENANCY.SUB_ACCOUNT_CREDITS = 'own';
        try {
            expect((await spend('cafe')).body.data).toEqual(expect.objectContaining({ reason: 'insufficient_credits', available: 0 }));
            expect((await give('Cafe', 10)).status).toBe(200);
            expect((await spend('cafe')).status).toBe(200);
            expect(await mine('cafe')).toEqual(expect.objectContaining({ available: 10 - COST, paid_by_agency: null }));
            expect(await available('Agency')).toBe(100);
        } finally {
            config.TENANCY.SUB_ACCOUNT_CREDITS = 'shared';
        }
    });
});

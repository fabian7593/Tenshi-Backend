import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { BillingMoveSummary, moveBillingOwners } from '@TenshiJS/tenancy/BillingOwnerMove';
import { User } from '@TenshiJS/entity/User';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    against MariaDB: the billing records follow the owner when the project moves between single and multi-tenant
    (tenshi/tenancy/BillingOwnerMove.ts): a user's subscription, usage counter, free trial and credit wallet (with its
    ledger) go to the organization the user owns, and back. A case with no clear answer is left as it is and listed.
    Everything runs inside one transaction that is rolled back at the end: the test leaves nothing in the database.
*/

const config = ConfigManager.getInstance().getConfig();
// Its tables are used below: without this the test only passed when another one had made them before
config.MODULES.credits = true;
const OWNER = config.TENANCY.OWNER_ROLE;
const run = newRunId();

class Rollback extends Error {}

describeWithDb('integration: billing records follow the owner between single and multi-tenant', () => {
    let ds: DataSource;

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        await Database.closeConnection();
    });

    /** Runs [work] in a transaction and always rolls it back. */
    async function rolledBack(work: (manager: EntityManager) => Promise<void>): Promise<void> {
        await expect(ds.transaction(async manager => { await work(manager); throw new Rollback(); })).rejects.toBeInstanceOf(Rollback);
    }

    async function user(manager: EntityManager, who: string): Promise<string> {
        const saved = await manager.getRepository(User).save(Object.assign(new User(), {
            email: `${run}-${who}@example.com`, first_name: 'Ana', last_name: `Billing ${who}`, password: await hashPassword('Valid#Pass1'),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        return String(saved.id);
    }

    /** An organization with its active owners. */
    async function organization(manager: EntityManager, ...owners: string[]): Promise<string> {
        const id = randomUUID();
        await manager.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', NULL)", [id, `${run} ${id.slice(0, 8)}`]);
        for (const owner of owners) {
            await manager.query("INSERT INTO organization_members (organization_id, user_id, role_code, status) VALUES (?, ?, ?, 'active')", [id, owner, OWNER]);
        }
        return id;
    }

    const subscription = (manager: EntityManager, owner: string, payer: string, tenant: string | null = null) => manager.query(
        "INSERT INTO subscriptions (user_id, plan_code, status, current_owner, tenant_id, current_period_start, current_period_end) " +
        "VALUES (?, 'pro', 'active', ?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 30 DAY))", [payer, owner, tenant]);
    const usage = (manager: EntityManager, owner: string, period = '2026-12') => manager.query(
        "INSERT INTO usage_counters (owner_id, metric, period_key, count) VALUES (?, 'requests', ?, 3)", [owner, period]);
    const trial = (manager: EntityManager, owner: string, payer: string) => manager.query(
        "INSERT INTO billing_trials (owner_id, owner_account_id, user_id, plan_code, ends_at) VALUES (?, ?, ?, 'pro', DATE_ADD(NOW(), INTERVAL 7 DAY))",
        [owner, payer, payer]);
    async function wallet(manager: EntityManager, type: 'user' | 'organization', owner: string): Promise<number> {
        const result = await manager.query("INSERT INTO credit_wallets (owner_type, owner_id, balance) VALUES (?, ?, 50)", [type, owner]);
        await manager.query(
            "INSERT INTO credit_ledger (wallet_id, type, amount, balance_after, reserved_after, reason, idempotency_key) VALUES (?, 'grant', 50, 50, 0, 'test', ?)",
            [result.insertId, `${run}-${randomUUID()}`]);
        return Number(result.insertId);
    }

    const one = async (manager: EntityManager, sql: string, params: unknown[]) => (await manager.query(sql, params))[0];
    const reasonOf = (summary: BillingMoveSummary, owner: string) => summary.skipped.find(item => item.ownerId === owner)?.reason ?? null;
    const movedOf = (summary: BillingMoveSummary, owner: string) => summary.moved.find(item => item.from === owner) ?? null;

    it('to-multi: what a user owns goes to the organization the user owns; the unclear cases stay and are listed; it can run again', async () => {
        await rolledBack(async manager => {
            const owner = await user(manager, 'owner');
            const two = await user(manager, 'two');
            const plain = await user(manager, 'plain');
            const clash = await user(manager, 'clash');
            const shared = await user(manager, 'shared');
            const partner = await user(manager, 'partner');
            const orgOwner = await organization(manager, owner);
            const orgTwoA = await organization(manager, two);
            await organization(manager, two);
            const orgClash = await organization(manager, clash);
            await organization(manager, shared, partner);

            // The user that owns one organization: every kind of record
            await subscription(manager, owner, owner);
            await usage(manager, owner);
            await trial(manager, owner, owner);
            const walletId = await wallet(manager, 'user', owner);
            // Cases without a clear answer
            await subscription(manager, two, two);
            await subscription(manager, plain, plain);
            await subscription(manager, clash, clash);
            await subscription(manager, orgClash, clash, orgClash);
            await wallet(manager, 'user', shared);

            const summary = await moveBillingOwners(manager, 'to-organization', OWNER);

            expect(movedOf(summary, owner)).toEqual({ from: owner, to: orgOwner, rows: expect.objectContaining({ subscriptions: 1, usage_counters: 1, billing_trials: 1, credit_wallets: 1, credit_ledger: 1 }) });
            expect(await one(manager, 'SELECT current_owner, tenant_id, user_id FROM subscriptions WHERE current_owner = ?', [orgOwner]))
                .toEqual({ current_owner: orgOwner, tenant_id: orgOwner, user_id: owner });
            expect(await one(manager, 'SELECT tenant_id FROM usage_counters WHERE owner_id = ?', [orgOwner])).toEqual({ tenant_id: orgOwner });
            expect(await one(manager, 'SELECT owner_account_id, tenant_id FROM billing_trials WHERE owner_id = ?', [orgOwner])).toEqual({ owner_account_id: owner, tenant_id: orgOwner });
            expect(await one(manager, 'SELECT owner_type, owner_id, tenant_id FROM credit_wallets WHERE id = ?', [walletId]))
                .toEqual({ owner_type: 'organization', owner_id: orgOwner, tenant_id: orgOwner });
            expect(await one(manager, 'SELECT tenant_id FROM credit_ledger WHERE wallet_id = ?', [walletId])).toEqual({ tenant_id: orgOwner });
            // Nothing of the user is left under the user
            expect(await manager.query('SELECT 1 FROM subscriptions WHERE current_owner = ?', [owner])).toEqual([]);

            expect(reasonOf(summary, two)).toMatch(/owns 2 organizations/);
            expect(reasonOf(summary, plain)).toMatch(/owns no organization/);
            expect(reasonOf(summary, clash)).toMatch(/current subscription/);
            expect(reasonOf(summary, shared)).toMatch(/has 2 owners/);
            // The skipped ones keep everything where it was
            for (const skipped of [two, plain, clash]) {
                expect((await manager.query('SELECT 1 FROM subscriptions WHERE current_owner = ?', [skipped])).length).toBe(1);
            }
            expect((await one(manager, "SELECT owner_type, owner_id FROM credit_wallets WHERE owner_id = ?", [shared]))).toEqual({ owner_type: 'user', owner_id: shared });
            expect(await manager.query('SELECT 1 FROM subscriptions WHERE current_owner = ?', [orgTwoA])).toEqual([]);

            // Again: nothing more to move, the same owners are listed
            const again = await moveBillingOwners(manager, 'to-organization', OWNER);
            expect(movedOf(again, owner)).toBeNull();
            expect(reasonOf(again, two)).toMatch(/owns 2 organizations/);
            expect((await manager.query('SELECT 1 FROM subscriptions WHERE current_owner = ?', [orgOwner])).length).toBe(1);
        });
    });

    it('to-multi: two usage counters of the same period are not merged', async () => {
        await rolledBack(async manager => {
            const owner = await user(manager, 'counter');
            const org = await organization(manager, owner);
            await usage(manager, owner, '2026-12');
            await usage(manager, org, '2026-12');
            const summary = await moveBillingOwners(manager, 'to-organization', OWNER);
            expect(reasonOf(summary, owner)).toMatch(/usage counter/);
            expect((await manager.query('SELECT 1 FROM usage_counters WHERE owner_id = ?', [owner])).length).toBe(1);
        });
    });

    it('to-single: the records of an organization go back to its only owner (no tenant); an organization with several owners stays', async () => {
        await rolledBack(async manager => {
            const owner = await user(manager, 'back');
            const other = await user(manager, 'other');
            const helper = await user(manager, 'helper');
            const org = await organization(manager, owner);
            const twoOwners = await organization(manager, other, helper);
            await subscription(manager, org, owner, org);
            // A past subscription of the organization (it follows the organization by tenant_id only)
            await manager.query(
                "INSERT INTO subscriptions (user_id, plan_code, status, current_owner, tenant_id, current_period_start, current_period_end) " +
                "VALUES (?, 'pro', 'canceled', NULL, ?, NOW(), NOW())", [owner, org]);
            const walletId = await wallet(manager, 'organization', org);
            await subscription(manager, twoOwners, other, twoOwners);

            const summary = await moveBillingOwners(manager, 'to-user', OWNER);

            expect(movedOf(summary, org)).toEqual({ from: org, to: owner, rows: expect.objectContaining({ subscriptions: 2, credit_wallets: 1, credit_ledger: 1 }) });
            expect(await manager.query('SELECT current_owner, tenant_id FROM subscriptions WHERE user_id = ? ORDER BY id', [owner]))
                .toEqual([{ current_owner: owner, tenant_id: null }, { current_owner: null, tenant_id: null }]);
            expect(await one(manager, 'SELECT owner_type, owner_id, tenant_id FROM credit_wallets WHERE id = ?', [walletId]))
                .toEqual({ owner_type: 'user', owner_id: owner, tenant_id: null });
            expect(reasonOf(summary, twoOwners)).toMatch(/has 2 owners/);
            expect((await manager.query('SELECT 1 FROM subscriptions WHERE current_owner = ?', [twoOwners])).length).toBe(1);

            // Again: nothing more to move
            expect(movedOf(await moveBillingOwners(manager, 'to-user', OWNER), org)).toBeNull();
        });
    });

    it('to-multi and back: the same records end where they started', async () => {
        await rolledBack(async manager => {
            const owner = await user(manager, 'round');
            const org = await organization(manager, owner);
            await subscription(manager, owner, owner);
            await usage(manager, owner);
            await moveBillingOwners(manager, 'to-organization', OWNER);
            expect(await manager.query('SELECT 1 FROM usage_counters WHERE owner_id = ?', [org])).toHaveLength(1);
            await moveBillingOwners(manager, 'to-user', OWNER);
            expect(await manager.query('SELECT current_owner, tenant_id FROM subscriptions WHERE user_id = ?', [owner])).toEqual([{ current_owner: owner, tenant_id: null }]);
            expect(await manager.query('SELECT tenant_id FROM usage_counters WHERE owner_id = ?', [owner])).toEqual([{ tenant_id: null }]);
        });
    });
});

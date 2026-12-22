import { randomUUID } from 'crypto';
import { DataSource, In } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { defaultPlanCode } from '@TenshiJS/billing/Plans';
import { CreditLedgerEntry, CreditLot, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditService } from '@TenshiJS/credits/CreditService';
import { FreePlanCredits, freeMonthOf } from '@TenshiJS/credits/FreePlanCredits';
import { organizationOwner } from '@TenshiJS/credits/CreditOwner';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The credits of the plan everybody starts with, against MariaDB: once a month counted from the day the company was created, never twice (two
    servers at once), nothing piles up, nothing in a month a paid plan already gave some, nothing for a client its agency pays for. It only removes
    the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();
const DAY = 86_400_000;

describe('the month of the free plan', () => {
    const month = (created: string, now: string) => {
        const { from, to } = freeMonthOf(new Date(created), new Date(now));
        return [from.toISOString().slice(0, 10), to.toISOString().slice(0, 10)];
    };

    it('is counted from the day the owner was created', () => {
        expect(month('2026-11-03T10:00:00Z', '2026-11-03T10:00:00Z')).toEqual(['2026-11-03', '2026-12-03']);
        expect(month('2026-11-03T10:00:00Z', '2026-12-03T09:59:59Z')).toEqual(['2026-11-03', '2026-12-03']);
        expect(month('2026-11-03T10:00:00Z', '2026-12-03T10:00:00Z')).toEqual(['2026-12-03', '2027-01-03']);
        expect(month('2024-02-29T00:00:00Z', '2026-12-21T00:00:00Z')).toEqual(['2026-11-29', '2026-12-29']);
    });

    it('a day the month does not have is its last one, and the months never leave a hole', () => {
        expect(month('2026-01-31T00:00:00Z', '2026-02-28T00:00:00Z')).toEqual(['2026-02-28', '2026-03-31']);
        expect(month('2026-01-31T00:00:00Z', '2026-03-30T00:00:00Z')).toEqual(['2026-02-28', '2026-03-31']);
    });
});

describeWithDb('the credits of the free plan in MariaDB', () => {
    let ds: DataSource;
    let credits: CreditService;
    let free: FreePlanCredits;
    let planId = 0;
    let before = 0;
    const orgs: string[] = [];
    const original = config.TENANCY.SUB_ACCOUNTS;

    async function company(createdDaysAgo: number, extra: { parent?: string; status?: string } = {}): Promise<string> {
        const id = randomUUID();
        await ds.query('INSERT INTO organizations (id, name, slug, status, created_by, parent_id, billing_mode, created_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [id, `Free ${id.slice(0, 6)}`, `free-${id.slice(0, 30)}`, extra.status ?? 'active', run, extra.parent ?? null, extra.parent ? 'parent' : null, new Date(Date.now() - createdDaysAgo * DAY)]);
        orgs.push(id);
        return id;
    }
    const setFree = async (amount: number) => {
        await ds.query("DELETE FROM plan_credits WHERE plan_id = ? AND credit_type = 'ai'", [planId]);
        if (amount > 0) await ds.query("INSERT INTO plan_credits (plan_id, credit_type, credits) VALUES (?, 'ai', ?)", [planId, amount]);
        getPlanCatalog().invalidate();
    };
    const available = async (id: string, now = new Date()) => (await credits.balanceOf(organizationOwner(id), now)).available;

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
        setTenancyModeForTests('multi');
        config.TENANCY.SUB_ACCOUNTS = true;
        credits = new CreditService();
        free = new FreePlanCredits(credits);
        planId = Number((await ds.query('SELECT id FROM plans WHERE code = ?', [await defaultPlanCode()]))[0].id);
        const [row] = await ds.query("SELECT credits FROM plan_credits WHERE plan_id = ? AND credit_type = 'ai'", [planId]);
        before = Number(row?.credits ?? 0);
        await setFree(50);
    });

    afterAll(async () => {
        await setFree(before);
        const ids = orgs.length > 0 ? orgs : [''];
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(ids) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [ids]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [ids]);
        config.TENANCY.SUB_ACCOUNTS = original;
        setTenancyModeForTests(null);
        await Database.closeConnection();
    });

    it('gives them once a month, also with two servers at once, and what is left is lost with the month', async () => {
        const id = await company(10);
        expect((await Promise.all([free.grantNow(id), free.grantNow(id)])).sort()).toEqual([false, true]);
        expect(await free.grantNow(id)).toBe(false);
        expect(await available(id)).toBe(50);
        const wallet = await ds.getRepository(CreditWallet).findOneByOrFail({ owner_id: id });
        const rows = await ds.getRepository(CreditLedgerEntry).find({ where: { wallet_id: wallet.id } });
        expect(rows).toEqual([expect.objectContaining({ type: 'grant', amount: 50, reference: expect.stringMatching(/^free:\d{4}-\d\d-\d\d$/) })]);

        // A month and a half later: the first ones expire (nothing piles up, also with the rollover on) and the ones of that month come, only once
        const later = new Date(Date.now() + 45 * DAY);
        config.CREDITS.ROLLOVER = true;
        try {
            await credits.runMaintenance(later);
            expect(await free.grantNow(id, later)).toBe(false);
            expect(await available(id, later)).toBe(50);
        } finally {
            config.CREDITS.ROLLOVER = false;
        }
        const types = (await ds.getRepository(CreditLedgerEntry).find({ where: { wallet_id: wallet.id }, order: { id: 'ASC' } })).map(row => `${row.type} ${row.amount}`);
        expect(types.sort()).toEqual(['expire -50', 'grant 50', 'grant 50']);
    });

    it('everybody whose month started gets them, and only them', async () => {
        const [first, suspended, agency] = [await company(3), await company(3, { status: 'suspended' }), await company(400)];
        const client = await company(3, { parent: agency });
        const paying = await company(3);
        await ds.query("INSERT INTO subscriptions (user_id, tenant_id, current_owner, plan_code, price_id, status, current_period_start, current_period_end) VALUES (?, ?, ?, 'pro', NULL, 'active', NOW(), DATE_ADD(NOW(), INTERVAL 30 DAY))",
            [`${run}-user`, paying, paying]);
        await free.grantDue();
        const all = [first, suspended, agency, client, paying];
        expect(await Promise.all(all.map(id => available(id)))).toEqual([50, 0, 50, 0, 0]);
        await free.grantDue();
        expect(await Promise.all(all.map(id => available(id)))).toEqual([50, 0, 50, 0, 0]);
    });

    it('a month a paid plan already gave credits gives no free ones; the next month does', async () => {
        const id = await company(40);
        const now = new Date();
        const month = freeMonthOf(new Date(now.getTime() - 40 * DAY), now);
        await credits.grant(organizationOwner(id), { type: 'grant', credits: 1000, reason: 'plan pro', reference: 'period:1', key: `${run}-${id}-pro`,
                                                     expiresAt: new Date(month.to.getTime() - 1000), paymentId: null, createdBy: null });
        expect(await free.grantNow(id)).toBe(false);
        expect(await available(id)).toBe(1000);
        expect(await free.grantNow(id, new Date(month.to.getTime() + 60_000))).toBe(true);
    });

    it('a plan with no credits gives none, and turning them on gives the month that runs', async () => {
        const id = await company(5);
        await setFree(0);
        expect(await free.grantNow(id)).toBe(false);
        expect(await credits.repository.findWallet(organizationOwner(id))).toBeNull();
        await setFree(20);
        expect(await free.grantNow(id)).toBe(true);
        expect(await available(id)).toBe(20);
        await setFree(50);
    });
});

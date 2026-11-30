import { In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { PlanFeature } from '@TenshiJS/entity/PlanFeature';
import { PlanCredit } from '@TenshiJS/entity/PlanCredit';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { seedPlans } from '@TenshiJS/billing/PlanSeeder';
import { getPlan, limitOf } from '@TenshiJS/billing/Plans';
import { systemContext } from '@TenshiJS/events/EventContext';
import { PlanAdminService } from '@TenshiJS/builtin/billing/services/PlanAdminService';
import { parsePlanBody, parsePriceBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    The plans in the database. An old PLANS.CATALOG of the configuration is imported once
    (idempotent: the second start adds nothing), and the admin rules: a used price is never edited
    (archive it; a new one lives beside it), a used plan is never deleted.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const code = (name: string) => `${name}-${run}`;

describeWithDb('Plans in the database (one-time import of PLANS.CATALOG, admin rules)', () => {
    const admin = new PlanAdminService();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const ids = (await ds.getRepository(Plan).find({ where: { code: Like(`%-${run}`) } })).map(plan => plan.id);
        if (ids.length > 0) {
            await deleteBillingRecordsOf(ds, `${run}-%`);
            await ds.getRepository(Subscription).delete({ plan_code: Like(`%-${run}`) });
            for (const entity of [PlanLimit, PlanFeature, PlanCredit, PlanPrice]) await ds.getRepository(entity).delete({ plan_id: In(ids) });
            await ds.getRepository(Plan).delete({ id: In(ids) });
        }
        getPlanCatalog().invalidate();
        warn.mockRestore();
        await Database.closeConnection();
    });

    it('imports an old PLANS.CATALOG once (the second start adds nothing) and warns that it is obsolete', async () => {
        const ds = await Database.getInstance();
        const raw = { PLANS: { DEFAULT_PLAN: code('basic'), CATALOG: {
            [code('basic')]: { NAME: 'Basic', PRICE: 0, LIMITS: { reports_per_day: 3 } },
            [code('gold')]: { NAME: 'Gold', PRICE: 1999, CURRENCY: 'usd', INTERVAL: 'year', TRIAL_DAYS: 14, FEATURES: ['exports', 'exports'],
                              LIMITS: { reports_per_day: 100 }, PROVIDER_PRICE_IDS: { stripe: 'price_gold', paypal: '' }, PUBLIC: false },
            [code('Broken Plan')]: { PRICE: 9.99 },
        } } };
        const first = await seedPlans(ds, raw);
        expect(first.imported).toEqual([code('basic'), code('gold')]);
        expect(first.legacyKeys).toBe(true);
        expect(first.problems.length).toBeGreaterThanOrEqual(2);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('PLANS.CATALOG and PLANS.DEFAULT_PLAN are obsolete'));

        const gold = await getPlan(code('gold'));
        expect(gold).toEqual(expect.objectContaining({ name: 'Gold', isPublic: false, features: ['exports'], limits: { reports_per_day: 100 } }));
        expect(gold!.prices).toEqual([expect.objectContaining({ type: 'recurring', amount: 1999, currency: 'USD', interval: 'year', intervalCount: 1,
                                                                trialDays: 14, providerPriceIds: { STRIPE: 'price_gold' } })]);
        expect((await getPlan(code('basic')))!.prices).toEqual([]);
        expect(await limitOf(code('basic'), 'reports_per_day')).toBe(3);

        // The second start (and a third) imports nothing and changes nothing, also after an admin edited a plan
        await admin.updatePlan(gold!.id, parsePlanBody({ name: 'Gold edited' }, false), systemContext());
        const second = await seedPlans(ds, raw);
        expect(second.imported).toEqual([]);
        expect(await ds.getRepository(Plan).count({ where: { code: Like(`%-${run}`) } })).toBe(2);
        expect((await getPlan(code('gold')))!.name).toBe('Gold edited');
        // Without the old keys there is no warning and, with plans in the table, no sample is added
        warn.mockClear();
        expect(await seedPlans(ds, {})).toEqual({ imported: [], sample: [], problems: [], legacyKeys: false });
        expect(warn).not.toHaveBeenCalled();
    });

    it('a used price is never edited: archive it and create a new one beside it; a used plan is never deleted', async () => {
        const ds = await Database.getInstance();
        const planId = await admin.createPlan(parsePlanBody({ code: code('team'), name: 'Team', limits: { seats: 5 }, features: ['sso'], credits: { ai: 500 } }, true), systemContext());
        const priceId = await admin.createPrice(parsePriceBody({ plan_id: planId, amount: 1500, currency: 'USD', interval: 'month', interval_count: 3 }, true), systemContext());
        // Not used yet: it can be edited
        await admin.updatePrice(priceId, parsePriceBody({ amount: 1600, currency: 'USD', interval: 'month', interval_count: 3 }, false), systemContext());
        expect((await ds.getRepository(PlanPrice).findOneByOrFail({ id: priceId })).amount).toBe(1600);

        // A subscription uses it
        const now = new Date();
        await ds.getRepository(Subscription).save(Object.assign(new Subscription(), {
            user_id: `${run}-user`, plan_code: code('team'), price_id: priceId, status: 'active', current_owner: `${run}-user`,
            current_period_start: now, current_period_end: now, cancel_at_period_end: false, created_date: now, updated_date: now,
        }));
        await expect(admin.updatePrice(priceId, parsePriceBody({ amount: 1, currency: 'USD', interval: 'month' }, false), systemContext()))
            .rejects.toMatchObject({ code: 'in_use', message: expect.stringContaining('archive it') });
        await expect(admin.deletePrice(priceId, systemContext())).rejects.toMatchObject({ code: 'in_use' });
        await expect(admin.deletePlan(planId, systemContext())).rejects.toMatchObject({ code: 'in_use' });

        // Archive it and create the new price: both live side by side, only the new one is sold
        await admin.archivePrice(priceId, systemContext());
        await expect(admin.archivePrice(priceId, systemContext())).rejects.toMatchObject({ code: 'invalid' });
        const newPrice = await admin.createPrice(parsePriceBody({ plan_id: planId, amount: 1800, currency: 'USD', interval: 'month', interval_count: 3 }, true), systemContext());
        const team = await getPlan(code('team'));
        expect(team!.prices.map(price => [price.id, price.status])).toEqual([[priceId, 'archived'], [newPrice, 'active']]);
        expect(team).toEqual(expect.objectContaining({ limits: { seats: 5 }, features: ['sso'], credits: { ai: 500 } }));

        // The sets are replaced (a removed limit no longer counts; one that comes back is used again)
        await admin.updatePlan(planId, parsePlanBody({ limits: { projects: 2 }, features: [], credits: {} }, false), systemContext());
        expect(await getPlan(code('team'))).toEqual(expect.objectContaining({ limits: { projects: 2 }, features: [], credits: {} }));
        await admin.updatePlan(planId, parsePlanBody({ limits: { seats: 9, projects: 2 } }, false), systemContext());
        expect((await getPlan(code('team')))!.limits).toEqual({ seats: 9, projects: 2 });

        // An unused price and an unused plan are deleted (is_deleted); the code cannot be taken again
        const spare = await admin.createPrice(parsePriceBody({ plan_id: planId, type: 'lifetime', amount: 9900, currency: 'USD' }, true), systemContext());
        await admin.deletePrice(spare, systemContext());
        expect((await getPlan(code('team')))!.prices.map(price => price.id)).not.toContain(spare);
        const unused = await admin.createPlan(parsePlanBody({ code: code('unused'), name: 'Unused' }, true), systemContext());
        await admin.deletePlan(unused, systemContext());
        expect(await getPlan(code('unused'))).toBeNull();
        await expect(admin.createPlan(parsePlanBody({ code: code('unused'), name: 'Again' }, true), systemContext())).rejects.toMatchObject({ code: 'code_taken' });
        await admin.archivePlan(planId, systemContext());
        await expect(admin.createPrice(parsePriceBody({ plan_id: planId, amount: 1, currency: 'USD', interval: 'day' }, true), systemContext()))
            .rejects.toMatchObject({ code: 'invalid' });
        await expect(admin.updatePlan(999999999, parsePlanBody({ name: 'x' }, false), systemContext())).rejects.toMatchObject({ code: 'not_found' });
    });
});

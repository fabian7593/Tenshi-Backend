import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { CreditActionPrice } from '@TenshiJS/entity/CreditActionPrice';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { creditActionPrices } from '@TenshiJS/credits/CreditActions';
import { PlanFileError, applyPlanFile, exportPlanFile, parsePlansCommand, runPlansCommand } from '@TenshiJS/billing/PlanFile';
import { PlanAdminService } from '@TenshiJS/builtin/billing/services/PlanAdminService';
import { PlanFileService } from '@TenshiJS/builtin/billing/services/PlanFileService';
import { CouponFileService } from '@TenshiJS/builtin/billing/services/CouponFileService';
import { CreditFileService } from '@TenshiJS/builtin/credits/services/CreditFileService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    npm run tenshi plans apply and plans export against the database: a file creates plans, prices, coupons, packs and the price of an
    action, and the API sells them; the second run changes nothing; what a person pays is never edited nor deleted (archived, with a new
    price); the translations are merged and a language that is off is kept; a file with one mistake writes nothing; and the export of the
    database, applied again, changes nothing. It only removes the rows it created, and puts back the action it edited.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const languages = [...config.PREFERENCES.LANGUAGES];
const STARTER = `starter-${run}`;
const TEAM = `team-${run}`;
const COUPON = `C${run.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`.slice(0, 40);
const PACK = `Pack ${run}`;

/** The file of most tests: two plans with every kind of price, a coupon, and the packs the database has plus one. */
const planFile = () => ({
    plans: [
        {
            code: STARTER, name: 'Starter', description: 'For one person', translations: { es: { name: 'Inicial' }, ja: { name: 'スターター' } },
            sort_order: 700, limits: { exports_per_month: 20 }, features: ['branding'], credits: { ai: 100 },
            prices: [{ amount: 900, currency: 'USD', interval: 'month', trial_days: 14 }, { amount: 9000, currency: 'USD', interval: 'year' }],
        },
        {
            code: TEAM, name: 'Team', is_public: false, sort_order: 701, limits: { exports_per_month: 200 },
            prices: [{ type: 'lifetime', amount: 19900, currency: 'USD' }, { type: 'prepaid', amount: 2500, currency: 'USD', interval: 'month', period_count: 3 }],
        },
    ] as any[],
    coupons: [{ code: COUPON, name: 'Launch', discount_type: 'percent', percent_off: 20, duration: 'repeating', duration_periods: 3, applies_to_plans: [STARTER] }] as any[],
});

describeWithDb('e2e: plans apply and plans export', () => {
    let app: Express;
    let originalAction: CreditActionPrice;
    let otherPacks: any[];
    const parts = [new PlanFileService(), new CouponFileService(), new CreditFileService()];
    const apply = (file: Record<string, unknown>, dryRun = false) => applyPlanFile(file, parts, { dryRun });
    const refused = async (file: Record<string, unknown>): Promise<string> => {
        try { await apply(file); } catch (error) {
            expect(error).toBeInstanceOf(PlanFileError);
            return (error as PlanFileError).message;
        }
        throw new Error('it was not refused');
    };
    const ds = () => Database.getInstance();
    const plan = async (code: string) => (await ds()).getRepository(Plan).findOneByOrFail({ code });
    const prices = async (code: string) => (await ds()).getRepository(PlanPrice).find({ where: { plan_id: (await plan(code)).id }, order: { id: 'ASC' } });
    const subscriptions: number[] = [];
    const subscribe = async (code: string, priceId: number) => {
        const saved = await (await ds()).getRepository(Subscription).save(Object.assign(new Subscription(), {
            user_id: `${run}-${subscriptions.length}`, plan_code: code, price_id: priceId, status: 'active', provider: 'manual',
            current_period_start: new Date(), current_period_end: new Date(Date.now() + 30 * 86_400_000),
        }));
        subscriptions.push(saved.id);
    };

    beforeAll(async () => {
        app = await createApp();
        originalAction = await (await ds()).getRepository(CreditActionPrice).findOneByOrFail({ code: 'product_description' });
        otherPacks = (await exportPlanFile(parts)).credit_packs as any[];
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        config.PREFERENCES.LANGUAGES = languages;
        const source = await ds();
        const ids = (await source.getRepository(Plan).find({ where: { code: In([STARTER, TEAM, `half-${run}`]) } })).map(item => item.id);
        if (subscriptions.length > 0) await source.getRepository(Subscription).delete({ id: In(subscriptions) });
        if (ids.length > 0) {
            await source.getRepository(PlanLimit).delete({ plan_id: In(ids) });
            await source.query('DELETE FROM plan_features WHERE plan_id IN (?)', [ids]);
            await source.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [ids]);
            await source.getRepository(PlanPrice).delete({ plan_id: In(ids) });
            await source.getRepository(Plan).delete({ id: In(ids) });
        }
        await source.getRepository(Coupon).delete({ code: COUPON });
        await source.getRepository(CreditPack).delete({ name: PACK });
        if (originalAction) {
            await source.getRepository(CreditActionPrice).update({ id: originalAction.id }, { credits: originalAction.credits, name: originalAction.name, description: originalAction.description, is_active: originalAction.is_active });
            await creditActionPrices().invalidate();
        }
        await source.getRepository(AuditLog).delete({ action: In(['plan.created', 'plan.updated', 'plan.archived', 'plan_price.created', 'plan_price.updated', 'plan_price.archived',
            'coupon.created', 'coupon.updated', 'coupon.archived', 'credit_pack.created', 'credit_pack.updated', 'credit_action_price.updated']), created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
    });

    it('--dry-run says what would change and writes nothing', async () => {
        const result = await apply(planFile(), true);
        expect(result).toMatchObject({ changes: 7, written: false });
        expect(result.lines).toEqual(expect.arrayContaining([
            `  + plan ${STARTER}: "Starter", exports_per_month 20, features branding, 100 ai credits`,
            `  + price of ${STARTER}: 9.00 USD every month, 14 days of trial`,
            `  + price of ${TEAM}: 199.00 USD once`,
            `  + price of ${TEAM}: 25.00 USD for 3 x month`,
            `  + coupon ${COUPON}: 20% off on 3 charges`,
        ]));
        expect(await (await ds()).getRepository(Plan).countBy({ code: In([STARTER, TEAM]) })).toBe(0);
    });

    it('creates everything, the API sells it in the language of each person, and the audit has it', async () => {
        const file = { ...planFile(), credit_packs: [...otherPacks, { name: PACK, credits: 777, price: 1234, currency: 'USD', translations: { es: { name: 'Paquete' } } }], credit_actions: [{ code: 'product_description', credits: 8 }] };
        const result = await apply(file);
        expect(result.written).toBe(true);
        expect(result.lines.join('\n')).toContain(`+ pack "${PACK}": 777 credits for 12.34 USD`);
        const shown = (language: string) => request(app).get('/plans').set('x-api-key', config.SERVER.SECRET_API_KEY).set('Accept-Language', language)
            .then(answer => answer.body.data.plans.find((item: any) => item.code === STARTER));
        expect(await shown('es')).toMatchObject({ name: 'Inicial', description: 'For one person', price: 900, trial_days: 14, features: ['branding'], credits: [{ type: 'ai', credits: 100 }] });
        expect(await shown('en')).toMatchObject({ name: 'Starter', limits: [expect.objectContaining({ metric: 'exports_per_month', limit: 20 })] });
        expect((await (await ds()).getRepository(CreditActionPrice).findOneByOrFail({ code: 'product_description' })).credits).toBe(8);
        const audited = await (await ds()).getRepository(AuditLog).find({ where: { action: 'plan.created', created_date: MoreThanOrEqual(startedAt) } });
        expect(audited.filter(row => JSON.stringify(row).includes(STARTER))).toHaveLength(1);
    });

    it('the second run changes nothing, and neither does the export of the database', async () => {
        expect(await apply(planFile())).toMatchObject({ changes: 0, written: false });
        const exported = await exportPlanFile(parts);
        expect((exported.plans as any[]).find(item => item.code === STARTER)).toEqual({
            code: STARTER, name: 'Starter', description: 'For one person', translations: { es: { name: 'Inicial' }, ja: { name: 'スターター' } }, is_public: true, is_default: false,
            sort_order: 700, limits: { exports_per_month: 20 }, features: ['branding'], credits: { ai: 100 },
            prices: [{ type: 'recurring', amount: 900, currency: 'USD', interval: 'month', trial_days: 14 }, { type: 'recurring', amount: 9000, currency: 'USD', interval: 'year', trial_days: 0 }],
        });
        const again = await apply(JSON.parse(JSON.stringify(exported)));
        expect(again).toMatchObject({ changes: 0 });
        expect(again.lines.filter(line => !line.includes(' = ') && !line.includes('who does not pay'))).toEqual([]);
    });

    it('a price nobody used is edited; one that somebody pays is archived, and a new one is created', async () => {
        const [monthly, yearly] = await prices(STARTER);
        await subscribe(STARTER, yearly.id);
        const file = planFile();
        file.plans[0].prices = [{ amount: 1100, currency: 'USD', interval: 'month', trial_days: 7 }, { amount: 9900, currency: 'USD', interval: 'year' }];
        const result = await apply(file);
        expect(result.lines).toEqual(expect.arrayContaining([
            `  ~ price of ${STARTER}: 9.00 USD every month, 14 days of trial -> 11.00 USD every month, 7 days of trial`,
            `  - price of ${STARTER}: 90.00 USD every year: archived, not sold any more (who pays it keeps it)`,
            `  + price of ${STARTER}: 99.00 USD every year`,
        ]));
        const after = await prices(STARTER);
        expect(after.map(price => [price.id, price.amount, price.status])).toEqual([[monthly.id, 1100, 'active'], [yearly.id, 9000, 'archived'], [expect.any(Number), 9900, 'active']]);
        // A price that is not in the list is not sold any more; the same file again changes nothing
        file.plans[0].prices.pop();
        expect((await apply(file)).changes).toBe(1);
        expect((await apply(file)).changes).toBe(0);
        // The new terms with the ids of the old price: the person is told
        file.plans[0].prices[0].provider_price_ids = { stripe: 'price_old' };
        expect((await apply(file)).lines.join('\n')).toContain('other provider ids');
        file.plans[0].prices[0].amount = 1200;
        expect((await apply(file, true)).lines.join('\n')).toContain('This one has the ids of the old price');
    });

    it('the translations are merged: null removes a language, and one that is off is said and kept', async () => {
        await apply({ plans: [{ code: STARTER, translations: { es: null, 'pt-BR': { name: 'Inicial BR' } } }] });
        expect((await plan(STARTER)).translations).toEqual({ ja: { name: 'スターター' }, 'pt-BR': { name: 'Inicial BR' } });
        config.PREFERENCES.LANGUAGES = ['en', 'es'];
        const result = await apply({ plans: [{ code: STARTER, translations: { es: { name: 'Inicial' }, ja: { name: 'Otro' } } }] });
        expect(result.lines.join('\n')).toContain('ja is off in PREFERENCES.LANGUAGES, so its texts are not written now');
        expect((await plan(STARTER)).translations).toEqual({ ja: { name: 'スターター' }, 'pt-BR': { name: 'Inicial BR' }, es: { name: 'Inicial' } });
        config.PREFERENCES.LANGUAGES = languages;
        expect(await refused({ plans: [{ code: STARTER, translations: { fr: { name: 'Début' } } }] })).toContain('translations.fr');
    });

    it('a plan with subscriptions is never deleted: it is archived, and its code is not sold again', async () => {
        const result = await apply({ plans: [{ code: STARTER, status: 'archived' }] });
        expect(result.lines[0]).toBe(`  - plan ${STARTER}: archived, it is not sold any more and this cannot be undone (1 subscription(s) keep it)`);
        expect(await plan(STARTER)).toMatchObject({ status: 'archived', is_deleted: false });
        expect(await (await ds()).getRepository(Subscription).countBy({ id: In(subscriptions), status: 'active' })).toBe(1);
        expect((await apply({ plans: [{ code: STARTER, status: 'archived' }] })).changes).toBe(0);
        expect(await refused({ plans: [{ code: STARTER, name: 'Starter' }] })).toContain('is not sold again');
        expect(((await exportPlanFile(parts)).plans as any[]).some(item => item.code === STARTER)).toBe(false);
    });

    it('what a coupon takes off never changes; its limits do; a pack that is not in the list is turned off', async () => {
        const coupon = planFile().coupons[0];
        expect(await refused({ coupons: [{ ...coupon, percent_off: 30 }] })).toContain('percent_off of a coupon never changes');
        expect((await apply({ coupons: [{ ...coupon, max_redemptions: 50, expires_at: '2099-01-01T00:00:00Z' }] })).changes).toBe(1);
        expect((await apply({ coupons: [{ ...coupon, max_redemptions: 50, expires_at: '2099-01-01T00:00:00Z' }] })).changes).toBe(0);
        expect((await apply({ coupons: [{ code: COUPON, status: 'archived' }] })).changes).toBe(1);
        const off = await apply({ credit_packs: otherPacks });
        expect(off.lines).toEqual(expect.arrayContaining([`  - pack "${PACK}": 777 credits for 12.34 USD: off, not sold any more (the credits people bought stay)`]));
        expect(await (await ds()).getRepository(CreditPack).findOneByOrFail({ name: PACK })).toMatchObject({ is_active: false, is_deleted: false });
        expect((await apply({ credit_packs: otherPacks })).changes).toBe(0);
    });

    it('a file with mistakes names them all and writes nothing', async () => {
        const text = await refused({
            plans: [
                { code: `half-${run}`, name: 'Half', prices: [{ amount: 9.99, currency: 'USD', interval: 'month' }] },
                { code: TEAM, limitss: { exports_per_month: 1 }, prices: [{ amount: 500, currency: 'USD', interval: 'month', per_seat: true }] },
                { code: TEAM }, { code: 'free', is_default: false },
            ],
            coupons: [{ code: 'X1', name: 'X', discount_type: 'percent', percent_off: 10, applies_to_plans: ['nothing'] }],
            credit_actions: [{ code: 'no_such_action', credits: 1 }],
        });
        for (const piece of ['amount is required', '"limitss" is not a key', 'per_seat needs seats', 'is twice in the file', 'one plan must have "is_default": true', 'there is no plan with that code', 'no code charges that action']) {
            expect(text).toContain(piece);
        }
        expect(await (await ds()).getRepository(Plan).countBy({ code: `half-${run}` })).toBe(0);
        expect(await refused({ plan: [] })).toContain('"plan" is not a section of the file');
        await expect(applyPlanFile({ credit_packs: [] }, parts.slice(0, 2))).rejects.toThrow('needs the module credits');
    });

    it('all or nothing: a change that fails half-way leaves nothing behind', async () => {
        jest.spyOn(PlanAdminService.prototype, 'createPrice').mockRejectedValueOnce(new Error('the database went away'));
        await expect(apply({ plans: [{ code: `half-${run}`, name: 'Half', prices: [{ amount: 999, currency: 'USD', interval: 'month' }] }] })).rejects.toThrow('went away');
        expect(await (await ds()).getRepository(Plan).countBy({ code: `half-${run}` })).toBe(0);
    });

    it('the command: export writes a file that apply reads, it does not replace one by itself, and a refusal exits with 1', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-plans-'));
        const file = path.join(dir, 'plans.json');
        const lines: string[] = [];
        const command = (args: string[]) => runPlansCommand(parsePlansCommand(args, {} as NodeJS.ProcessEnv)!, parts, line => lines.push(line));
        try {
            expect(await command(['export', `--file=${file}`])).toBe(0);
            expect(await command(['export', `--file=${file}`])).toBe(1);
            expect(lines.join('\n')).toContain('plans.json exists');
            expect(await command(['apply', `--file=${file}`])).toBe(0);
            expect(lines[lines.length - 1]).toBe('Nothing to change.');
            const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
            edited.plans.find((item: any) => item.code === TEAM).name = 'Team plus';
            fs.writeFileSync(file, JSON.stringify(edited));
            expect(await command(['apply', `--file=${file}`, '--dry-run'])).toBe(0);
            expect(lines[lines.length - 1]).toBe('Dry run: 1 change(s), nothing was written.');
            expect((await plan(TEAM)).name).toBe('Team');
            expect(await command(['apply', `--file=${file}`])).toBe(0);
            expect(lines[lines.length - 1]).toBe('Done: 1 change(s).');
            expect((await plan(TEAM)).name).toBe('Team plus');
            expect(await command(['apply', `--file=${path.join(dir, 'nothing.json')}`])).toBe(1);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('the example of the repository can be applied as it is', async () => {
        const example = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../automation/specs/plans.example.json'), 'utf8'));
        // Its plans have the codes of the sample ones, so only what would change is looked at
        const result = await apply(example, true);
        expect(result.written).toBe(false);
        expect(result.lines.join('\n')).toContain('coupon WELCOME20: 20% off on one charge');
    });
});

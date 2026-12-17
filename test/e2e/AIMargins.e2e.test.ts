import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { resetMarginService } from '@TenshiJS/ai/margin/MarginService';
import * as SystemNotice from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end, 3.1.2 "never at a loss": GET /ai/margins (only the platform), a rate below the
    minimum margin is not saved (the answer says the smallest one), a pack that makes credits too
    cheap is not saved, a plan that gives more AI than it pays is not saved, deleting a rate cannot
    leave a model on a cheaper one, and a blocked model tells the super admins. The paid models
    exist only in the settings of this process. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const PROVIDER = `paid${run}`.slice(0, 40);
const PAID = `${run}-paid`;
const NO_PRICE = `${run}-noprice`;
const today = new Date().toISOString().slice(0, 10);

describeWithDb('e2e: the margins of the AI (never at a loss)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const created: { packs: number[]; plans: number[] } = { packs: [], plans: [] };
    const savedAI = config.AI;
    let notices: jest.SpyInstance;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        notices = jest.spyOn(SystemNotice, 'noticeUsers').mockResolvedValue(1);
        resetMarginService();
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: `${run}-client@example.com`, first_name: 'Ana', last_name: 'Ejemplo client', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.client = await login(`${run}-client@example.com`, PASSWORD);
    });

    afterAll(async () => {
        config.AI = savedAI;
        resetMarginService();
        const ds = await Database.getInstance();
        if (created.packs.length > 0) await ds.getRepository(CreditPack).delete({ id: In(created.packs) });
        await ds.query('DELETE FROM ai_credit_rates WHERE provider = ?', [PROVIDER]);
        if (created.plans.length > 0) {
            for (const table of ['plan_credits', 'plan_prices', 'plan_limits', 'plan_features']) {
                await ds.query(`DELETE FROM ${table} WHERE plan_id IN (?)`, [created.plans]);
            }
            await ds.query('DELETE FROM plans WHERE id IN (?)', [created.plans]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const post = (path: string, body: Record<string, unknown>) => api().post(path).set(as('admin')).send(body);
    const margins = async () => {
        const res = await api().get('/ai/margins').set(as('admin'));
        expect(res.status).toBe(200);
        return res.body.data;
    };
    const modelOf = (report: any, model: string) => report.models.find((entry: any) => entry.model === model);

    it('only the platform reads the margins; with local models nothing is blocked', async () => {
        expect((await api().get('/ai/margins').set(as('client'))).status).toBe(403);
        expect([400, 401]).toContain((await api().get('/ai/margins').set('x-api-key', apiKey)).status);
        // A paid credit, so a credit has a value
        const pack = await post('/credit_pack/add', { name: `Margins ${run}`, credits: 10_000, price: 1000, currency: 'USD' });
        expect(pack.status).toBe(200);
        created.packs.push(pack.body.data.id);
        const report = await margins();
        expect(report.min_margin_percent).toBe(30);
        expect(report.plan_max_percent).toBe(35);
        expect(report.credit_value_usd).toBeGreaterThan(0);
        expect(report.credit_value_usd).toBeLessThanOrEqual(0.001);
        expect(report.models.length).toBeGreaterThan(0);
        expect(report.models.filter((entry: any) => entry.local).every((entry: any) => entry.status === 'active')).toBe(true);
    });

    it('a rate below the minimum margin is not saved, and the answer says the smallest rate', async () => {
        const raw = normalizeAIConfig({
            PROVIDER: savedAI.PROVIDER, MODEL: savedAI.MODEL,
            PROFILES: { [`m${run}`]: { PROVIDER, MODEL: PAID }, [`n${run}`]: { PROVIDER, MODEL: NO_PRICE } },
            PRICES: { [PAID]: { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: today } },
        });
        config.AI = { ...savedAI, PROFILES: { ...savedAI.PROFILES, ...raw.PROFILES }, PRICES: { ...savedAI.PRICES, ...raw.PRICES } };

        const before = await margins();
        const paid = modelOf(before, PAID);
        expect(paid).toEqual(expect.objectContaining({ provider: PROVIDER, local: false, price_stale: false }));
        expect(paid.price).toEqual({ input_per_million: 3, output_per_million: 15, cached_input_per_million: null, since: today });
        const minRate = paid.min_rate;
        expect(minRate.input_per_million).toBeGreaterThan(0);

        const low = await post('/ai_credit_rate/add', { provider: PROVIDER, model: PAID, input_per_million: minRate.input_per_million, output_per_million: minRate.output_per_million - 1 });
        expect(low.status).toBe(400);
        expect(low.body.message ?? JSON.stringify(low.body)).toMatch(/at least/);
        const good = await post('/ai_credit_rate/add', { provider: PROVIDER, model: PAID, ...minRate, cached_input_per_million: null });
        expect(good.status).toBe(200);
        // Editing it below the minimum is refused too, and it keeps its numbers
        expect((await api().put(`/ai_credit_rate/edit?id=${good.body.data.id}`).set(as('admin')).send({ output_per_million: 1 })).status).toBe(400);

        const after = modelOf(await margins(), PAID);
        expect(after).toEqual(expect.objectContaining({ status: 'active', rate_source: 'model', reason: null }));
        expect(after.margin_percent).toBeGreaterThanOrEqual(30);
        expect(after.rate.output_per_million).toBe(minRate.output_per_million);
    });

    it('a paid model without price is blocked and the super admins are told once', async () => {
        const report = await margins();
        expect(modelOf(report, NO_PRICE)).toEqual(expect.objectContaining({ status: 'blocked', reason: 'no_price', price: null }));
        for (let i = 0; i < 40 && !notices.mock.calls.some(call => call[1]?.payload?.model === NO_PRICE); i++) await new Promise(r => setTimeout(r, 50));
        const told = notices.mock.calls.filter(call => call[1]?.payload?.model === NO_PRICE);
        expect(told).toHaveLength(1);
        expect(told[0][1]).toEqual(expect.objectContaining({ code: 'AI_MODEL_BLOCKED' }));
        expect(told[0][1].texts.es.subject).toContain(NO_PRICE);
        expect(told[0][0].length).toBeGreaterThan(0);
        await margins();
        expect(notices.mock.calls.filter(call => call[1]?.payload?.model === NO_PRICE)).toHaveLength(1);
    });

    it('a pack that makes credits too cheap is not saved', async () => {
        const cheap = await post('/credit_pack/add', { name: `Cheap ${run}`, credits: 1_000_000, price: 100, currency: 'USD' });
        expect(cheap.status).toBe(400);
        expect(JSON.stringify(cheap.body)).toContain(PAID);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(CreditPack).count({ where: { name: `Cheap ${run}` } })).toBe(0);
    });

    it('a plan never gives more AI than it pays', async () => {
        const { worst_usd_per_credit: worst, worst_usd_per_credit_standard: standard } = await margins();
        expect(worst).toBeGreaterThan(0);
        // A plan without the advanced level never counts the models that only that level reaches
        expect(standard).toBeGreaterThan(0);
        expect(standard).toBeLessThanOrEqual(worst);
        // 3.1.4: a free plan with AI credits is safe: its customers only use the models that cost nothing
        const free = await post('/plan/add', { code: `free-${run}`.slice(0, 50), name: 'Free AI', credits: { ai: 100 } });
        expect(free.status).toBe(200);
        created.plans.push(free.body.data.id);
        expect((await margins()).plans.find((entry: any) => entry.plan_id === free.body.data.id))
            .toEqual(expect.objectContaining({ ok: true, max_ai_cost_usd: 0, free_models_only: true, advanced_ai: false }));

        const plan = await post('/plan/add', { code: `pro-${run}`.slice(0, 50), name: 'Pro AI' });
        expect(plan.status).toBe(200);
        created.plans.push(plan.body.data.id);
        expect((await post('/plan_price/add', { plan_id: plan.body.data.id, currency: 'USD', amount: 2900, interval: 'month' })).status).toBe(200);
        const fits = Math.floor((0.30 * 29) / worst);
        const tooMany = Math.ceil((0.40 * 29) / worst);
        const edit = (credits: number) => api().put(`/plan/edit?id=${plan.body.data.id}`).set(as('admin')).send({ credits: { ai: credits } });
        const refused = await edit(tooMany);
        expect([refused.status, refused.body.data?.reason]).toEqual([400, 'ai_at_a_loss']);
        expect(JSON.stringify(refused.body)).toContain('AI.MARGIN.PLAN_MAX_PERCENT');
        expect((await edit(fits)).status).toBe(200);
        const checked = (await margins()).plans.find((entry: any) => entry.plan_id === plan.body.data.id);
        expect(checked).toEqual(expect.objectContaining({ ok: true, credits: fits, currency: 'USD', lifetime: false, price_usd: 29 }));
        expect(checked.percent).toBeLessThanOrEqual(35);

        // 3.1.27: a year gives those credits every month, so what counts is a month of it, not the whole year
        const year = (amount: number) => post('/plan_price/add', { plan_id: plan.body.data.id, currency: 'USD', amount, interval: 'year' });
        const loss = await year(2900);
        expect([loss.status, loss.body.data?.reason]).toEqual([400, 'ai_at_a_loss']);
        const months = await post('/plan_price/add', { plan_id: plan.body.data.id, currency: 'USD', amount: 16_800, interval: 'month', interval_count: 6 });
        expect(months.status).toBe(200);
        expect((await year(32_400)).status).toBe(200);
        const prices = (await margins()).plans.filter((entry: any) => entry.plan_id === plan.body.data.id).map((entry: any) => entry.price_usd);
        expect(prices).toEqual([29, 28, 27]);
    });

    it('deleting a rate cannot leave a model on a cheaper one', async () => {
        // A cheap rate for the provider: it prices no model while the model has its own
        const cheap = await post('/ai_credit_rate/add', { provider: PROVIDER, model: '*', input_per_million: 1, output_per_million: 1 });
        expect(cheap.status).toBe(200);
        const own = (await api().get('/ai_credit_rate/get_all').set(as('admin'))).body.data
            .find((rate: any) => rate.provider === PROVIDER && rate.model === PAID);
        const removed = await api().delete(`/ai_credit_rate/delete?id=${own.id}`).set(as('admin'));
        expect(removed.status).toBe(400);
        expect(JSON.stringify(removed.body)).toContain(PAID);
        expect(modelOf(await margins(), PAID).rate_source).toBe('model');
    });
});

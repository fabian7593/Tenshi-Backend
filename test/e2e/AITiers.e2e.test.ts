import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { resetAI } from '@TenshiJS/ai/AI';
import { getMarginService } from '@TenshiJS/ai/margin/MarginService';
import { describeWithDb, newRunId } from '../support/testEnv';
import { MoneyWorld, createMoneyWorld, useMoneyWorldMode } from '../support/moneyWorld';

/*
    End to end (3.1.4), in multi-tenant mode: the levels of AI a plan sells.
      - AI.TIERS: standard tries a cheap paid model and then the local one; advanced a bigger paid model;
      - a plan without the feature ai_advanced gets 403 for the advanced AI; one with it uses the bigger model;
      - a model the margins pause is skipped: the next profile of the level answers;
      - a free plan only uses the model that costs nothing, also when a call names the paid one;
      - every call of a level says it in ai_usage, and the customers see their usage by level.
    It only removes the rows it created.
*/

useMoneyWorldMode();
const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();

describeWithDb('e2e: the levels of AI of the plans (standard and advanced)', () => {
    let world: MoneyWorld;
    const saved = { ai: config.AI };
    const PEOPLE = ['starter', 'pro', 'free'];
    const plans: Record<string, { code: string; price: number }> = {};
    /** The default plan before this test (a free plan is the one of the owners without a subscription) */
    let defaultBefore: number | null = null;

    beforeAll(async () => {
        world = await createMoneyWorld(run, PEOPLE);
        // A credit is worth US$ 0.003 (this pack); the paid models cost almost nothing: their margin is safe
        expect((await world.api().post('/credit_pack/add').set(world.as('root')).send({ name: `Tiers ${run}`, credits: 500, price: 150, currency: 'USD' })).status).toBe(200);
        config.AI = normalizeAIConfig({
            ...JSON.parse(JSON.stringify(saved.ai)),
            PROVIDER: 'fake', MODEL: 'fake-local', FALLBACK_PROFILE: '',
            PROFILES: { cheap: { PROVIDER: 'fake', MODEL: 'fake-cheap' }, big: { PROVIDER: 'fake', MODEL: 'fake-big' } },
            PRICES: { 'fake-cheap': { INPUT_PER_MILLION: 0.001, OUTPUT_PER_MILLION: 0.001, SINCE: '2026-12-01' },
                      'fake-big': { INPUT_PER_MILLION: 0.002, OUTPUT_PER_MILLION: 0.002, SINCE: '2026-12-01' } },
            TIERS: { standard: ['cheap', 'default'], advanced: ['big'] },
        });
        resetAI();
        getMarginService().invalidate();

        for (const [key, amount, features] of [['starter', 900, []], ['pro', 2900, ['ai_advanced']], ['free', null, []]] as const) {
            const code = `tier-${key}-${run}`;
            const plan = await world.api().post('/plan/add').set(world.as('root')).send({ code, name: key, features });
            expect({ status: plan.status, message: plan.body.message }).toEqual(expect.objectContaining({ status: 200 }));
            world.planIds.push(plan.body.data.id);
            plans[key] = { code, price: amount === null ? 0 : await world.addPrice(plan.body.data.id, { amount }) };
        }
        // The free plan is the default one (the plan of the owners without a subscription) while this test runs
        defaultBefore = (await world.sql('SELECT id FROM plans WHERE is_default = 1 AND is_deleted = 0'))[0]?.id ?? null;
        const freeId = world.planIds[world.planIds.length - 1];
        expect((await world.api().put(`/plan/edit?id=${freeId}`).set(world.as('root')).send({ is_default: true })).status).toBe(200);
        for (const who of PEOPLE) {
            if (who !== 'free') await world.buy(who, { plan_code: plans[who].code, price_id: plans[who].price });
            const given = await world.api().post(`/credits/wallets/organization/${world.orgs[who]}/adjust`).set(world.as('root'))
                .set('Idempotency-Key', world.newKey()).send({ amount: 100_000, reason: 'AI levels test' });
            expect(given.status).toBe(200);
        }
    });

    afterAll(async () => {
        if (defaultBefore !== null) await world.api().put(`/plan/edit?id=${defaultBefore}`).set(world.as('root')).send({ is_default: true });
        config.AI = saved.ai;
        resetAI();
        getMarginService().invalidate();
        const orgs = Object.values(world.orgs);
        const users = Object.values(world.ids);
        const wallets = 'SELECT id FROM credit_wallets WHERE owner_id IN (?)';
        await world.sql('DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE user_id IN (?))', [users]);
        await world.sql('DELETE FROM ai_conversations WHERE user_id IN (?)', [users]);
        await world.sql('DELETE FROM ai_usage WHERE organization_id IN (?)', [orgs]);
        for (const table of ['credit_ledger', 'credit_lots', 'credit_reservations']) await world.sql(`DELETE FROM ${table} WHERE wallet_id IN (${wallets})`, [orgs]);
        await world.sql('DELETE FROM credit_wallets WHERE owner_id IN (?)', [orgs]);
        await world.sql('DELETE FROM credit_packs WHERE name LIKE ?', [`% ${run}`]);
        await world.sql('DELETE FROM plan_features WHERE plan_id IN (?)', [world.planIds]);
        await world.close();
    });

    const tiers = async (who: string) => (await world.api().get('/ai/tiers').set(world.as(who))).body.data;
    const chat = (who: string, body: Record<string, unknown>) => world.api().post('/ai/chat').set(world.as(who)).send({ message: 'Hello', ...body });
    const reasonOf = (answer: any) => ({ status: answer.status, reason: answer.body.data?.reason ?? null });

    it('a plan without the advanced AI: standard uses the cheap model, advanced answers 403', async () => {
        expect(await tiers('starter')).toEqual({ plan: plans.starter.code, tiers: [
            { tier: 'standard', available: true, reason: null }, { tier: 'advanced', available: false, reason: 'not_in_plan' }] });
        const standard = await chat('starter', {});
        expect({ status: standard.status, model: standard.body.data?.model }).toEqual({ status: 200, model: 'fake-cheap' });
        expect(reasonOf(await chat('starter', { tier: 'advanced' }))).toEqual({ status: 403, reason: 'model_not_in_plan' });
        expect(reasonOf(await chat('starter', { tier: 'premium' }))).toEqual({ status: 400, reason: null });
    });

    it('a plan with the advanced AI uses the bigger model; ai_usage says the level and the customers see it', async () => {
        expect((await tiers('pro')).tiers.every((tier: any) => tier.available)).toBe(true);
        const advanced = await chat('pro', { tier: 'advanced' });
        expect({ status: advanced.status, model: advanced.body.data?.model }).toEqual({ status: 200, model: 'fake-big' });
        expect((await chat('pro', {})).body.data.model).toBe('fake-cheap');
        const rows = await world.sql('SELECT tier, model FROM ai_usage WHERE organization_id = ? ORDER BY id', [world.orgs.pro]);
        expect(rows.map((row: any) => [row.tier, row.model])).toEqual([['advanced', 'fake-big'], ['standard', 'fake-cheap']]);
        const summary = await world.api().get('/ai/usage/summary?group_by=tier').set(world.as('pro'));
        expect(summary.status).toBe(200);
        expect(JSON.stringify(summary.body.data)).toMatch(/advanced/);
    });

    it('a model the margins pause is skipped: the next profile of the level answers', async () => {
        // The cheap model now costs more than a credit brings: paused
        config.AI.PRICES['fake-cheap'] = { INPUT_PER_MILLION: 100, OUTPUT_PER_MILLION: 100, SINCE: '2026-12-01' };
        getMarginService().invalidate();
        try {
            expect((await chat('starter', {})).body.data.model).toBe('fake-local');
        } finally {
            config.AI.PRICES['fake-cheap'] = { INPUT_PER_MILLION: 0.001, OUTPUT_PER_MILLION: 0.001, SINCE: '2026-12-01' };
            getMarginService().invalidate();
        }
    });

    it('a free plan only uses the model that costs nothing; the margins count only that model for its credits', async () => {
        expect(await tiers('free')).toEqual({ plan: plans.free.code, tiers: [
            { tier: 'standard', available: true, reason: null }, { tier: 'advanced', available: false, reason: 'not_in_plan' }] });
        expect((await chat('free', {})).body.data.model).toBe('fake-local');
        expect(reasonOf(await chat('free', { tier: 'advanced' }))).toEqual({ status: 403, reason: 'model_not_in_plan' });
        // A feature that names the paid profile itself is refused by the meter too
        const { getAIClient } = require('@TenshiJS/ai/AI');
        const { runWithTenant } = require('@TenshiJS/tenancy/TenantContext');
        const refused = await runWithTenant(world.orgs.free, () => getAIClient('cheap').chat({ messages: [{ role: 'user', content: 'Hi' }] }, { purpose: 'test', userId: world.ids.free }))
            .catch((error: any) => error);
        expect(refused).toMatchObject({ code: 'model_not_in_plan' });
    });
});

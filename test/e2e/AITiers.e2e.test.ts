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
      - every call of a level says it in ai_usage, and the customers see their usage by level;
      - 3.1.14: a free plan uses the paid model only with the credits it bought in a pack (AI.FREE_PLAN_PAID_MODELS
        "packs"), and those credits alone pay it; the switches of the pieces (AI.FEATURES, AI.PLAN_FEATURES).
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

        for (const [key, amount, features] of [['starter', 900, []], ['pro', 2900, ['ai_advanced', 'ai_agents']], ['free', null, []]] as const) {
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
            { tier: 'standard', available: true, reason: null }, { tier: 'advanced', available: false, reason: 'not_in_plan' }], picker: 'tiers', models: null });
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

    it('3.2.2: with the picker "models" a person picks one of the list, and the plan still decides', async () => {
        // A model that is not picked here: nothing is asked to it
        expect(reasonOf(await chat('pro', { model: 'big' })).status).toBe(400);
        const before = config.AI;
        config.AI = { ...before, CHAT: { ...before.CHAT, PICKER: 'models' } };
        try {
            const pro = await tiers('pro');
            expect(pro.picker).toBe('models');
            expect(pro.models.map((model: any) => [model.id, model.name, model.tier, model.available])).toEqual([
                ['cheap', 'fake-cheap', 'standard', true], ['default', 'fake-local', 'standard', true], ['big', 'fake-big', 'advanced', true]]);
            expect(pro.models[0].multiplier).toBe(1);
            expect((await chat('pro', { model: 'big' })).body.data.model).toBe('fake-big');
            // The second model of a level: never the first one in its place
            expect((await chat('pro', { model: 'default' })).body.data.model).toBe('fake-local');
            expect((await chat('pro', {})).body.data.model).toBe('fake-cheap');
            // Another profile of the configuration is not a model to pick
            expect(reasonOf(await chat('pro', { model: 'embeddings' })).status).toBe(400);
            const starter = (await tiers('starter')).models.find((model: any) => model.id === 'big');
            expect(starter).toEqual(expect.objectContaining({ available: false, reason: 'not_in_plan' }));
            expect(reasonOf(await chat('starter', { model: 'big' }))).toEqual({ status: 403, reason: 'model_not_in_plan' });
            const context = await world.api().get('/ai/context?model=big').set(world.as('starter'));
            expect(context.status).toBe(403);
        } finally {
            config.AI = before;
        }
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
        config.AI.FREE_PLAN_PAID_MODELS = 'never';
        expect(await tiers('free')).toEqual({ plan: plans.free.code, tiers: [
            { tier: 'standard', available: true, reason: null }, { tier: 'advanced', available: false, reason: 'not_in_plan' }], picker: 'tiers', models: null });
        expect((await chat('free', {})).body.data.model).toBe('fake-local');
        expect(reasonOf(await chat('free', { tier: 'advanced' }))).toEqual({ status: 403, reason: 'model_not_in_plan' });
        // A feature that names the paid profile itself is refused by the meter too
        const { getAIClient } = require('@TenshiJS/ai/AI');
        const { runWithTenant } = require('@TenshiJS/tenancy/TenantContext');
        const refused = await runWithTenant(world.orgs.free, () => getAIClient('cheap').chat({ messages: [{ role: 'user', content: 'Hi' }] }, { purpose: 'test', userId: world.ids.free }))
            .catch((error: any) => error);
        expect(refused).toMatchObject({ code: 'model_not_in_plan' });
        config.AI.FREE_PLAN_PAID_MODELS = 'packs';
    });

    it('3.1.14, "packs": a free plan uses the paid model only with the credits it bought, and only those pay it', async () => {
        config.AI.FREE_PLAN_PAID_MODELS = 'packs';
        const { getAIClient } = require('@TenshiJS/ai/AI');
        const { runWithTenant } = require('@TenshiJS/tenancy/TenantContext');
        const { creditService } = require('@TenshiJS/credits/CreditService');
        const { organizationOwner } = require('@TenshiJS/credits/CreditOwner');
        // The 100 000 credits of the test were given by the platform (adjust), not bought: the local model answers
        expect((await chat('free', {})).body.data.model).toBe('fake-local');
        const refused = await runWithTenant(world.orgs.free, () => getAIClient('cheap').chat({ messages: [{ role: 'user', content: 'Hi' }] }, { purpose: 'test', userId: world.ids.free }))
            .catch((error: any) => error);
        expect(refused).toMatchObject({ code: 'insufficient_credits' });
        expect(refused.message).toMatch(/bought in a pack/);

        // A pack bought: the standard AI now uses the cheap paid model, paid only by the bought lot
        expect(await creditService().grant(organizationOwner(world.orgs.free), {
            type: 'purchase', credits: 5000, reason: 'pack of the test', reference: null, key: `tiers-pack-${run}`, expiresAt: null, paymentId: null, createdBy: null,
        })).toBe(true);
        const lots = async () => Object.fromEntries((await world.sql(
            `SELECT source, SUM(remaining) AS remaining FROM credit_lots WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id = ?) GROUP BY source`,
            [world.orgs.free])).map((row: any) => [row.source, Number(row.remaining)]));
        const before = await lots();
        const paid = await chat('free', {});
        expect({ status: paid.status, model: paid.body.data?.model }).toEqual({ status: 200, model: 'fake-cheap' });
        const after = await lots();
        expect(after.adjust).toBe(before.adjust);
        expect(after.purchase).toBeLessThan(5000);
        const [reservation] = await world.sql(
            'SELECT lot_source, consumed FROM credit_reservations WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id = ?) ORDER BY id DESC LIMIT 1', [world.orgs.free]);
        expect({ lot_source: reservation.lot_source, consumed: Number(reservation.consumed) }).toEqual({ lot_source: 'purchase', consumed: 5000 - after.purchase });
        expect((await tiers('free')).tiers[0]).toEqual({ tier: 'standard', available: true, reason: null });

        // "never": the bought credits do not open the paid model
        config.AI.FREE_PLAN_PAID_MODELS = 'never';
        try {
            expect((await chat('free', {})).body.data.model).toBe('fake-local');
        } finally {
            config.AI.FREE_PLAN_PAID_MODELS = 'packs';
        }
    });

    it('3.1.14, the switches: a piece that is off answers 404, one the plan must include answers 403 without it', async () => {
        const features = async (who: string) => (await world.api().get('/ai/features').set(world.as(who))).body.data;
        const savedSwitches = { features: { ...config.AI.FEATURES }, plan: [...config.AI.PLAN_FEATURES] };
        try {
            expect(await features('starter')).toEqual({
                plan: plans.starter.code,
                features: { chat: 'on', attachments: 'on', agents: 'on', complete: 'on', search: 'on', share: 'on', feedback: 'on', sources: expect.any(String),
                    // 3.1.17 and 3.1.19: the instructions are on; the web is off without a search provider
                    instructions: 'on', web: 'off',
                    // 3.1.23 to 3.1.25: the chat uses the app, the tasks and the reports
                    app: 'on', tasks: 'on', reports: 'on' },
                search_mode: expect.any(String),
                by_plan: [],
                free_plan_paid_models: 'packs',
            });
            config.AI.PLAN_FEATURES = ['agents'];
            expect((await features('starter')).by_plan).toEqual(['agents']);
            expect((await features('starter')).features.agents).toBe('not_in_plan');
            expect((await features('pro')).features.agents).toBe('on');
            const run = await world.api().post('/ai/runs').set(world.as('starter')).send({ agent: 'writer', input: 'Hi' });
            expect(reasonOf(run)).toEqual({ status: 403, reason: 'not_in_plan' });

            config.AI.FEATURES.SHARE = false;
            expect((await features('pro')).features.share).toBe('off');
            expect((await world.api().get('/ai/conversations/shared').set(world.as('pro'))).status).toBe(404);
            config.AI.FEATURES.CHAT = false;
            const off = await features('pro');
            expect([off.features.chat, off.features.attachments, off.features.feedback, off.features.agents]).toEqual(['off', 'off', 'off', 'on']);
            expect((await chat('pro', {})).status).toBe(404);
            expect((await world.api().get('/ai/conversations').set(world.as('pro'))).status).toBe(404);
        } finally {
            config.AI.FEATURES = savedSwitches.features;
            config.AI.PLAN_FEATURES = savedSwitches.plan;
        }
        expect((await chat('pro', {})).status).toBe(200);
    });
});

import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { aiConfigProblems } from '@TenshiJS/ai/AIConfig';
import { AICreditsError, AIError } from '@TenshiJS/ai/AIErrors';
import { accessOfPlan, advancedOnlyModels, AITierService, isFreePlan, modelRefusal, OPEN_ACCESS, paidWithBoughtCredits, tierOf } from '@TenshiJS/ai/AITiers';
import { buildMarginReport } from '@TenshiJS/ai/margin/MarginService';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { readChatInput, readPick } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';
import { relativeCost } from '@TenshiJS/credits/CreditMath';
import { readSampleConfig } from '../support/testConfig';

/*
    3.1.4, the levels of AI without a database: AI.TIERS, the models only the advanced level reaches,
    what a plan may use, the profile a level picks (the next one when a model is paused), the margin
    of each plan with the models it may reach, and the meter that refuses a model out of the plan.
*/

const config = ConfigManager.getInstance().getConfig();
const saved = { ai: config.AI, modules: { ...config.MODULES } };
afterEach(() => {
    config.AI = saved.ai;
    Object.assign(config.MODULES, saved.modules);
});

/** Local qwen for the default profile, a paid model for "smart" and "cheap". */
function useAI(raw: Record<string, unknown> = {}) {
    config.AI = normalizeAIConfig({
        PROVIDER: 'ollama', MODEL: 'qwen2.5:7b-instruct',
        PROFILES: { smart: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' }, cheap: { PROVIDER: 'anthropic', MODEL: 'claude-haiku' }, embeddings: { PROVIDER: 'fake', EMBEDDING_MODEL: 'fake-embeddings' } },
        PROVIDERS: { ANTHROPIC: { API_KEY: 'test-key' } },
        PRICES: { 'claude-sonnet': { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: '2026-12-01' }, 'claude-haiku': { INPUT_PER_MILLION: 1, OUTPUT_PER_MILLION: 5, SINCE: '2026-12-01' } },
        TIERS: { standard: ['cheap', 'default'], advanced: ['smart', 'default'] },
        ...raw,
    });
}

const price = (amount: number, status: 'active' | 'archived' = 'active') => ({ amount, status } as any);
const plan = (code: string, prices: any[], features: string[] = []) => ({ code, prices, features });

describe('AI.TIERS', () => {
    it('two ordered lists of profiles: standard is the default profile when missing; repeats and blanks go', () => {
        expect(normalizeAIConfig({}).TIERS).toEqual({ standard: ['default'], advanced: [] });
        expect(normalizeAIConfig({ TIERS: { standard: ['fast', ' fast ', ''], advanced: 'smart' } }).TIERS).toEqual({ standard: ['fast'], advanced: [] });
        // What the project ships: the default profile is the standard AI, "smart" the advanced one
        expect(readSampleConfig().AI.TIERS).toEqual({ standard: ['default'], advanced: ['smart'] });
    });

    it('a profile of a level must exist and answer chats', () => {
        useAI({ TIERS: { standard: ['default', 'missing'], advanced: ['embeddings'] } });
        expect(aiConfigProblems(config.AI)).toEqual(expect.arrayContaining([
            'AI.TIERS.standard names the profile "missing", which is not in AI.PROFILES',
            'AI.TIERS.advanced names the profile "embeddings", which has no MODEL (a level answers chats)',
        ]));
        useAI();
        expect(aiConfigProblems(config.AI).filter(problem => problem.includes('TIERS'))).toEqual([]);
    });

    it('a model is advanced only when no profile outside the advanced level uses it', () => {
        useAI();
        expect([...advancedOnlyModels(config.AI)]).toEqual(['anthropic/claude-sonnet']);
        // A profile outside the levels (an agent may name it) makes its model standard
        useAI({ PROFILES: { smart: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' }, writer: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' } } });
        expect([...advancedOnlyModels(config.AI)]).toEqual([]);
    });

    it('the level of a request: standard when it does not say', () => {
        expect([tierOf(undefined), tierOf(''), tierOf('advanced'), tierOf('premium')]).toEqual(['standard', 'standard', 'advanced', null]);
        expect(readChatInput({ message: 'Hi' }, config.AI).tier).toBe('standard');
        expect(() => readChatInput({ message: 'Hi', tier: 'premium' }, config.AI)).toThrow(/tier/);
    });

    it('3.2.2: a model is picked only with AI.CHAT.PICKER "models", and only one of AI.TIERS', () => {
        const chat = { ...config.AI.CHAT };
        useAI();
        expect(() => readChatInput({ message: 'Hi', model: 'smart' }, config.AI)).toThrow(/not picked here/);
        useAI({ CHAT: { ...chat, PICKER: 'models' } });
        expect(readPick({ model: 'smart' }, config.AI)).toEqual({ tier: 'advanced', model: 'smart' });
        // The level is the one that lists the model, whatever the body says
        expect(readPick({ model: 'default', tier: 'advanced' }, config.AI)).toEqual({ tier: 'standard', model: 'default' });
        expect(readPick({ tier: 'advanced' }, config.AI)).toEqual({ tier: 'advanced', model: null });
        for (const other of ['embeddings', 'missing', 'claude-sonnet', 7]) expect(() => readPick({ model: other }, config.AI)).toThrow(/model/);
        useAI();
    });

    it('3.2.2: the picker must be one Tenshi knows, and each model of the list has its own name', () => {
        const chat = { ...config.AI.CHAT };
        const about = () => aiConfigProblems(config.AI).filter(problem => problem.includes('PICKER'));
        useAI({ CHAT: { ...chat, PICKER: 'both' } });
        expect(about()).toEqual(['AI.CHAT.PICKER must be one of tiers, models (it is "both")']);
        useAI({ CHAT: { ...chat, PICKER: 'models' }, TIERS: { standard: ['a'], advanced: ['b'] },
                PROFILES: { a: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' }, b: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet', MAX_TOKENS: 4000 } } });
        expect(about()[0]).toContain('two models named "claude-sonnet"');
        useAI({ CHAT: { ...chat, PICKER: 'models' }, TIERS: { standard: ['a'], advanced: ['b'] },
                PROFILES: { a: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' }, b: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet', LABEL: 'Sonnet, long answers' } } });
        expect(about()).toEqual([]);
        useAI();
    });

    it('3.2.2: what a model costs next to the first one, for a usual question', () => {
        const rate = (inputPerMillion: number, outputPerMillion: number) => ({ inputPerMillion, outputPerMillion, cachedInputPerMillion: null });
        expect(relativeCost(rate(1000, 5000), rate(1000, 5000))).toBe(1);
        expect(relativeCost(rate(4000, 20000), rate(1000, 5000))).toBe(4);
        expect(relativeCost(rate(1500, 5000), rate(1000, 5000))).toBe(1.2);
        expect(relativeCost(rate(40000, 160000), rate(1000, 5000))).toBe(35);
        expect(relativeCost(rate(1000, 5000), rate(0, 0))).toBeNull();
    });
});

describe('What a plan may use', () => {
    it('a free plan only the models that cost nothing; the advanced level only a paid plan with ai_advanced', () => {
        expect(isFreePlan({ prices: [] })).toBe(true);
        expect(isFreePlan({ prices: [price(0), price(900, 'archived')] })).toBe(true);
        expect(isFreePlan({ prices: [price(0), price(900)] })).toBe(false);
        expect(accessOfPlan(null)).toEqual(OPEN_ACCESS);
        expect(accessOfPlan(plan('free', [], ['ai_advanced']))).toEqual({ plan: 'free', advanced: false, freeOnly: true, features: ['ai_advanced'], boughtCredits: 0 });
        expect(accessOfPlan(plan('pro', [price(2900)], ['ai_advanced']))).toEqual({ plan: 'pro', advanced: true, freeOnly: false, features: ['ai_advanced'], boughtCredits: 0 });
        expect(accessOfPlan(plan('starter', [price(900)]))).toEqual({ plan: 'starter', advanced: false, freeOnly: false, features: [], boughtCredits: 0 });

        useAI();
        const free = accessOfPlan(plan('free', []));
        const starter = accessOfPlan(plan('starter', [price(900)]));
        expect(modelRefusal(config.AI, free, 'ollama', 'qwen2.5:7b-instruct')).toBeNull();
        // 3.1.14: "packs" (the default): a model that costs money only with the credits it bought; "never": not at all
        expect(modelRefusal(config.AI, free, 'anthropic', 'claude-haiku')).toBe('packs_only');
        expect(modelRefusal(config.AI, { ...free, boughtCredits: 50 }, 'anthropic', 'claude-haiku')).toBeNull();
        expect(paidWithBoughtCredits({ ...free, boughtCredits: 50 }, 'anthropic', 'claude-haiku')).toBe(true);
        expect(paidWithBoughtCredits(free, 'ollama', 'qwen2.5:7b-instruct')).toBe(false);
        expect(paidWithBoughtCredits(starter, 'anthropic', 'claude-haiku')).toBe(false);
        useAI({ FREE_PLAN_PAID_MODELS: 'never' });
        expect(modelRefusal(config.AI, { ...free, boughtCredits: 50 }, 'anthropic', 'claude-haiku')).toBe('free_plan');
        useAI();
        expect(modelRefusal(config.AI, starter, 'anthropic', 'claude-haiku')).toBeNull();
        expect(modelRefusal(config.AI, starter, 'anthropic', 'claude-sonnet')).toBe('advanced');
        expect(modelRefusal(config.AI, OPEN_ACCESS, 'anthropic', 'claude-sonnet')).toBeNull();
    });

    it('a level picks its first profile the plan may use and the margins do not block; the next one when it is paused', async () => {
        useAI();
        config.MODULES.credits = false;
        const tiers = new AITierService();
        const starter = accessOfPlan(plan('starter', [price(900)]));
        const pro = accessOfPlan(plan('pro', [price(2900)], ['ai_advanced']));
        expect(await tiers.profileFor('standard', starter)).toBe('cheap');
        // A free plan skips the paid model: the local one answers
        expect(await tiers.profileFor('standard', accessOfPlan(plan('free', [])))).toBe('default');
        expect(await tiers.profileFor('advanced', pro)).toBe('smart');
        await expect(tiers.profileFor('advanced', starter)).rejects.toMatchObject({ code: 'model_not_in_plan' });

        // The margins pause claude-haiku: standard falls back to the local model; with every model paused, 503
        config.MODULES.credits = true;
        const margins = require('@TenshiJS/ai/margin/MarginService');
        const status = jest.spyOn(margins.getMarginService(), 'statusOf').mockImplementation(async (...args: unknown[]) =>
            ({ blocked: args[1] !== 'qwen2.5:7b-instruct', reason: args[1] !== 'qwen2.5:7b-instruct' ? 'below_margin' : null }));
        expect(await tiers.profileFor('standard', starter)).toBe('default');
        useAI({ TIERS: { standard: ['cheap'], advanced: ['smart'] } });
        await expect(tiers.profileFor('standard', starter)).rejects.toMatchObject({ code: 'model_blocked' });
        expect(await tiers.tiersFor(pro)).toEqual([
            { tier: 'standard', available: false, reason: 'paused' },
            { tier: 'advanced', available: false, reason: 'paused' },
        ]);
        status.mockRestore();
        // A free plan without a model that costs nothing in the level, and a level without profiles
        useAI({ TIERS: { standard: ['cheap'], advanced: [] }, FREE_PLAN_PAID_MODELS: 'never' });
        config.MODULES.credits = false;
        expect(await tiers.tiersFor(accessOfPlan(plan('free', [])))).toEqual([
            { tier: 'standard', available: false, reason: 'not_in_plan' },
            { tier: 'advanced', available: false, reason: 'not_configured' },
        ]);
        // 3.1.14, "packs": the paid model with the credits bought in a pack, and none are left
        useAI({ TIERS: { standard: ['cheap'], advanced: [] } });
        expect((await tiers.tiersFor(accessOfPlan(plan('free', []))))[0]).toEqual({ tier: 'standard', available: false, reason: 'needs_pack' });
        expect(await tiers.profileFor('standard', { ...accessOfPlan(plan('free', [])), boughtCredits: 10 })).toBe('cheap');
    });

    it('3.2.5: for the chat, a model that did not pass the part of the chat of its exam is skipped; none left, 503 model_not_fit', async () => {
        useAI();
        config.MODULES.credits = false;
        const tiers = new AITierService();
        const starter = accessOfPlan(plan('starter', [price(900)]));
        const exams = require('@TenshiJS/ai/agents/exam/AgentModels');
        const fit = jest.spyOn(exams.agentModelService(), 'chatAllowed').mockImplementation(async (...args: unknown[]) => args[1] !== 'claude-haiku');
        // The chat skips claude-haiku (unfit): the local model answers; the app and the agents still pick the first one
        expect(await tiers.profileFor('standard', starter, null, true)).toBe('default');
        expect(await tiers.profileFor('standard', starter)).toBe('cheap');
        // No fit model in the level: 503 model_not_fit, and the level says why
        useAI({ TIERS: { standard: ['cheap'], advanced: [] } });
        await expect(tiers.profileFor('standard', starter, null, true)).rejects.toMatchObject({ code: 'model_not_fit' });
        expect((await tiers.tiersFor(starter))[0]).toEqual({ tier: 'standard', available: false, reason: 'not_fit' });
        fit.mockRestore();
    });
});

describe('The margin of each plan counts the models it may reach', () => {
    const rates = [{ provider: '*', model: '*', input_per_million: 6000, output_per_million: 30_000, cached_input_per_million: null }];
    const row = (planId: number, credits: number, amount: number | null, advanced = 0) => ({
        plan_id: planId, code: `p${planId}`, name: `P${planId}`, credits, price_id: amount === null ? null : planId * 10, amount,
        currency: amount === null ? null : 'USD', type: amount === null ? null : 'recurring', period_count: null, advanced,
    });

    it('a free plan only the local model, a plan without the advanced AI never the advanced model', () => {
        useAI({ PRICES: { 'claude-sonnet': { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: '2026-12-01' }, 'claude-haiku': { INPUT_PER_MILLION: 1, OUTPUT_PER_MILLION: 5, SINCE: '2026-12-01' } } });
        const report = buildMarginReport(rates, [{ kind: 'pack', id: 1, name: 'Pack', credits: 10_000, amount: 1000, currency: 'USD' }], [
            row(1, 50_000, null),
            // US$ 9 with 10 000 credits: haiku costs at most US$ 1.67 (19 %), sonnet US$ 5 (56 %)
            row(2, 10_000, 900),
            row(3, 10_000, 900, 1),
        ]);
        const plans = Object.fromEntries(report.plans.map(p => [p.code, { ok: p.ok, advanced: p.advanced, freeOnly: p.freeOnly, cost: Math.round(p.maxAiCostUsd * 100) / 100 }]));
        expect(plans).toEqual({
            p1: { ok: true, advanced: false, freeOnly: true, cost: 0 },
            p2: { ok: true, advanced: false, freeOnly: false, cost: 1.67 },
            p3: { ok: false, advanced: true, freeOnly: false, cost: 5 },
        });
        // The top line still says the worst model of all (what the automatic payments risk)
        expect(report.worstUsdPerCredit).toBeCloseTo(0.0005);
    });
});

describe('The meter refuses a model out of the plan before holding anything', () => {
    it('a free plan with a paid model, a plan without the advanced AI with an advanced model: 403 model_not_in_plan', async () => {
        useAI({ FREE_PLAN_PAID_MODELS: 'never' });
        config.MODULES.credits = true;
        const reserve = jest.fn();
        const credits = { reserve, repository: { rateFor: jest.fn().mockResolvedValue({ inputPerMillion: 1000, outputPerMillion: 1000 }) } } as any;
        const margins = { statusOf: jest.fn().mockResolvedValue({ blocked: false, reason: null }) };
        const estimate = { provider: 'anthropic', model: 'claude-haiku', operation: 'chat', inputTokens: 10, maxOutputTokens: 10 } as any;
        const meter = (access: any) => new DatabaseCreditMeter(credits, margins as any, { accessOf: async () => access });

        const refused = await meter(accessOfPlan(plan('free', []))).reserve(estimate, { purpose: 'chat', userId: 'user-1' }).catch(error => error);
        expect(refused).toBeInstanceOf(AIError);
        expect(refused).toMatchObject({ code: 'model_not_in_plan' });
        expect(refused.message).toMatch(/free plan/);
        const advanced = await meter(accessOfPlan(plan('starter', [price(900)]))).reserve({ ...estimate, model: 'claude-sonnet' }, { purpose: 'chat', userId: 'user-1' }).catch(error => error);
        expect(advanced).toMatchObject({ code: 'model_not_in_plan' });
        expect(advanced.message).toMatch(/advanced AI/);
        expect(reserve).not.toHaveBeenCalled();
    });
});

describe('3.1.14: a free plan pays a model that costs money only with the credits it bought', () => {
    it('"packs": held only from the bought lots, or 402 without them; nothing is held for a model that costs nothing', async () => {
        useAI();
        config.MODULES.credits = true;
        const reserve = jest.fn().mockResolvedValue({ id: 7 });
        const credits = { reserve, repository: { rateFor: jest.fn().mockResolvedValue({ inputPerMillion: 1000, outputPerMillion: 1000 }) } } as any;
        const margins = { statusOf: jest.fn().mockResolvedValue({ blocked: false, reason: null }) };
        const estimate = { provider: 'anthropic', model: 'claude-haiku', operation: 'chat', inputTokens: 10, outputTokens: 10 } as any;
        const meter = (access: any) => new DatabaseCreditMeter(credits, margins as any, { accessOf: async () => access }, { assertSomeCredits: async () => undefined });
        const free = accessOfPlan(plan('free', []));

        const none = await meter(free).reserve(estimate, { purpose: 'chat', userId: 'user-1' }).catch(error => error);
        expect(none).toBeInstanceOf(AICreditsError);
        expect(none.message).toMatch(/bought in a pack/);
        expect(reserve).not.toHaveBeenCalled();

        await meter({ ...free, boughtCredits: 500 }).reserve(estimate, { purpose: 'chat', userId: 'user-1' });
        expect(reserve).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), 'chat', null, 'user-1', 'purchase', null);
        await meter({ ...free, boughtCredits: 500 }).reserve({ ...estimate, provider: 'ollama', model: 'qwen2.5:7b-instruct' }, { purpose: 'chat', userId: 'user-1' });
        expect(reserve).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), 'chat', null, 'user-1', null, null);
        await meter(accessOfPlan(plan('starter', [price(900)]))).reserve(estimate, { purpose: 'chat', userId: 'user-1' });
        expect(reserve).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), 'chat', null, 'user-1', null, null);
    });
});

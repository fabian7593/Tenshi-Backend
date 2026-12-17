import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { aiConfigProblems, paidModelProblems } from '@TenshiJS/ai/AIConfig';
import { checkPlanAi, creditValueOf, isStale, marginOf, minRateFor, ModelPrice, worstUsdPerCredit } from '@TenshiJS/ai/margin/MarginMath';
import { buildMarginReport, creditMonthsOf, resolveRate } from '@TenshiJS/ai/margin/MarginService';

/*
    3.1.2 "never at a loss", without a database: the value of a credit, the margin of a model, the
    smallest rate, the AI cost of a plan, and the report the platform reads (GET /ai/margins).
*/

const config = ConfigManager.getInstance().getConfig();
const SONNET: ModelPrice = { inputPerMillion: 3, outputPerMillion: 15, cachedInputPerMillion: 0.3, since: '2026-12-01' };
const rateOf = (input: number, output: number, cached: number | null = null) => ({ inputPerMillion: input, outputPerMillion: output, cachedInputPerMillion: cached });
const pack = (id: number, credits: number, amount: number, currency = 'USD') => ({ kind: 'pack' as const, id, name: `Pack ${id}`, credits, amount, currency });

describe('The value of a credit: the cheapest credit that is sold', () => {
    it('is the price per credit of the cheapest paid source; free sources do not count', () => {
        const value = creditValueOf([pack(1, 1000, 200), pack(2, 10_000, 1000), pack(3, 5000, 0)], {});
        expect(value.usdPerCredit).toBeCloseTo(0.001);
        expect(value.cheapest?.id).toBe(2);
        expect(value.unconverted).toEqual([]);
    });

    it('converts other currencies with AI.MARGIN.USD_RATES; one without a rate makes the value unknown', () => {
        // 10 000 colones (1 000 000 minor units) at 0.002 = US$ 20 for 10 000 credits
        expect(creditValueOf([pack(1, 10_000, 1_000_000, 'CRC')], { CRC: 0.002 }).usdPerCredit).toBeCloseTo(0.002);
        // A currency without decimals
        expect(creditValueOf([pack(1, 1000, 150, 'JPY')], { JPY: 0.0067 }).usdPerCredit).toBeCloseTo(0.001005);
        expect(creditValueOf([pack(1, 1000, 200), pack(2, 1000, 500, 'EUR')], {})).toEqual({ usdPerCredit: null, cheapest: null, unconverted: ['EUR'] });
        expect(creditValueOf([], {}).usdPerCredit).toBeNull();
    });
});

describe('The margin of a model', () => {
    it('is 1 - cost / charged, the smallest of the input, the output and the cached input', () => {
        expect(marginOf(SONNET, rateOf(6000, 30_000, 600), 0.001)).toBeCloseTo(0.5);
        // The output is the weak part
        expect(marginOf(SONNET, rateOf(6000, 20_000, 600), 0.001)).toBeCloseTo(0.25);
        // Without its own cached rate the cached input takes the input rate (a better margin)
        expect(marginOf(SONNET, rateOf(6000, 30_000), 0.001)).toBeCloseTo(0.5);
        // A cost given for 0 credits loses on every call
        expect(marginOf(SONNET, rateOf(0, 30_000), 0.001)).toBe(Number.NEGATIVE_INFINITY);
        // A local model costs nothing
        expect(marginOf(null, rateOf(0, 0), 0.001)).toBe(1);
    });

    it('the smallest rate that keeps 30 %, rounded up to whole credits', () => {
        expect(minRateFor(SONNET, 0.001, 0.3)).toEqual(rateOf(4286, 21_429, 429));
        expect(marginOf(SONNET, minRateFor(SONNET, 0.001, 0.3), 0.001)).toBeGreaterThanOrEqual(0.3);
        expect(minRateFor(null, 0.001, 0.3)).toEqual(rateOf(0, 0));
    });

    it('the most one credit can cost the platform', () => {
        expect(worstUsdPerCredit(SONNET, rateOf(6000, 30_000, 600))).toBeCloseTo(0.0005);
        expect(worstUsdPerCredit(null, rateOf(1, 1))).toBe(0);
        expect(worstUsdPerCredit(SONNET, rateOf(6000, 0))).toBe(Number.POSITIVE_INFINITY);
    });

    it('a price is to review when it is older than PRICE_REVIEW_DAYS or has no day', () => {
        const today = new Date('2026-12-13T12:00:00Z');
        expect(isStale('2026-12-01', 90, today)).toBe(false);
        expect(isStale('2026-08-01', 90, today)).toBe(true);
        expect(isStale(null, 90, today)).toBe(true);
        expect(isStale('2020-01-01', 0, today)).toBe(false);
    });
});

describe('A plan never gives more AI than it pays', () => {
    it('its credits in the most expensive model cost at most 35 % of the price of a period', () => {
        // US$ 29 a month, 20 000 credits at US$ 0.0005 each at worst = US$ 10 = 34.5 %
        expect(checkPlanAi(29, 20_000, 0.0005, 35)).toEqual(expect.objectContaining({ ok: true, maxAiCostUsd: 10 }));
        expect(checkPlanAi(29, 21_000, 0.0005, 35).ok).toBe(false);
    });

    it('a free plan only gives credits that cost nothing; a price without exchange rate cannot be checked', () => {
        expect(checkPlanAi(0, 5000, 0, 35).ok).toBe(true);
        expect(checkPlanAi(0, 5000, 0.0005, 35).ok).toBe(false);
        expect(checkPlanAi(null, 5000, 0.0005, 35).ok).toBe(false);
        expect(checkPlanAi(29, 0, 0.0005, 35).ok).toBe(true);
    });
});

describe('The report of the margins', () => {
    const saved = { ai: config.AI };
    afterEach(() => { config.AI = saved.ai; });

    function useAI(raw: Record<string, unknown>) {
        config.AI = normalizeAIConfig({ PROVIDER: 'ollama', MODEL: 'qwen2.5:7b-instruct', ...raw });
    }

    it('takes the rate of the model, then of its provider, then the default', () => {
        const rows = [
            { provider: '*', model: '*', input_per_million: 1, output_per_million: 2, cached_input_per_million: null },
            { provider: 'anthropic', model: '*', input_per_million: 3, output_per_million: 4, cached_input_per_million: null },
            { provider: 'anthropic', model: 'claude-sonnet', input_per_million: 5, output_per_million: 6, cached_input_per_million: 7 },
        ];
        expect(resolveRate(rows, 'anthropic', 'claude-sonnet')?.source).toBe('model');
        expect(resolveRate(rows, 'anthropic', 'claude-haiku')?.rate.inputPerMillion).toBe(3);
        expect(resolveRate(rows, 'ollama', 'qwen')?.source).toBe('default');
        expect(resolveRate([], 'ollama', 'qwen')).toBeNull();
    });

    it('a local model is active; a paid one is blocked without price, without credit value or below the margin', () => {
        useAI({
            PROFILES: { smart: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' }, cheap: { PROVIDER: 'anthropic', MODEL: 'claude-haiku' } },
            PRICES: { 'claude-sonnet': { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: '2026-12-01' } },
        });
        const rates = [
            { provider: '*', model: '*', input_per_million: 1000, output_per_million: 1000, cached_input_per_million: null },
            { provider: 'anthropic', model: 'claude-sonnet', input_per_million: 6000, output_per_million: 30_000, cached_input_per_million: null },
        ];
        const today = new Date('2026-12-13T00:00:00Z');
        const report = buildMarginReport(rates, [pack(1, 10_000, 1000)], [], today);
        const byModel = (model: string) => report.models.find(m => m.model === model)!;
        expect(report.creditValue.usdPerCredit).toBeCloseTo(0.001);
        expect(byModel('qwen2.5:7b-instruct')).toEqual(expect.objectContaining({ local: true, blocked: false, margin: 1 }));
        expect(byModel('claude-sonnet')).toEqual(expect.objectContaining({ blocked: false, rateSource: 'model', stale: false }));
        expect(byModel('claude-sonnet').margin).toBeCloseTo(0.5);
        expect(byModel('claude-haiku')).toEqual(expect.objectContaining({ blocked: true, reason: 'no_price' }));
        // The worst credit is the one of the model that is not blocked
        expect(report.worstUsdPerCredit).toBeCloseTo(0.0005);

        // A cheaper pack: every credit is worth less, and the margin of sonnet falls under 30 %
        const cheaper = buildMarginReport(rates, [pack(1, 10_000, 1000), pack(2, 10_000, 400)], [], today);
        expect(cheaper.models.find(m => m.model === 'claude-sonnet')).toEqual(expect.objectContaining({ blocked: true, reason: 'below_margin' }));
        // Nothing sold yet: the value of a credit is unknown
        expect(buildMarginReport(rates, [], [], today).models.find(m => m.model === 'claude-sonnet')?.reason).toBe('no_credit_value');
    });

    it('checks every plan with AI credits: paid per period, free, prepaid and paid once', () => {
        useAI({
            PROFILES: { smart: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' } },
            PRICES: { 'claude-sonnet': { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: '2026-12-01' } },
        });
        const rates = [{ provider: '*', model: '*', input_per_million: 6000, output_per_million: 30_000, cached_input_per_million: null }];
        const plan = (planId: number, credits: number, priceId: number | null, amount: number | null, type: string | null = 'recurring', periods: number | null = null) =>
            ({ plan_id: planId, code: `p${planId}`, name: `P${planId}`, credits, price_id: priceId, amount, currency: priceId === null ? null : 'USD', type, period_count: periods });
        const report = buildMarginReport(rates, [pack(1, 10_000, 1000)], [
            plan(1, 20_000, 11, 2900),
            plan(2, 30_000, 12, 2900),
            plan(3, 5000, null, null),
            plan(4, 20_000, 14, 8700, 'prepaid', 3),
            plan(5, 1000, 15, 50_000, 'lifetime'),
        ]);
        const ok = Object.fromEntries(report.plans.map(p => [p.code, p.ok]));
        // 3.1.4: the free plan p3 only uses the local model (its customers never reach claude-sonnet): safe
        expect(ok).toEqual({ p1: true, p2: false, p3: true, p4: true, p5: false });
        expect(report.plans.find(p => p.code === 'p5')?.lifetime).toBe(true);
    });

    it('3.1.27: a period longer than a month pays its credits every month, so a cheap year is not safe because it is a big number', () => {
        useAI({
            PROFILES: { smart: { PROVIDER: 'anthropic', MODEL: 'claude-sonnet' } },
            PRICES: { 'claude-sonnet': { INPUT_PER_MILLION: 3, OUTPUT_PER_MILLION: 15, SINCE: '2026-12-01' } },
        });
        const rates = [{ provider: '*', model: '*', input_per_million: 6000, output_per_million: 30_000, cached_input_per_million: null }];
        // 20 000 credits cost at most US$10: 34 % of a month of 29.00
        const price = (id: number, amount: number, interval: string, count: number, periods: number | null = null) =>
            ({ plan_id: id, code: `p${id}`, name: `P${id}`, credits: 20_000, price_id: id, amount, currency: 'USD', type: periods === null ? 'recurring' : 'prepaid',
               period_count: periods, interval, interval_count: count });
        const report = buildMarginReport(rates, [pack(1, 10_000, 1000)], [
            price(1, 2900, 'month', 1),
            price(2, 29_000, 'year', 1),
            price(3, 34_800, 'year', 1),
            price(4, 17_400, 'month', 6),
            price(5, 14_000, 'month', 6),
            price(6, 34_800, 'month', 6, 2),
        ]);
        expect(report.plans.map(p => [p.code, p.priceUsd, p.ok])).toEqual([
            ['p1', 29, true], ['p2', 24.16, false], ['p3', 29, true], ['p4', 29, true], ['p5', 23.33, false], ['p6', 29, true],
        ]);
        // The value of a credit is also the one of a month: the year of p2 sells them cheaper than the month of p1
        const value = buildMarginReport(rates, [], [price(1, 2900, 'month', 1), price(2, 29_000, 'year', 1)]).creditValue;
        expect(value.usdPerCredit).toBeCloseTo(24.16 / 20_000, 8);
        expect([creditMonthsOf('day', 30), creditMonthsOf('week', 4), creditMonthsOf('week', 9), creditMonthsOf('month', 6), creditMonthsOf('year', 1), creditMonthsOf(null, null)])
            .toEqual([1, 1, 3, 6, 12, 1]);
    });

    it('a free plan with only local models gives its credits safely', () => {
        useAI({});
        const report = buildMarginReport([{ provider: '*', model: '*', input_per_million: 1000, output_per_million: 1000, cached_input_per_million: null }], [], [
            { plan_id: 1, code: 'free', name: 'Free', credits: 5000, price_id: null, amount: null, currency: null, type: null, period_count: null },
        ]);
        expect(report.plans[0].ok).toBe(true);
        expect(report.models.every(m => !m.blocked)).toBe(true);
    });
});

describe('The settings of the margins', () => {
    it('have safe defaults, and a value out of range stops the start', () => {
        const ai = normalizeAIConfig({});
        expect(ai.MARGIN).toEqual({ MIN_PERCENT: 30, PLAN_MAX_PERCENT: 35, PRICE_REVIEW_DAYS: 90, USD_RATES: {} });
        expect(aiConfigProblems(ai)).toEqual([]);
        const wrong = aiConfigProblems(normalizeAIConfig({
            MARGIN: { MIN_PERCENT: 120, PLAN_MAX_PERCENT: 0, USD_RATES: { crc: 0.002, EURO: 1 } },
            PRICES: { m: { INPUT_PER_MILLION: -1, OUTPUT_PER_MILLION: 2, SINCE: '2026-13-01' } },
        }));
        expect(wrong).toEqual([
            'AI.MARGIN.MIN_PERCENT must be a number from 0 to 95 (it is 120)',
            'AI.MARGIN.PLAN_MAX_PERCENT must be a number from 1 to 100 (it is 0)',
            'AI.MARGIN.USD_RATES.EURO must be the US dollars of one unit of a currency of 3 letters, more than 0 (it is 1)',
            'AI.PRICES.m.INPUT_PER_MILLION must be a number of US dollars, 0 or more (it is -1)',
            'AI.PRICES.m.SINCE must be a day written YYYY-MM-DD (it is "2026-13-01")',
        ]);
    });

    it('with the module credits, a paid model needs its price; a local one does not', () => {
        expect(paidModelProblems(normalizeAIConfig({ PROVIDER: 'ollama', MODEL: 'qwen' }))).toEqual([]);
        const problems = paidModelProblems(normalizeAIConfig({ PROVIDER: 'ollama', MODEL: 'qwen', PROFILES: { smart: { PROVIDER: 'openai', MODEL: 'gpt-x' } } }));
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(/^AI\.PRICES\.gpt-x is missing: openai\/gpt-x is paid/);
    });
});

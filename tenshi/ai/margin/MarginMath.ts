import { CreditRate } from "tenshi/credits/CreditMath";
import { currencyDecimals } from "tenshi/payments/Money";

/*
    3.1.2 "never at a loss": the arithmetic, without the database.

    A credit is sold at the price of the cheapest credit the SaaS sells (the cheapest pack, or the
    paid plan that gives the most credits per dollar): that is the value of one credit (usdPerCredit).
    The real cost of a model is its price per million tokens in US dollars (AI.PRICES). The margin of
    a model is the one of the gross margin of the industry:

        margin = 1 - cost / charged        charged = credits per million (the rate) x usdPerCredit

    It is checked for the input, the output and the cached input of the model (the smallest one is
    the margin of the model). A plan gives away AI when its credits, all spent in the most expensive
    model it may use, cost more than PLAN_MAX_PERCENT of its price.
*/

/** What the provider charges for a model, in US dollars per million tokens (AI.PRICES.<model>). */
export interface ModelPrice {
    inputPerMillion: number;
    outputPerMillion: number;
    /** null = the cached input costs as the input */
    cachedInputPerMillion: number | null;
    /** The day the price was checked (YYYY-MM-DD), null when the configuration does not say */
    since: string | null;
}

/** Something that sells credits: a pack, or a paid plan for each of its periods. */
export interface CreditSource {
    kind: "pack" | "plan";
    id: number;
    name: string;
    credits: number;
    /** Minor units of [currency] */
    amount: number;
    currency: string;
}

export interface CreditValue {
    /** What one credit brings at the least, in US dollars (null when no credit is sold, or one source has no exchange rate) */
    usdPerCredit: number | null;
    /** The source of that price */
    cheapest: CreditSource | null;
    /** The currencies of sources that have no rate in AI.MARGIN.USD_RATES */
    unconverted: string[];
}

/** The US dollars of [amount] minor units of [currency] (null when the currency has no rate). */
export function usdOf(amount: number, currency: string, usdRates: Record<string, number>): number | null {
    const code = currency.toUpperCase();
    const rate = code === "USD" ? 1 : usdRates[code];
    if (rate === undefined || !(rate > 0)) return null;
    return amount / 10 ** currencyDecimals(code) * rate;
}

/**
 * The value of one credit: the price per credit of the cheapest source that is paid. A free source
 * (a free plan, a pack at 0) is left out: its credits must only reach zero-cost models (rule 4). A
 * paid source in a currency without an exchange rate makes the value unknown: the cheapest credit
 * cannot be known, so nothing is sold below it by mistake.
 */
export function creditValueOf(sources: CreditSource[], usdRates: Record<string, number>): CreditValue {
    let cheapest: CreditSource | null = null;
    let usdPerCredit: number | null = null;
    const unconverted = new Set<string>();
    for (const source of sources) {
        if (source.credits <= 0 || source.amount <= 0) continue;
        const usd = usdOf(source.amount, source.currency, usdRates);
        if (usd === null) {
            unconverted.add(source.currency.toUpperCase());
            continue;
        }
        const perCredit = usd / source.credits;
        if (usdPerCredit === null || perCredit < usdPerCredit) {
            usdPerCredit = perCredit;
            cheapest = source;
        }
    }
    return unconverted.size > 0
        ? { usdPerCredit: null, cheapest: null, unconverted: [...unconverted].sort() }
        : { usdPerCredit, cheapest, unconverted: [] };
}

/** The three parts of a call, with the price and the rate of each. */
function parts(price: ModelPrice, rate: CreditRate): Array<{ cost: number; credits: number }> {
    return [
        { cost: price.inputPerMillion, credits: rate.inputPerMillion },
        { cost: price.outputPerMillion, credits: rate.outputPerMillion },
        { cost: price.cachedInputPerMillion ?? price.inputPerMillion, credits: rate.cachedInputPerMillion ?? rate.inputPerMillion },
    ];
}

/** Whether the model costs nothing (a local model, or a price of 0). */
export function isFree(price: ModelPrice | null): boolean {
    return price === null || parts(price, { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: null }).every(part => part.cost <= 0);
}

/**
 * The margin of a model, from 0 to 1 (1 = it costs nothing). A part with a cost that the rate gives
 * for 0 credits is -Infinity: it loses money on every call.
 */
export function marginOf(price: ModelPrice | null, rate: CreditRate, usdPerCredit: number): number {
    if (isFree(price)) return 1;
    let margin = 1;
    for (const part of parts(price!, rate)) {
        if (part.cost <= 0) continue;
        const charged = part.credits * usdPerCredit;
        margin = Math.min(margin, charged <= 0 ? Number.NEGATIVE_INFINITY : 1 - part.cost / charged);
    }
    return margin;
}

/** The smallest rate (credits per million, whole) that keeps [minMargin] (0..1) with [price]. */
export function minRateFor(price: ModelPrice | null, usdPerCredit: number, minMargin: number): CreditRate {
    const needed = (cost: number) => cost <= 0 ? 0 : Math.ceil(cost / (usdPerCredit * (1 - minMargin)) - 1e-9);
    if (price === null) return { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: null };
    return {
        inputPerMillion: needed(price.inputPerMillion),
        outputPerMillion: needed(price.outputPerMillion),
        cachedInputPerMillion: price.cachedInputPerMillion === null ? null : needed(price.cachedInputPerMillion),
    };
}

/** The most one credit spent in this model costs the platform, in US dollars (Infinity: a cost for 0 credits). */
export function worstUsdPerCredit(price: ModelPrice | null, rate: CreditRate): number {
    if (isFree(price)) return 0;
    let worst = 0;
    for (const part of parts(price!, rate)) {
        if (part.cost <= 0) continue;
        worst = Math.max(worst, part.credits <= 0 ? Number.POSITIVE_INFINITY : part.cost / part.credits);
    }
    return worst;
}

/** Whether a price was checked more than [reviewDays] days before [today] (or never said when). */
export function isStale(since: string | null, reviewDays: number, today: Date): boolean {
    if (since === null) return true;
    const checked = Date.parse(`${since}T00:00:00Z`);
    if (Number.isNaN(checked)) return true;
    return reviewDays > 0 && today.getTime() - checked > reviewDays * 24 * 60 * 60 * 1000;
}

/** What a plan may cost in AI each time it gives its credits (a month at most), against its price. */
export interface PlanAiCheck {
    /** The price of one period (of a month of it, when the period is longer), in US dollars (0 = free; null = in a currency without exchange rate) */
    priceUsd: number | null;
    credits: number;
    /** Every credit spent in the most expensive model the plan may use */
    maxAiCostUsd: number;
    /** maxAiCostUsd against the price, from 0 to 100 (null for a free plan or an unknown price) */
    percent: number | null;
    ok: boolean;
}

/**
 * Rule 4: the credits of a period of a plan (of a month, in a longer one), spent in the most expensive model it may use
 * ([worstPerCredit] US dollars a credit), cost at most [maxPercent] of the price of that period.
 * A free plan may only give credits that cost nothing.
 */
export function checkPlanAi(priceUsd: number | null, credits: number, worstPerCredit: number, maxPercent: number): PlanAiCheck {
    const maxAiCostUsd = credits * worstPerCredit;
    if (credits <= 0 || maxAiCostUsd === 0) {
        return { priceUsd, credits, maxAiCostUsd: 0, percent: priceUsd !== null && priceUsd > 0 ? 0 : null, ok: true };
    }
    if (priceUsd === null) return { priceUsd, credits, maxAiCostUsd, percent: null, ok: false };
    if (priceUsd <= 0) return { priceUsd, credits, maxAiCostUsd, percent: null, ok: false };
    const percent = maxAiCostUsd / priceUsd * 100;
    return { priceUsd, credits, maxAiCostUsd, percent, ok: percent <= maxPercent + 1e-9 };
}

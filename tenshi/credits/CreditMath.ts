import { AIUsage } from "tenshi/ai/AITypes";

/*
    The arithmetic of the credits, without the database: whole numbers only, with BigInt
    where a product could pass the safe range of a JavaScript number.
*/

/** What one million tokens of a model cost in credits (a row of ai_credit_rates). */
export interface CreditRate {
    inputPerMillion: number;
    outputPerMillion: number;
    /** null = cached input tokens cost as normal input */
    cachedInputPerMillion: number | null;
}

/**
 * The credits of [usage] with [rate], rounded UP: a call that used tokens of a model with a price
 * never costs 0. The cached part of the input (when the provider reports it) uses its own rate.
 */
export function creditsOf(rate: CreditRate, usage: Pick<AIUsage, "inputTokens" | "outputTokens" | "cachedInputTokens">): number {
    const cached = BigInt(Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens));
    const total = (BigInt(usage.inputTokens) - cached) * BigInt(rate.inputPerMillion) +
        cached * BigInt(rate.cachedInputPerMillion ?? rate.inputPerMillion) +
        BigInt(usage.outputTokens) * BigInt(rate.outputPerMillion);
    return Number((total + 999_999n) / 1_000_000n);
}

/** The tokens a model reads for each one it writes in a usual question (the conversation and the sources go in every time). */
const READ_PER_WRITTEN = 3;

/**
 * 3.2.2: how many times [rate] costs what [base] costs, for a usual question: 1 = the same, 4 = four times as much. With one
 * decimal under 10 and none above; null when [base] is free, so there is nothing to compare with.
 */
export function relativeCost(rate: CreditRate, base: CreditRate): number | null {
    const blend = ({ inputPerMillion, outputPerMillion }: CreditRate) => inputPerMillion * READ_PER_WRITTEN + outputPerMillion;
    if (blend(base) <= 0) return null;
    const times = blend(rate) / blend(base);
    return times >= 10 ? Math.round(times) : Math.round(times * 10) / 10;
}

/**
 * The credits of a pack a refund takes back (the rule, see tenshi/credits/CreditService.ts): the
 * share of the pack that the refund is of the payment, rounded UP (a full refund takes the whole
 * pack). The caller never takes more than what is left unused.
 */
export function refundShare(packCredits: number, paymentAmount: number, refundAmount: number): number {
    const share = (BigInt(packCredits) * BigInt(refundAmount) + BigInt(paymentAmount) - 1n) / BigInt(paymentAmount);
    return Number(share);
}

/** A lot with credits left. */
export interface LotLeft {
    id: number;
    remaining: number;
}

/**
 * How [amount] credits are taken from [lots] (already in order: the ones that expire first, the
 * ones that never expire last): [{ id, take }] for each lot that gives something.
 */
export function takePlan(lots: LotLeft[], amount: number): Array<{ id: number; take: number }> {
    const plan: Array<{ id: number; take: number }> = [];
    let left = amount;
    for (const lot of lots) {
        if (left === 0) break;
        const take = Math.min(left, lot.remaining);
        plan.push({ id: lot.id, take });
        left -= take;
    }
    return plan;
}

//*************************************** */
//   3.1.3: months of a long period, rollover and trials
//*************************************** */

/** [date] plus [months] months (UTC); a day the month does not have becomes its last day (Jan 31 + 1 = Feb 28 or 29). */
export function addMonths(date: Date, months: number): Date {
    const result = new Date(date.getTime());
    const day = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + months);
    const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(day, last));
    return result;
}

/** How many monthly parts a period has: 1 for a month or less, 12 for a year (an annual plan gets its credits every month). */
export function monthsIn(start: Date, end: Date): number {
    let months = 1;
    while (months < 1200 && addMonths(start, months).getTime() < end.getTime()) months++;
    return months;
}

/** The part [index] (0 = the first) of the period from [start] to [end]: it ends a month later, or at the end of the period. */
export function monthSlot(start: Date, end: Date, index: number): { from: Date; to: Date } {
    const from = addMonths(start, index);
    const next = addMonths(start, index + 1);
    return { from, to: next.getTime() < end.getTime() ? next : end };
}

/** The parts of the period that already began at [now] (at least the first one). */
export function startedSlots(start: Date, end: Date, now: Date): number {
    const total = monthsIn(start, end);
    let started = 1;
    while (started < total && addMonths(start, started).getTime() <= now.getTime()) started++;
    return started;
}

/** What passes to the next period: what is free, up to what the plan keeps minus what it already carries. */
export function carryOf(free: number, keep: number, alreadyCarried: number): number {
    return Math.max(0, Math.min(free, keep - alreadyCarried));
}

/**
 * The credits of a free trial: all of the plan while the most expensive model costs nothing, else as many
 * as [budgetUsd] pays at [worstUsdPerCredit] (CREDITS.TRIAL_AI_BUDGET_USD, 0 by default: none).
 */
export function trialCredits(planCredits: number, budgetUsd: number, worstUsdPerCredit: number): number {
    if (!(worstUsdPerCredit > 0)) return planCredits;
    if (!Number.isFinite(worstUsdPerCredit)) return 0;
    return Math.max(0, Math.min(planCredits, Math.floor(budgetUsd / worstUsdPerCredit + 1e-9)));
}

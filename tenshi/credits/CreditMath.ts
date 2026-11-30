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

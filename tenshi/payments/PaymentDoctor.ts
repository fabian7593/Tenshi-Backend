import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    npm run tenshi config check -- --online: the checks that need the provider (and the plans of the database). It is the only part of
    config check that makes HTTP calls, and only with the keys of the provider set. Names and ids only: never a key.

      PayPal    every active price with PROVIDER_PRICE_IDS.PAYPAL is compared with its plan at PayPal (GET /v1/billing/plans/:id): the
                plan must be ACTIVE, its trial cycle as long as the trial_days of the price and, for a per-seat price, take a quantity. The same check runs when a
                subscription is created (a mismatch answers 400 plan_trial_mismatch instead of charging on another date).
*/

/** A price as the check needs it (the columns of plan_prices). */
export interface PriceToCheck {
    id: number;
    trial_days: number;
    /** 2.1r: 1 (or true) = the amount is per person, so the plan of the provider must take a quantity */
    per_seat?: number | boolean;
    provider_price_ids: string | null;
    status: string;
}

/** The problems found online (one line each, with the price id and the plan id of the provider). */
export async function onlinePaymentProblems(prices: PriceToCheck[]): Promise<{ problems: string[]; notes: string[] }> {
    const problems: string[] = [];
    const notes: string[] = [];
    const settings = ConfigManager.getInstance().getConfig().PAYMENTS?.PROVIDERS ?? {};
    const paypal = Object.entries(settings).find(([name]) => name.toLowerCase() === "paypal")?.[1] as any;
    if (!paypal || paypal.ENABLED !== true || String(paypal.CLIENT_ID ?? "") === "" || String(paypal.CLIENT_SECRET ?? "") === "") {
        notes.push("PayPal is off or has no keys: its plans were not compared with the prices");
        return { problems, notes };
    }
    if (String(paypal.RENEWAL ?? "manual").toLowerCase() !== "automatic") {
        notes.push('PayPal RENEWAL is "manual": no PayPal plan is used, nothing to compare');
        return { problems, notes };
    }
    const provider = PaymentProviderFactory.forName("paypal");
    for (const price of prices.filter(item => item.status === "active")) {
        let ids: Record<string, string> = {};
        try {
            ids = price.provider_price_ids ? JSON.parse(price.provider_price_ids) : {};
        } catch {
            continue;
        }
        const planId = String(ids.PAYPAL ?? "").trim();
        if (planId === "" || !provider.trialCycleProblem) continue;
        try {
            const problem = await provider.trialCycleProblem(planId, Number(price.trial_days), Number(price.per_seat) === 1);
            if (problem !== null) problems.push(`price ${price.id}: ${problem}`);
            else notes.push(`price ${price.id}: the PayPal plan ${planId} matches`);
        } catch (error) {
            problems.push(`price ${price.id}: PayPal plan ${planId} could not be read (${error instanceof Error ? error.message : "error"})`);
        }
    }
    return { problems, notes };
}

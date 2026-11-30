import ConfigManager from "tenshi/config/ConfigManager";
import { toDecimalString } from "tenshi/payments/Money";
import { metricPeriod } from "tenshi/billing/Periods";
import { CatalogPlan, CatalogPrice, CatalogSnapshot, getPlanCatalog } from "tenshi/billing/PlanCatalog";

/*
    The plans as the rest of billing asks for them (: they live in the database, read through
    the cache of tenshi/billing/PlanCatalog.ts; PLANS.CATALOG of the configuration is gone):

        await getPlan("pro")                         the plan (active or archived), or null
        purchasePrice(plan, priceId)                 the active price to sell (null: it cannot be bought)
        await limitOf("free", "matches_per_week")    2 (null = no limit)
        await hasBetterPlan("free", "matches_per_week")   another plan for sale allows more (402 "upgrade")
*/

/** A plan code: lower case letters, digits, "_" or "-" (at most 50). */
export const PLAN_CODE = /^[a-z0-9][a-z0-9_-]{0,49}$/;

/** The plans in use (the cache of the database). */
export function planCatalog(): Promise<CatalogSnapshot> {
    return getPlanCatalog().snapshot();
}

/** The plan [code] (active or archived: the subscriptions on an archived plan keep it); null otherwise. */
export async function getPlan(code: string | null | undefined): Promise<CatalogPlan | null> {
    if (!code) return null;
    return (await planCatalog()).byCode.get(code) ?? null;
}

/** The price [id] (active or archived), or null. */
export async function getPrice(id: number | null | undefined): Promise<CatalogPrice | null> {
    if (id === null || id === undefined) return null;
    return (await planCatalog()).pricesById.get(Number(id)) ?? null;
}

/** The plan of every owner without a subscription (the one marked is_default), or null. */
export async function defaultPlanCode(): Promise<string | null> {
    return (await planCatalog()).defaultPlan?.code ?? null;
}

/** The prices of [plan] that are still sold. */
export function activePrices(plan: CatalogPlan): CatalogPrice[] {
    return plan.prices.filter(price => price.status === "active");
}

/**
 * The price to sell of [plan]: [priceId] when it is one of its active prices, or (without
 * [priceId]) its first active paid price. null = it cannot be bought that way.
 */
export function purchasePrice(plan: CatalogPlan, priceId: number | null = null): CatalogPrice | null {
    const prices = activePrices(plan).filter(price => price.amount > 0);
    if (priceId !== null) return prices.find(price => price.id === priceId) ?? null;
    return prices[0] ?? null;
}

/** Whether a user can buy [plan]: active, public and with an active paid price. */
export function isPurchasable(plan: CatalogPlan | null): boolean {
    return plan !== null && plan.status === "active" && plan.isPublic && purchasePrice(plan) !== null;
}

/** The limit of [metric] in the plan [code] (null = no limit, also for an unknown plan). */
export async function limitOf(code: string | null, metric: string): Promise<number | null> {
    const plan = await getPlan(code);
    const limit = plan?.limits[metric];
    return limit === undefined ? null : limit;
}

/** Whether another plan for sale allows more of [metric] than [code] (then a 402 says "upgrade"). */
export async function hasBetterPlan(code: string | null, metric: string): Promise<boolean> {
    const current = await limitOf(code, metric);
    if (current === null) return false;
    return (await planCatalog()).plans.some(other => other.code !== code && isPurchasable(other) &&
        (other.limits[metric] === undefined || other.limits[metric] > current));
}

/** A price as the API answers it (never the ids of the providers). */
export function priceToResponse(price: CatalogPrice): Record<string, unknown> {
    return {
        id: price.id, type: price.type, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency),
        currency: price.currency, interval: price.interval, interval_count: price.intervalCount, period_count: price.periodCount,
        trial_days: price.trialDays, status: price.status,
    };
}

/**
 * A plan as GET /plans answers it: its active prices, and (as before 2.0) the fields of its
 * first price at the top (price, currency, interval, trial_days; 0 for a free plan without prices).
 */
export function planToResponse(plan: CatalogPlan): Record<string, unknown> {
    const prices = activePrices(plan);
    const main = purchasePrice(plan) ?? prices[0] ?? null;
    const currency = main?.currency ?? ConfigManager.getInstance().getConfig().PAYMENTS.DEFAULT_CURRENCY;
    return {
        id: plan.id,
        code: plan.code,
        name: plan.name,
        description: plan.description,
        price: main?.amount ?? 0,
        price_display: toDecimalString(main?.amount ?? 0, currency),
        currency,
        interval: main?.interval ?? null,
        trial_days: main?.trialDays ?? 0,
        prices: prices.map(priceToResponse),
        features: [...plan.features],
        limits: Object.entries(plan.limits).map(([metric, limit]) => ({ metric, limit, period: metricPeriod(metric) })),
        credits: Object.entries(plan.credits).map(([type, credits]) => ({ type, credits })),
        is_default: plan.isDefault,
    };
}

/** The active, public plans (GET /plans). */
export async function listPublicPlans(): Promise<Array<Record<string, unknown>>> {
    return (await planCatalog()).plans.filter(plan => plan.isPublic && plan.status === "active").map(planToResponse);
}

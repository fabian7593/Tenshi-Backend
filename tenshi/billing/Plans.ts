import ConfigManager from "tenshi/config/ConfigManager";
import { toDecimalString } from "tenshi/payments/Money";
import { metricPeriod } from "tenshi/billing/Periods";
import { CatalogPlan, CatalogPrice, CatalogSnapshot, getPlanCatalog } from "tenshi/billing/PlanCatalog";
import { SEATS_METRIC, seatPricingAvailable } from "tenshi/billing/SeatPricing";
import type { Language } from "tenshi/i18n/Languages";
import { defaultLanguage } from "tenshi/i18n/ActiveLanguages";
import { creditTypeText, featureText, limitText } from "tenshi/billing/PlanOptions";
import { textIn } from "tenshi/i18n/Translations";

/*
    The plans as the rest of billing asks for them (: they live in the database, read through
    the cache of tenshi/billing/PlanCatalog.ts; PLANS.CATALOG of the configuration is gone):

        await getPlan("pro")                         the plan (active or archived), or null
        purchasePrice(plan, priceId)                 the active price to sell (null: it cannot be bought)
        await limitOf("free", "exports_per_month")   5 (null = no limit)
        await hasBetterPlan("free", "exports_per_month")  another plan for sale allows more (402 "upgrade")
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

/** Whether [price] can be sold now: it is active and, when it is per seat, the app has seats (multi-tenant mode with TENANCY.SEATS). */
export function isPriceOnSale(price: CatalogPrice): boolean {
    return price.status === "active" && (!price.perSeat || seatPricingAvailable());
}

/** The prices of [plan] that are still sold. */
export function activePrices(plan: CatalogPlan): CatalogPrice[] {
    return plan.prices.filter(isPriceOnSale);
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

/**
 * Whether another plan for sale allows more of [metric] than [code] (then a 402 says "upgrade"). [limit]: the limit the owner has when it
 * is not the one of its plan (the seats a company bought). A plan sold by seat allows as many members as the company buys.
 */
export async function hasBetterPlan(code: string | null, metric: string, limit: number | null = null): Promise<boolean> {
    const current = limit ?? await limitOf(code, metric);
    if (current === null) return false;
    return (await planCatalog()).plans.some(other => other.code !== code && isPurchasable(other) &&
        (other.limits[metric] === undefined || other.limits[metric] > current ||
         (metric === SEATS_METRIC && activePrices(other).some(price => price.perSeat && price.amount > 0))));
}

/** A price as the API answers it (never the ids of the providers). per_seat: the amount is of one person per period. */
export function priceToResponse(price: CatalogPrice): Record<string, unknown> {
    return {
        id: price.id, type: price.type, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency), per_seat: price.perSeat,
        currency: price.currency, interval: price.interval, interval_count: price.intervalCount, period_count: price.periodCount,
        trial_days: price.trialDays, status: price.status,
    };
}

/**
 * A plan as GET /plans answers it: its name and description in [language] (null: the original, for the console), its active prices, and (as
 * before 2.0) the fields of its first price at the top (price, per_seat, currency, interval, trial_days; 0 for a free plan without prices).
 */
export function planToResponse(plan: CatalogPlan, language: Language | null): Record<string, unknown> {
    const names = language ?? defaultLanguage();
    const prices = activePrices(plan);
    const main = purchasePrice(plan) ?? prices[0] ?? null;
    const currency = main?.currency ?? ConfigManager.getInstance().getConfig().PAYMENTS.DEFAULT_CURRENCY;
    return {
        id: plan.id,
        code: plan.code,
        ...textIn(plan, language),
        price: main?.amount ?? 0,
        price_display: toDecimalString(main?.amount ?? 0, currency),
        per_seat: main?.perSeat ?? false,
        currency,
        interval: main?.interval ?? null,
        trial_days: main?.trialDays ?? 0,
        prices: prices.map(priceToResponse),
        features: [...plan.features],
        // Their names for people (GET /plan/options): the price page of an application shows its own features with the words it declared
        feature_names: Object.fromEntries(plan.features.flatMap(code => {
            const name = featureText(code, names)?.name;
            return name ? [[code, name]] : [];
        })),
        limits: Object.entries(plan.limits).map(([metric, limit]) => ({ metric, limit, period: metricPeriod(metric), name: limitText(metric, names)?.name ?? null })),
        // 3.1.3: rollover_max, the most unused credits that pass to the next period (0 = they expire); overage_max, the most used and paid later
        credits: Object.entries(plan.credits).map(([type, credits]) => ({ type, credits, name: creditTypeText(type, names)?.name ?? null, rollover_max: plan.creditsRollover?.[type] ?? 0,
                                                                        overage_max: plan.creditsOverage?.[type] ?? 0 })),
        is_default: plan.isDefault,
    };
}

/** The active, public plans with their texts in [language] (GET /plans). */
export async function listPublicPlans(language: Language | null): Promise<Array<Record<string, unknown>>> {
    return (await planCatalog()).plans.filter(plan => plan.isPublic && plan.status === "active").map(plan => planToResponse(plan, language));
}

/** The name of the plan [code] in [language] (null: the original), or null when there is no such plan. */
export async function planNameOf(code: string | null | undefined, language: Language | null): Promise<string | null> {
    const plan = await getPlan(code);
    return plan ? textIn(plan, language).name : null;
}

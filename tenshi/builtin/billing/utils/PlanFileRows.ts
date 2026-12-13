import { EntityManager } from "typeorm";
import { formatAmount } from "@TenshiJS/payments/Money";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { parseTranslations, storedTranslations } from "@TenshiJS/i18n/Translations";
import { PlanInput, PriceInput } from "@TenshiJS/builtin/billing/validations/PlanValidations";
import { CouponInput } from "@TenshiJS/builtin/billing/validations/CouponValidations";

/*
    The two shapes of plans.json (tenshi/billing/PlanFile.ts): the rows of the database with the names the parsers of the API use, so the
    file and the database can be compared field by field, and the same rows as the file writes them (plans export).
*/

/** A price as the database has it. */
export type StoredPrice = PriceInput & { id: number };

/** A plan as the database has it, with its active prices. */
export interface StoredPlan extends Record<string, unknown> {
    id: number;
    code: string;
    name: string;
    description: string | null;
    translations: unknown;
    isPublic: boolean;
    isDefault: boolean;
    sortOrder: number;
    status: string;
    deleted: boolean;
    limits: Record<string, number>;
    features: string[];
    credits: Record<string, number>;
    creditsRollover: Record<string, number>;
    creditsOverage: Record<string, number>;
    prices: StoredPrice[];
}

/** A coupon as the database has it. */
export type StoredCoupon = Required<Omit<CouponInput, "applies_to_prices">> & { id: number; status: string; deleted: boolean; limitedToPrices: boolean };

/** Whether a tinyint (or a boolean) of the database is on. */
export const isOn = (value: unknown): boolean => value === true || Number(value) === 1;

const numberOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** A list kept as JSON text; [] when there is none. */
export function jsonList(value: unknown): string[] {
    try {
        const list = JSON.parse(String(value ?? "[]"));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/** Every plan, also the archived and deleted ones (their codes are taken), with their active prices. */
export async function storedPlans(manager: EntityManager): Promise<StoredPlan[]> {
    const plans: any[] = await manager.query("SELECT * FROM plans ORDER BY sort_order, id");
    const prices: any[] = await manager.query("SELECT * FROM plan_prices WHERE is_deleted = 0 ORDER BY id");
    const limits: any[] = await manager.query("SELECT * FROM plan_limits WHERE is_deleted = 0 ORDER BY id");
    const features: any[] = await manager.query("SELECT * FROM plan_features WHERE is_deleted = 0 ORDER BY id");
    const credits: any[] = await manager.query("SELECT * FROM plan_credits WHERE is_deleted = 0 ORDER BY id");
    const of = (rows: any[], plan: any): any[] => rows.filter(row => Number(row.plan_id) === Number(plan.id));
    return plans.map(plan => ({
        id: Number(plan.id), code: String(plan.code), name: String(plan.name), description: plan.description ?? null, translations: plan.translations,
        isPublic: isOn(plan.is_public), isDefault: isOn(plan.is_default), sortOrder: Number(plan.sort_order), status: String(plan.status), deleted: isOn(plan.is_deleted),
        limits: Object.fromEntries(of(limits, plan).map(row => [row.metric, Number(row.limit_value)])),
        features: of(features, plan).map(row => String(row.feature)).sort(),
        credits: Object.fromEntries(of(credits, plan).map(row => [row.credit_type, Number(row.credits)])),
        creditsRollover: Object.fromEntries(of(credits, plan).filter(row => Number(row.rollover_max ?? 0) > 0).map(row => [row.credit_type, Number(row.rollover_max)])),
        creditsOverage: Object.fromEntries(of(credits, plan).filter(row => Number(row.overage_max ?? 0) > 0).map(row => [row.credit_type, Number(row.overage_max)])),
        prices: of(prices, plan).filter(row => row.status === "active").sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map(storedPrice),
    }));
}

function storedPrice(row: any): StoredPrice {
    let ids: Record<string, string> | null = null;
    try { ids = row.provider_price_ids ? JSON.parse(row.provider_price_ids) : null; } catch { ids = null; }
    return {
        id: Number(row.id), type: row.type, amount: Number(row.amount), perSeat: isOn(row.per_seat), currency: String(row.currency), interval: row.interval ?? null,
        intervalCount: Number(row.interval_count), periodCount: numberOrNull(row.period_count), trialDays: Number(row.trial_days), providerPriceIds: ids, sortOrder: Number(row.sort_order),
    };
}

/** Every coupon, also the archived and deleted ones (their codes are taken). */
export async function storedCoupons(manager: EntityManager): Promise<StoredCoupon[]> {
    return (await manager.query("SELECT * FROM coupons ORDER BY id")).map((row: any): StoredCoupon => ({
        id: Number(row.id), code: String(row.code), name: String(row.name), status: String(row.status), deleted: isOn(row.is_deleted),
        discount_type: row.discount_type, percent_off: numberOrNull(row.percent_off), amount_off: numberOrNull(row.amount_off), currency: row.currency ?? null,
        duration: row.duration, duration_periods: numberOrNull(row.duration_periods), max_redemptions: numberOrNull(row.max_redemptions),
        max_per_owner: Number(row.max_per_owner), expires_at: row.expires_at ? new Date(row.expires_at) : null,
        applies_to_plans: jsonList(row.applies_to_plans).length > 0 ? JSON.stringify(jsonList(row.applies_to_plans)) : null,
        limitedToPrices: jsonList(row.applies_to_prices).length > 0,
    }));
}

//*************************************** */
//   What the person reads
//*************************************** */

/** "7.00 USD every month per person, 14 days of trial". */
export function priceText(price: PriceInput): string {
    const period = price.intervalCount === 1 ? price.interval : `${price.intervalCount} ${price.interval}s`;
    const every = price.type === "lifetime" ? " once" : price.type === "prepaid" ? ` for ${price.periodCount} x ${period}` : ` every ${period}`;
    return `${formatAmount(price.amount, price.currency)}${every}${price.perSeat ? " per person" : ""}${price.trialDays > 0 ? `, ${price.trialDays} days of trial` : ""}`;
}

/** ", members 5, features branding": what a new plan gives. */
export function planSetsText(input: PlanInput): string {
    const parts = [
        ...Object.entries(input.limits ?? {}).map(([metric, limit]) => `${metric} ${limit}`),
        ...(input.features && input.features.length > 0 ? [`features ${input.features.join(", ")}`] : []),
        ...Object.entries(input.credits ?? {}).map(([type, credits]) => `${credits} ${type} credits`),
        ...Object.entries(input.creditsRollover ?? {}).filter(([, keep]) => keep > 0).map(([type, keep]) => `keeps up to ${keep} ${type} credits`),
        ...Object.entries(input.creditsOverage ?? {}).filter(([, most]) => most > 0).map(([type, most]) => `lets use up to ${most} ${type} credits and pay later`),
    ];
    return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

/** "20% off on one charge". */
export function couponText(input: CouponInput): string {
    const off = input.discount_type === "percent" ? `${input.percent_off}%` : formatAmount(input.amount_off as number, input.currency as string);
    const how = input.duration === "forever" ? "on every charge" : input.duration === "repeating" ? `on ${input.duration_periods} charges` : "on one charge";
    return `${off} off ${how}`;
}

//*************************************** */
//   The rows as the file writes them
//*************************************** */

/** Only the entries that say something: people read the file. */
const compact = (value: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([, inner]) => inner !== undefined));

/** A plan as plans.json has it. */
export function planToFile(plan: StoredPlan): Record<string, unknown> {
    return compact({
        code: plan.code, name: plan.name, description: plan.description, translations: storedTranslations(parseTranslations(plan.translations)) ?? undefined,
        is_public: plan.isPublic, is_default: plan.isDefault, sort_order: plan.sortOrder, limits: plan.limits, features: plan.features,
        credits: isModuleLoaded("credits") || Object.keys(plan.credits).length > 0 ? plan.credits : undefined,
        credits_rollover: Object.keys(plan.creditsRollover).length > 0 ? plan.creditsRollover : undefined,
        credits_overage: Object.keys(plan.creditsOverage).length > 0 ? plan.creditsOverage : undefined,
        prices: plan.prices.map((price, index) => compact({
            type: price.type, amount: price.amount, currency: price.currency, interval: price.interval ?? undefined,
            interval_count: price.intervalCount !== 1 ? price.intervalCount : undefined, period_count: price.periodCount ?? undefined,
            trial_days: price.type === "recurring" || price.trialDays > 0 ? price.trialDays : undefined, per_seat: price.perSeat || undefined,
            sort_order: price.sortOrder !== index ? price.sortOrder : undefined, provider_price_ids: price.providerPriceIds ?? undefined,
        })),
    });
}

/** A coupon as plans.json has it. */
export function couponToFile(coupon: StoredCoupon): Record<string, unknown> {
    const percent = coupon.discount_type === "percent";
    return compact({
        _note: coupon.limitedToPrices ? "It only works with some prices (their ids are in the database): that limit is not in this file and it stays" : undefined,
        code: coupon.code, name: coupon.name, discount_type: coupon.discount_type, percent_off: percent ? coupon.percent_off : undefined,
        amount_off: percent ? undefined : coupon.amount_off, currency: percent ? undefined : coupon.currency, duration: coupon.duration,
        duration_periods: coupon.duration_periods ?? undefined, max_redemptions: coupon.max_redemptions, max_per_owner: coupon.max_per_owner,
        expires_at: coupon.expires_at?.toISOString() ?? null, applies_to_plans: jsonList(coupon.applies_to_plans),
    });
}

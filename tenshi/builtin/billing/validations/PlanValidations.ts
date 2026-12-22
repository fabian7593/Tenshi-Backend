import { Request } from "@TenshiJS/modules/index";
import { PRICE_INTERVALS, PRICE_TYPES } from "@TenshiJS/entity/PlanPrice";
import { isCurrencyCode, isMinorAmount } from "@TenshiJS/payments/Money";
import { PLAN_CODE } from "@TenshiJS/billing/Plans";
import { MAX_SEAT_AMOUNT, seatPricingAvailable } from "@TenshiJS/billing/SeatPricing";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { invalidFactory } from "@TenshiJS/errors/FieldErrors";
import { TranslationsChange, translationsChange, translationsMessage } from "@TenshiJS/i18n/Translations";

/*
    The rules and the bodies of the admin routes of the plans and their prices. A mistake
    or a rule that says no throws BillingRuleError with a message written for the client; the
    controllers answer it with its status (see answerBillingRuleError in PlanController.ts).
*/

export type BillingRuleCode =
    | "invalid"        // 400: the request has to change
    | "ai_at_a_loss"   // 400 with data.reason: the AI the plan gives could cost more than what its price leaves (3.1.27)
    | "not_found"      // 404
    | "code_taken"     // 409: another plan (or coupon) has that code
    | "in_use";        // 409: a used plan or price is never edited nor deleted (archive it)

/** A rule of billing that refuses the request. The message is safe to show. */
export class BillingRuleError extends RuleError<BillingRuleCode> {}

const invalid = invalidFactory(message => new BillingRuleError("invalid", message));

/** The texts of a plan that can have a version per language, with the longest one (the same of the original). */
export const PLAN_TEXTS = { name: 150, description: 500 } as const;

/** A metric, a feature or a credit type: letters, digits, "_" and "." (at most 100): "uploads.max_file_mb" is a metric of the module uploads. */
const KEY = /^[A-Za-z][A-Za-z0-9_.]{0,99}$/;

/** The ?id= of a route (a positive whole number). */
export function rowIdOf(req: Request): number {
    const raw = String(req.query?.id ?? "");
    if (!/^[1-9]\d{0,9}$/.test(raw)) throw invalid("id", raw === "" ? "required" : "invalid", "Send the id in the URL: ?id=");
    return Number(raw);
}

/** An optional whole number between [min] and [max] (undefined when it is not sent). */
function wholeNumber(value: unknown, name: string, min: number, max: number): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        throw invalid(name, "out_of_range", `${name} must be a whole number from ${min} to ${max}`, { min, max });
    }
    return value;
}

function optionalFlag(value: unknown, name: string): boolean | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "boolean") throw invalid(name, "invalid", `${name} must be true or false`);
    return value;
}

/** What a plan body may set (undefined = not sent: an edit keeps it). */
export interface PlanInput {
    code?: string;
    name?: string;
    description?: string | null;
    /** What changes in the texts of the other languages (undefined: nothing) */
    translations?: TranslationsChange;
    isPublic?: boolean;
    isDefault?: boolean;
    sortOrder?: number;
    /** metric -> limit; when sent it replaces every limit of the plan */
    limits?: Record<string, number>;
    features?: string[];
    /** credit type -> credits of each period; when sent it replaces them */
    credits?: Record<string, number>;
    /** 3.1.3: credit type -> the most unused credits passed to the next period; when sent it replaces them ({} = none) */
    creditsRollover?: Record<string, number>;
    /** 3.1.3: credit type -> the most credits used and paid later (the overage) */
    creditsOverage?: Record<string, number>;
}

const SHAPES: Readonly<Record<string, string>> = { limits: '{ "members": 5, "exports_per_month": 100 }' };

/** A map of whole numbers (limits, credits) with keys of [KEY]. */
function numberMap(value: unknown, name: string, max: number): Record<string, number> | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) {
        // GET /plan/get answers them as a list: whoever sends that list back reads what to send instead
        throw invalid(name, "invalid", `${name} must be an object of name and number, such as ${SHAPES[name] ?? '{ "ai": 100 }'}`
            + (Array.isArray(value) ? ` (not the list that GET /plan/get answers)` : ""));
    }
    const result: Record<string, number> = {};
    for (const [key, amount] of Object.entries(value as Record<string, unknown>)) {
        if (!KEY.test(key)) throw invalid(name, "format", `${name}: "${key.slice(0, 100)}" must be letters, digits, "_" or "."`);
        result[key] = wholeNumber(amount, `${name}.${key}`, 0, max) as number;
        if (result[key] === undefined) throw invalid(`${name}.${key}`, "invalid", `${name}.${key} must be a whole number`);
    }
    return result;
}

/** POST /plan/add (creating: code and name required) and PUT /plan/edit (every field optional; the code never changes). */
export function parsePlanBody(body: any, creating: boolean): PlanInput {
    const input: PlanInput = {};
    if (creating) {
        if (typeof body?.code !== "string" || body.code.trim() === "") throw invalid("code", "required", 'code is required: lower case letters, digits, "_" or "-" (at most 50); it never changes');
        if (!PLAN_CODE.test(body.code.trim())) {
            throw invalid("code", body.code.trim().length > 50 ? "too_long" : "format", 'code is required: lower case letters, digits, "_" or "-" (at most 50); it never changes', body.code.trim().length > 50 ? { max: 50 } : undefined);
        }
        input.code = body.code.trim();
    } else if (body?.code !== undefined) {
        throw invalid("code", "invalid", "The code of a plan never changes (subscriptions and payments keep it): create another plan");
    }
    if (body?.name !== undefined || creating) {
        if (typeof body?.name !== "string" || body.name.trim() === "") throw invalid("name", "required", "name is required (1 to 150 characters)");
        if (body.name.trim().length > 150) throw invalid("name", "too_long", "name is required (1 to 150 characters)", { max: 150 });
        input.name = body.name.trim();
    }
    if (body?.description !== undefined) {
        if (body.description !== null && typeof body.description !== "string") throw invalid("description", "invalid", "description must be a text of at most 500 characters (or null)");
        if (typeof body.description === "string" && body.description.length > 500) {
            throw invalid("description", "too_long", "description must be a text of at most 500 characters (or null)", { max: 500 });
        }
        input.description = body.description;
    }
    const { change, errors } = translationsChange(body?.translations, PLAN_TEXTS);
    if (errors.length > 0) throw new BillingRuleError("invalid", translationsMessage(PLAN_TEXTS)).withFields(...errors);
    input.translations = change;
    input.isPublic = optionalFlag(body?.is_public, "is_public");
    input.isDefault = optionalFlag(body?.is_default, "is_default");
    input.sortOrder = wholeNumber(body?.sort_order, "sort_order", -1_000_000, 1_000_000);
    input.limits = numberMap(body?.limits, "limits", 4_294_967_295);
    input.credits = numberMap(body?.credits, "credits", Number.MAX_SAFE_INTEGER);
    input.creditsRollover = numberMap(body?.credits_rollover, "credits_rollover", Number.MAX_SAFE_INTEGER);
    input.creditsOverage = numberMap(body?.credits_overage, "credits_overage", Number.MAX_SAFE_INTEGER);
    if (body?.features !== undefined && body.features !== null) {
        if (!Array.isArray(body.features) || body.features.some((item: unknown) => typeof item !== "string" || !KEY.test(item))) {
            throw invalid("features", "invalid", 'features must be a list of names (letters, digits or "_")');
        }
        input.features = [...new Set(body.features as string[])];
    }
    return input;
}

/** What a price body sets (every field checked for its type). */
export interface PriceInput {
    planId?: number;
    type: "recurring" | "lifetime" | "prepaid";
    amount: number;
    /** 2.1r: the amount is of one person per period */
    perSeat: boolean;
    currency: string;
    interval: string | null;
    intervalCount: number;
    periodCount: number | null;
    trialDays: number;
    providerPriceIds: Record<string, string> | null;
    sortOrder: number;
}

/**
 * POST /plan_price/add and PUT /plan_price/edit (of a price nobody used yet). The amount is a whole
 * number of minor units (never a decimal number); a recurring or prepaid price has an interval and
 * how many of them make a period; a prepaid one also how many periods one payment covers. per_seat (2.1r): the amount is of one
 * person; only where seats exist (see SeatPricing.ts) and never for a lifetime price.
 */
export function parsePriceBody(body: any, creating: boolean): PriceInput {
    const type = body?.type ?? "recurring";
    if (!(PRICE_TYPES as readonly string[]).includes(type)) throw invalid("type", "invalid", `type must be one of ${PRICE_TYPES.join(", ")}`);
    if (body?.amount === undefined || body?.amount === null) throw invalid("amount", "required", "amount is required: a positive whole number of minor units (700 = 7.00), never a decimal number");
    if (!isMinorAmount(body?.amount) || body.amount <= 0) {
        throw invalid("amount", "invalid", "amount is required: a positive whole number of minor units (700 = 7.00), never a decimal number");
    }
    const perSeat = optionalFlag(body?.per_seat, "per_seat") ?? false;
    if (perSeat) {
        if (!seatPricingAvailable()) throw invalid("per_seat", "invalid", "per_seat needs seats: multi-tenant mode (TENANCY.MODE) with TENANCY.SEATS on");
        if (type === "lifetime") throw invalid("per_seat", "invalid", "A lifetime price cannot be per seat: the seats are paid each period");
        if (body.amount > MAX_SEAT_AMOUNT) throw invalid("amount", "out_of_range", `amount of one seat must be at most ${MAX_SEAT_AMOUNT}`, { min: 1, max: MAX_SEAT_AMOUNT });
    }
    const currency = typeof body?.currency === "string" ? body.currency.trim().toUpperCase() : "";
    if (currency === "") throw invalid("currency", "required", "currency must be an ISO 4217 code such as USD or CRC");
    if (!isCurrencyCode(currency)) throw invalid("currency", "format", "currency must be an ISO 4217 code such as USD or CRC");
    let interval: string | null = null;
    let intervalCount = 1;
    let periodCount: number | null = null;
    if (type !== "lifetime") {
        if (!(PRICE_INTERVALS as readonly string[]).includes(body?.interval)) {
            throw invalid("interval", body?.interval === undefined ? "required" : "invalid", `interval must be one of ${PRICE_INTERVALS.join(", ")} (a lifetime price has none)`);
        }
        interval = body.interval;
        intervalCount = wholeNumber(body?.interval_count, "interval_count", 1, 366) ?? 1;
    }
    if (type === "prepaid") {
        periodCount = wholeNumber(body?.period_count, "period_count", 1, 1200) ?? null;
        if (periodCount === null) throw invalid("period_count", "required", "period_count is required for a prepaid price: how many periods one payment covers");
    }
    let providerPriceIds: Record<string, string> | null = null;
    if (body?.provider_price_ids !== undefined && body.provider_price_ids !== null) {
        const ids = body.provider_price_ids;
        if (typeof ids !== "object" || Array.isArray(ids) || Object.values(ids).some(id => typeof id !== "string" || id.length > 255)) {
            throw invalid("provider_price_ids", "invalid", 'provider_price_ids must be an object such as { "STRIPE": "price_..." }');
        }
        providerPriceIds = Object.fromEntries(Object.entries(ids as Record<string, string>).filter(([, id]) => id !== "").map(([key, id]) => [key.toUpperCase(), id]));
    }
    const planId = creating ? wholeNumber(body?.plan_id, "plan_id", 1, 4_294_967_295) : undefined;
    if (creating && planId === undefined) throw invalid("plan_id", "required", "plan_id is required: the plan of the price");
    return {
        planId, type, amount: body.amount, perSeat, currency, interval, intervalCount, periodCount,
        trialDays: wholeNumber(body?.trial_days, "trial_days", 0, 366) ?? 0, providerPriceIds,
        sortOrder: wholeNumber(body?.sort_order, "sort_order", -1_000_000, 1_000_000) ?? 0,
    };
}

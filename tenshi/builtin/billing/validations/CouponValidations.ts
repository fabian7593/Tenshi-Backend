import { isCurrencyCode, isMinorAmount } from "@TenshiJS/payments/Money";
import { PLAN_CODE } from "@TenshiJS/billing/Plans";
import { BillingRuleError } from "@TenshiJS/builtin/billing/validations/PlanValidations";

/*
    The body of the admin routes of the coupons. Every mistake is a BillingRuleError
    "invalid" (400) with a message for the client.
*/

const invalid = (message: string) => new BillingRuleError("invalid", message);

/** A coupon code: upper case letters, digits, "_" or "-" (2 to 50); it is what the customer types. */
export const COUPON_CODE = /^[A-Z0-9][A-Z0-9_-]{1,49}$/;

/** The columns of a coupon from a body (creating: the value and the duration are required). */
export interface CouponInput {
    code?: string;
    name?: string;
    discount_type?: "percent" | "amount";
    percent_off?: number | null;
    amount_off?: number | null;
    currency?: string | null;
    duration?: "once" | "repeating" | "forever";
    duration_periods?: number | null;
    max_redemptions?: number | null;
    max_per_owner?: number;
    expires_at?: Date | null;
    applies_to_plans?: string | null;
    applies_to_prices?: string | null;
}

function optionalWhole(value: unknown, name: string, min: number, max: number): number | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw invalid(`${name} must be a whole number from ${min} to ${max}`);
    return value;
}

/**
 * POST /coupon/add and PUT /coupon/edit. What a coupon takes off (discount_type, percent_off,
 * amount_off, currency) and its duration are only set when it is created: a coupon already redeemed
 * keeps them (the service refuses to change them); the limits, the dates and the targets can change.
 */
export function parseCouponBody(body: any, creating: boolean): CouponInput {
    const input: CouponInput = {};
    if (creating) {
        const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
        if (!COUPON_CODE.test(code)) throw invalid('code is required: 2 to 50 upper case letters, digits, "_" or "-"');
        input.code = code;
        if (body?.discount_type !== "percent" && body?.discount_type !== "amount") throw invalid('discount_type must be "percent" or "amount"');
        input.discount_type = body.discount_type;
        if (input.discount_type === "percent") {
            input.percent_off = optionalWhole(body.percent_off, "percent_off", 1, 100) ?? null;
            if (input.percent_off === null) throw invalid("percent_off is required (1 to 100) for a percent coupon");
            input.amount_off = null;
            input.currency = null;
        } else {
            if (!isMinorAmount(body?.amount_off) || body.amount_off <= 0) throw invalid("amount_off is required: a positive whole number of minor units (500 = 5.00)");
            const currency = typeof body?.currency === "string" ? body.currency.trim().toUpperCase() : "";
            if (!isCurrencyCode(currency)) throw invalid("currency is required for an amount coupon (ISO 4217, such as USD)");
            Object.assign(input, { amount_off: body.amount_off, currency, percent_off: null });
        }
        const duration = body?.duration ?? "once";
        if (!["once", "repeating", "forever"].includes(duration)) throw invalid('duration must be "once", "repeating" or "forever"');
        input.duration = duration;
        input.duration_periods = duration === "repeating" ? optionalWhole(body?.duration_periods, "duration_periods", 1, 1200) ?? null : null;
        if (duration === "repeating" && input.duration_periods === null) throw invalid("duration_periods is required for a repeating coupon");
    } else {
        for (const field of ["code", "discount_type", "percent_off", "amount_off", "currency", "duration", "duration_periods"]) {
            if (body?.[field] !== undefined) throw invalid(`${field} is set when the coupon is created: create another coupon`);
        }
    }
    if (body?.name !== undefined || creating) {
        if (typeof body?.name !== "string" || body.name.trim() === "" || body.name.trim().length > 150) throw invalid("name is required (1 to 150 characters)");
        input.name = body.name.trim();
    }
    input.max_redemptions = optionalWhole(body?.max_redemptions, "max_redemptions", 1, 100_000_000);
    const perOwner = optionalWhole(body?.max_per_owner, "max_per_owner", 1, 1000);
    if (perOwner !== undefined && perOwner !== null) input.max_per_owner = perOwner;
    if (body?.expires_at !== undefined) {
        const date = body.expires_at === null ? null : new Date(String(body.expires_at));
        if (date !== null && Number.isNaN(date.getTime())) throw invalid("expires_at must be an ISO 8601 date (or null)");
        input.expires_at = date;
    }
    if (body?.applies_to_plans !== undefined) {
        const plans = body.applies_to_plans ?? [];
        if (!Array.isArray(plans) || plans.some((code: unknown) => typeof code !== "string" || !PLAN_CODE.test(code))) {
            throw invalid("applies_to_plans must be a list of plan codes (empty = every plan)");
        }
        input.applies_to_plans = plans.length > 0 ? JSON.stringify(plans) : null;
    }
    if (body?.applies_to_prices !== undefined) {
        const prices = body.applies_to_prices ?? [];
        if (!Array.isArray(prices) || prices.some((id: unknown) => !Number.isInteger(id) || (id as number) <= 0)) {
            throw invalid("applies_to_prices must be a list of price ids (empty = every price)");
        }
        input.applies_to_prices = prices.length > 0 ? JSON.stringify(prices) : null;
    }
    return input;
}

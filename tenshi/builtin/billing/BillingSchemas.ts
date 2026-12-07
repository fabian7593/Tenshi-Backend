import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";

/*
    The contract of the answers of billing (B6, part 2): plans and prices, the subscription of the user (with its dates), the
    usage, the change of plan and its quote, cancel and resume, the admin routes of plans, prices and subscriptions. Amounts are
    integers in minor units (700 = 7.00) with a "_display" text for people. A date is an ISO 8601 text, or null.
    test/e2e/ContractResponsesBilling.e2e.test.ts checks real answers against these schemas.
*/

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const maybeText = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const date = (description?: string) => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const maybeDate = (description?: string) => ({ type: ["string", "null"], format: "date-time", ...(description ? { description } : {}) });
const integer = (description?: string) => ({ type: "integer", ...(description ? { description } : {}) });
const money = (description?: string) => ({ type: "integer", description: description ?? "Minor units of the currency (700 = 7.00)" });
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });

const PRICE_TYPES = ["recurring", "prepaid", "lifetime"];
const INTERVALS = ["day", "week", "month", "year"];

const PRICE_FIELDS = {
    id: integer(),
    type: { type: "string", enum: PRICE_TYPES },
    amount: money(),
    amount_display: text("The amount as a decimal text (\"7.00\")"),
    currency: text("ISO 4217, upper case"),
    interval: { type: ["string", "null"], enum: [...INTERVALS, null], description: "null for a lifetime price" },
    interval_count: integer("Every how many intervals it renews"),
    period_count: { type: ["integer", "null"], description: "A prepaid price: how many periods it pays" },
    trial_days: integer("Days of free trial (0 = none)"),
    status: { type: "string", enum: ["active", "archived"] },
};
const PRICE_REQUIRED = ["id", "type", "amount", "amount_display", "currency", "interval", "interval_count", "trial_days", "status"];

/** A price of a plan as GET /plans shows it. */
export const PLAN_PRICE = namedSchema("PlanPrice", { type: "object", required: PRICE_REQUIRED, properties: PRICE_FIELDS });

/** A price as the admin sees it (it adds the plan, the ids at the providers and the order). */
export const PLAN_PRICE_ADMIN = namedSchema("PlanPriceAdmin", {
    type: "object", required: [...PRICE_REQUIRED, "plan_id", "provider_price_ids", "sort_order"],
    properties: { ...PRICE_FIELDS, plan_id: integer(), provider_price_ids: { type: "object", additionalProperties: text(), description: "The id of this price at each payment provider" }, sort_order: integer() },
});

const PLAN_FIELDS = {
    id: integer(),
    code: text("Never changes"),
    name: text(),
    description: maybeText(),
    price: money("The first price to sell (0 for a free plan)"),
    price_display: text(),
    currency: text(),
    interval: { type: ["string", "null"], enum: [...INTERVALS, null] },
    trial_days: integer(),
    features: { type: "array", items: text(), description: "The feature flags of the plan" },
    limits: { type: "array", items: { type: "object", required: ["metric", "limit", "period"], properties: { metric: text(), limit: integer(), period: { type: "string", enum: ["day", "week", "month", "year", "total"] } } } },
    credits: { type: "array", items: { type: "object", required: ["type", "credits"], properties: { type: text(), credits: integer() } }, description: "Credits the plan gives at the start of each period" },
    is_default: { type: "boolean", description: "The plan of whoever has no subscription" },
};
const PLAN_REQUIRED = ["id", "code", "name", "price", "price_display", "currency", "trial_days", "prices", "features", "limits", "credits", "is_default"];

/** A plan as GET /plans and /me/subscription show it: its active prices (the fields of the first one are at the top). */
export const PLAN = namedSchema("Plan", {
    type: "object", required: PLAN_REQUIRED,
    properties: { ...PLAN_FIELDS, prices: { type: "array", items: PLAN_PRICE } },
});

/** A plan as the admin sees it: every price, whether it is public, archived, its order and how many use it. */
export const PLAN_ADMIN = namedSchema("PlanAdmin", {
    type: "object", required: [...PLAN_REQUIRED, "is_public", "status", "sort_order"],
    properties: {
        ...PLAN_FIELDS, prices: { type: "array", items: PLAN_PRICE_ADMIN },
        is_public: { type: "boolean" }, status: { type: "string", enum: ["active", "archived"] }, sort_order: integer(),
        active_subscribers: integer("Only in the lists: current subscriptions that are active"),
        trial_subscribers: integer("Only in the lists: current subscriptions in a free trial"),
    },
});

/** The answer of the delete routes of plans and prices. */
export const DELETED = namedSchema("BillingDeleted", { type: "object", required: ["id", "deleted"], properties: { id: integer(), deleted: { type: "boolean" } } });

/** GET /plans. */
export const PLANS_LIST = namedSchema("PlansList", {
    type: "object", required: ["plans", "default_plan", "payment_providers"],
    properties: {
        plans: { type: "array", items: PLAN },
        default_plan: text("The code of the plan of whoever has no subscription"),
        payment_providers: { type: "array", items: { type: "object", required: ["name", "flows", "renews_automatically", "saves_card_for_trial"], properties: {
            name: text(), flows: { type: "array", items: text() },
            renews_automatically: { type: "boolean", description: "true: with this provider the next period is charged without the customer (Stripe, PayPal with RENEWAL \"automatic\", Tilopay with its saved card); false: the customer pays each period and gets a notice" },
            saves_card_for_trial: { type: "boolean", description: "true: the provider can save a payment method without charging it, so a free trial can ask for the card at the start (PLANS.TRIAL_PAYMENT_METHOD \"start\")" },
        } }, description: "The providers that are on (empty when the payments module is off)" },
    },
});

/** A subscription: the plan of a user (single mode) or of an organization (multi-tenant mode), with its dates. */
const SUBSCRIPTION_REQUIRED = ["id", "user_id", "plan_code", "status", "current_period_start", "current_period_end", "cancel_at_period_end", "canceled_at",
               "trial_ends_at", "past_due_since", "next_retry_at", "grace_ends_at", "renewal_attempts", "ended_at", "provider", "has_saved_payment_method", "renews_automatically", "renewal_notice_at", "created_date"];
const SUBSCRIPTION_FIELDS = {
        id: integer(),
        user_id: text("The user that owns it (the payer)"),
        plan_code: text(),
        status: { type: "string", enum: ["trialing", "active", "past_due", "canceled", "expired"] },
        current_period_start: date(),
        current_period_end: date("When the period ends; the renewal is charged then"),
        cancel_at_period_end: { type: "boolean", description: "true: it ends at current_period_end instead of renewing (POST /me/subscription/resume undoes it)" },
        canceled_at: maybeDate(),
        trial_ends_at: maybeDate("When the free trial ends; null when it is not a trial"),
        past_due_since: maybeDate("Since when the renewal charge is failing; null when it is not late"),
        next_retry_at: maybeDate("When the charge is tried again; null: none left, or it cannot be charged by itself"),
        grace_ends_at: maybeDate("Until when a late subscription keeps working; then it expires"),
        renewal_attempts: integer("Retries of the renewal charge made since it became late"),
        ended_at: maybeDate(),
        provider: maybeText("The payment provider that charges it; null for a plan an admin assigned"),
        has_saved_payment_method: { type: "boolean" },
        renews_automatically: { type: "boolean", description: "true: the next period is charged without the customer (the provider renews it, or Tenshi charges the saved method); false: the customer pays each period by hand" },
        renewal_notice_at: maybeDate("When the owner is told to pay the next period (PLANS.RENEWAL_NOTICE_DAYS before the end); null when it renews by itself, ends at the period end, or has no notice"),
        created_date: date(),
};

export const SUBSCRIPTION = namedSchema("Subscription", { type: "object", required: SUBSCRIPTION_REQUIRED, properties: SUBSCRIPTION_FIELDS });

/** GET /me/subscription. */
export const MY_SUBSCRIPTION = namedSchema("MySubscription", {
    type: "object", required: ["plan", "subscription"],
    properties: { plan: nullable(PLAN), subscription: nullable(SUBSCRIPTION) },
});

/** A payment as the user sees it (it adds next_action for its owner). */
export const PAYMENT = namedSchema("BillingPayment", {
    type: "object",
    required: ["id", "reference", "user_id", "amount", "amount_display", "currency", "status", "provider", "purpose"],
    properties: {
        id: integer(), reference: text(), user_id: text(), amount: money(), amount_display: text(), currency: text(),
        status: { type: "string", enum: ["pending", "requires_action", "processing", "succeeded", "failed", "canceled", "expired", "partially_refunded", "refunded", "unknown"] },
        flow: maybeText(), provider: text(), purpose: text("subscription, renewal, change, credits..."), plan_code: maybeText(), subscription_id: { type: ["integer", "null"] },
        amount_refunded: money(), failure_reason: maybeText(), created_date: date(), succeeded_at: maybeDate(),
        next_action: { type: "object", description: "What the client must do next (type: none, redirect, 3ds, manual...)", additionalProperties: true },
    },
});

const NEXT_ACTION = { type: "object", required: ["type"], properties: { type: text("none, redirect, confirm_client, manual_instructions...") }, additionalProperties: true, description: "What the client does next" };

/** POST /me/subscription. */
export const SUBSCRIBE_RESULT = namedSchema("SubscribeResult", {
    type: "object", required: ["next_action", "subscription"],
    properties: { payment: nullable(PAYMENT), next_action: NEXT_ACTION, subscription: nullable(SUBSCRIPTION) },
});

/** A change of plan (upgrade now, downgrade scheduled). */
export const SUBSCRIPTION_CHANGE = namedSchema("SubscriptionChange", {
    type: "object", required: ["id", "subscription_id", "from_price_id", "to_price_id", "kind", "status", "effective_at", "credit", "charge"],
    properties: {
        id: integer(), subscription_id: integer(), from_price_id: { type: ["integer", "null"] }, to_price_id: integer(),
        kind: { type: "string", enum: ["upgrade", "downgrade"] },
        status: { type: "string", enum: ["pending_payment", "applied", "scheduled", "canceled", "failed"] },
        effective_at: date(), credit: money("The unused part of the current period"), charge: money("What is charged now"),
        payment_id: { type: ["integer", "null"] }, created_date: date(),
    },
});

/** POST /me/subscription/change. */
export const CHANGE_RESULT = namedSchema("ChangeResult", {
    type: "object", required: ["change", "subscription", "payment", "next_action"],
    properties: { change: SUBSCRIPTION_CHANGE, subscription: SUBSCRIPTION, payment: nullable(PAYMENT), next_action: NEXT_ACTION },
});

/** GET /me/subscription/change/quote. */
export const CHANGE_QUOTE = namedSchema("ChangeQuote", {
    type: "object",
    required: ["kind", "applies", "in_trial", "from_price_id", "to_price_id", "to_plan_code", "currency", "current_amount", "new_amount", "credit", "charge_now",
               "leftover_credit", "charge_now_display", "credit_display", "effective_at", "new_period_start", "new_period_end"],
    properties: {
        kind: { type: "string", enum: ["upgrade", "downgrade"] },
        applies: { type: "string", enum: ["now", "period_end"], description: "now, or at the end of the current period (a downgrade)" },
        in_trial: { type: "boolean", description: "true: no credit and no charge, the trial keeps its end" },
        from_price_id: integer(), to_price_id: integer(), to_plan_code: text(), currency: text(),
        current_amount: money("The price it is on"), new_amount: money("The new price"),
        credit: money("The unused part of the current period"), charge_now: money("What the change charges at once (the same code as the change)"),
        leftover_credit: money("Credit that stays with the owner when it is more than the new price"),
        charge_now_display: text(), credit_display: text(),
        effective_at: date(), new_period_start: date(), new_period_end: date(),
    },
});

/** POST /me/subscription/resume (the subscription and whether something was resumed). */
export const RESUME_RESULT = namedSchema("ResumeResult", {
    type: "object", required: [...SUBSCRIPTION_REQUIRED, "resumed"],
    properties: { ...SUBSCRIPTION_FIELDS, resumed: { type: "boolean", description: "false: it was not set to end (nothing to undo)" } },
});

/** A coupon an owner redeemed (POST /me/coupons/redeem, GET /me/coupons). */
export const COUPON_REDEMPTION = namedSchema("CouponRedemption", {
    type: "object", required: ["id", "coupon_id", "code", "name", "discount_type", "duration", "uses_left", "status", "created_date"],
    properties: {
        id: integer(), coupon_id: integer(), code: maybeText(), name: maybeText(),
        discount_type: { type: ["string", "null"], enum: ["percent", "amount", null] },
        percent_off: { type: ["integer", "null"] }, amount_off: { type: ["integer", "null"], description: "Minor units of currency" }, currency: maybeText(),
        duration: { type: ["string", "null"], enum: ["once", "repeating", "forever", null] },
        uses_left: { type: ["integer", "null"], description: "Charges the discount still applies to; null = forever" },
        status: { type: "string", enum: ["active", "used"] }, created_date: date(),
    },
});

/** GET /me/coupons. */
export const MY_COUPONS = namedSchema("MyCoupons", { type: "array", items: COUPON_REDEMPTION });

/** GET /me/coupons/quote. */
export const COUPON_QUOTE = namedSchema("CouponQuote", {
    type: "object", required: ["code", "currency", "price", "discount_amount", "total", "discount"],
    properties: {
        code: text("The coupon, upper case"), currency: text(),
        price: money("The price before the coupon"), discount_amount: money("What the coupon takes off the first charge"),
        total: money("What the first charge is: price minus discount_amount"),
        discount: {
            type: "object", required: ["type", "percent_off", "amount_off", "duration", "charges"],
            properties: {
                type: { type: "string", enum: ["percent", "amount"] },
                percent_off: { type: ["integer", "null"], description: "A percent coupon: how many percent" },
                amount_off: { type: ["integer", "null"], description: "An amount coupon: minor units of the currency" },
                duration: { type: "string", enum: ["once", "repeating", "forever"] },
                charges: { type: ["integer", "null"], description: "For how many charges the discount lasts; null = every charge" },
            },
        },
    },
});

/** GET and PUT /me/billing_details. */
export const BILLING_DETAILS = namedSchema("BillingDetails", {
    type: "object",
    required: ["legal_name", "tax_id", "address_line1", "address_line2", "city", "state", "postal_code", "country", "email", "updated_date"],
    properties: {
        legal_name: maybeText("Name on the receipts"), tax_id: maybeText("Tax id (VAT, RFC, cedula...)"), address_line1: maybeText(), address_line2: maybeText(),
        city: maybeText(), state: maybeText(), postal_code: maybeText(), country: maybeText("ISO 3166-1 alpha-2, upper case"),
        email: maybeText("Where the receipts are also sent"), updated_date: maybeDate("null when nothing was saved yet"),
    },
});

/** GET /me/usage. */
export const USAGE = namedSchema("Usage", {
    type: "object", required: ["plan", "metrics"],
    properties: {
        plan: text("The code of the plan"),
        metrics: {
            type: "array",
            items: {
                type: "object", required: ["metric", "period", "limit", "used", "remaining", "resets_at"],
                properties: {
                    metric: text(), period: { type: "string", enum: ["day", "week", "month", "year", "total"] },
                    limit: { type: ["integer", "null"], description: "null: unlimited" }, used: integer(), remaining: { type: ["integer", "null"] }, resets_at: maybeDate(),
                },
            },
        },
    },
});

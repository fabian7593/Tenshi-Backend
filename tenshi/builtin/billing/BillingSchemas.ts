import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { CANCEL_REASONS } from "@TenshiJS/events/TenshiEvents";
import { CHURN_REASON_KEYS } from "@TenshiJS/billing/BusinessMetrics";
import { MAX_SEATS, MAX_SEAT_AMOUNT } from "@TenshiJS/billing/SeatPricing";
import { IN_LANGUAGE, TRANSLATIONS, translationsBody } from "@TenshiJS/i18n/TranslationSchemas";
import { PLAN_TEXTS } from "@TenshiJS/builtin/billing/validations/PlanValidations";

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
const maybeSeats = (description: string) => ({ type: ["integer", "null"], description });
const seatsBody = (description: string) => ({ type: "integer", minimum: 1, maximum: MAX_SEATS, description });

const PRICE_TYPES = ["recurring", "prepaid", "lifetime"];
const INTERVALS = ["day", "week", "month", "year"];
/** The period of a plan limit: it comes from the end of the metric name ("_per_day"...; else lifetime), tenshi/billing/Periods.ts. */
const QUOTA_PERIOD = { type: "string", enum: ["day", "week", "month", "lifetime"], description: "From the end of the metric name: _per_day, _per_week, _per_month; any other name is lifetime (never resets)" };

const PRICE_FIELDS = {
    id: integer(),
    type: { type: "string", enum: PRICE_TYPES },
    amount: money("Minor units of the currency (700 = 7.00). With per_seat true it is what ONE person costs each period: the charge is amount x seats"),
    amount_display: text("The amount as a decimal text (\"7.00\")"),
    per_seat: { type: "boolean", description: "true: the price is per person; the company buys a number of seats (quantity) and that many people fit. Added in 2.1r" },
    currency: text("ISO 4217, upper case"),
    interval: { type: ["string", "null"], enum: [...INTERVALS, null], description: "null for a lifetime price" },
    interval_count: integer("Every how many intervals it renews"),
    period_count: { type: ["integer", "null"], description: "A prepaid price: how many periods it pays" },
    trial_days: integer("Days of free trial (0 = none)"),
    status: { type: "string", enum: ["active", "archived"] },
};
const PRICE_REQUIRED = ["id", "type", "amount", "amount_display", "per_seat", "currency", "interval", "interval_count", "trial_days", "status"];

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
    name: text(IN_LANGUAGE),
    description: maybeText(IN_LANGUAGE),
    price: money("The first price to sell (0 for a free plan)"),
    price_display: text(),
    per_seat: { type: "boolean", description: "Whether that first price is per person (see per_seat of each price)" },
    currency: text(),
    interval: { type: ["string", "null"], enum: [...INTERVALS, null] },
    trial_days: integer(),
    features: { type: "array", items: text(), description: "The feature flags of the plan" },
    feature_names: { type: "object", additionalProperties: text(), description: "code -> its name for people, in the language of the request (only the features a module declares: GET /plan/options)" },
    limits: { type: "array", items: { type: "object", required: ["metric", "limit", "period"], properties: { metric: text(), limit: integer(), period: QUOTA_PERIOD, name: maybeText("Its name for people, in the language of the request (null: no module declares it)") } } },
    credits: { type: "array", items: { type: "object", required: ["type", "credits", "rollover_max", "overage_max"], properties: { type: text(), credits: integer(), name: maybeText("Its name for people, in the language of the request (null: no module declares it)"),
        rollover_max: integer("3.1.3: the most unused credits that pass to the next period while the plan stays (0 = they expire at its end)"),
        overage_max: integer("3.1.3: the most credits a customer may use and pay later (the overage; 0 = none)") } },
        description: "Credits the plan gives at the start of each period (every month in a period longer than a month)" },
    is_default: { type: "boolean", description: "The plan of whoever has no subscription" },
};
const PLAN_REQUIRED = ["id", "code", "name", "price", "price_display", "per_seat", "currency", "trial_days", "prices", "features", "limits", "credits", "is_default"];

/** A plan as GET /plans and /me/subscription show it: its active prices (the fields of the first one are at the top). */
export const PLAN = namedSchema("Plan", {
    type: "object", required: PLAN_REQUIRED,
    properties: { ...PLAN_FIELDS, prices: { type: "array", items: PLAN_PRICE } },
});

/** A plan as the admin sees it: the original texts and their translations, every price, whether it is public, archived, its order and how many use it. */
export const PLAN_ADMIN = namedSchema("PlanAdmin", {
    type: "object", required: [...PLAN_REQUIRED, "translations", "is_public", "status", "sort_order"],
    properties: {
        ...PLAN_FIELDS, name: text("The original name"), description: maybeText("The original description"), translations: TRANSLATIONS, prices: { type: "array", items: PLAN_PRICE_ADMIN },
        is_public: { type: "boolean" }, status: { type: "string", enum: ["active", "archived"] }, sort_order: integer(),
        active_subscribers: integer("Only in the lists: current subscriptions that are active"),
        trial_subscribers: integer("Only in the lists: current subscriptions in a free trial"),
    },
});

/** What every entry of GET /plan/options says. */
const OPTION_FIELDS = {
    name: text(IN_LANGUAGE),
    description: maybeText(IN_LANGUAGE),
    group: text("The heading it goes under (groups)"),
    declared: { type: "boolean", description: "false: no module declares it, a plan (or FEATURE_FLAGS) has it: the application knows what it is" },
    available: { type: "boolean", description: "false: the configuration of the project does not use it now, so it changes nothing in a plan" },
};
const OPTION_REQUIRED = ["name", "description", "group", "declared", "available"];

/** GET /plan/options: what a plan can include, by name. */
export const PLAN_OPTIONS = namedSchema("PlanOptions", {
    type: "object", required: ["groups", "features", "limits", "credit_types"],
    properties: {
        groups: { type: "array", description: "The headings that have something, in their order", items: { type: "object", required: ["key", "name"], properties: { key: text(), name: text(IN_LANGUAGE) } } },
        features: { type: "array", items: { type: "object", required: ["code", ...OPTION_REQUIRED], properties: { code: text("What features of a plan keeps"), ...OPTION_FIELDS } } },
        limits: { type: "array", items: { type: "object", required: ["metric", "period", ...OPTION_REQUIRED, "when_empty", "default_value", "max"], properties: {
            metric: text("What limits of a plan keeps"), period: QUOTA_PERIOD, ...OPTION_FIELDS,
            when_empty: { type: "string", enum: ["unlimited", "none", "default"], description: "What a plan without this limit means: no limit, nothing is allowed, or default_value" },
            default_value: { type: ["number", "null"], description: "With when_empty default: the value of the configuration" },
            max: { type: ["integer", "null"], description: "The largest value that makes sense (a percent: 100)" },
        } } },
        credit_types: { type: "array", items: { type: "object", required: ["type", ...OPTION_REQUIRED], properties: { type: text("What credits of a plan keeps"), ...OPTION_FIELDS } } },
    },
});

const PLAN_BODY_FIELDS = {
    name: { type: "string", minLength: 1, maxLength: PLAN_TEXTS.name, description: "The name people see (the original: the one of who has no translation)" },
    description: { type: ["string", "null"], maxLength: PLAN_TEXTS.description },
    translations: translationsBody(PLAN_TEXTS),
    is_public: { type: "boolean", description: "true: it is listed in GET /plans" },
    is_default: { type: "boolean", description: "true: the plan of whoever has no subscription (only one plan is)" },
    sort_order: { type: "integer", minimum: -1000000, maximum: 1000000 },
    limits: { type: "object", additionalProperties: { type: "integer", minimum: 0, maximum: 4294967295 }, description: "metric -> limit, for example { \"members\": 2, \"exports_per_month\": 5 }; when sent it replaces every limit of the plan" },
    features: { type: "array", items: text(), description: "The feature flags of the plan (letters, digits, \"_\" or \".\"); when sent it replaces them" },
    credits: { type: "object", additionalProperties: { type: "integer", minimum: 0 }, description: "credit type -> credits each period, for example { \"ai\": 100 }; when sent it replaces them" },
    credits_rollover: { type: "object", additionalProperties: { type: "integer", minimum: 0 },
        description: "3.1.3: credit type -> the most unused credits that pass to the next period, for example { \"ai\": 1000 } (up to twice a month of 1000); they are lost when the plan goes down or ends, and a free period never passes any. When sent it replaces them ({} = none)" },
    credits_overage: { type: "object", additionalProperties: { type: "integer", minimum: 0 },
        description: "3.1.3: credit type -> the most credits a customer may use before paying them (the overage, with CREDITS.OVERAGE.ENABLED and a card), for example { \"ai\": 500 }. Each customer sets its own limit up to this. When sent it replaces them ({} = none)" },
};

/** The body of POST /plan/add (admin). */
export const PLAN_CREATE_BODY = {
    type: "object", required: ["code", "name"],
    properties: { code: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,49}$", description: "Lower case letters, digits, \"_\" or \"-\" (at most 50); it never changes" }, ...PLAN_BODY_FIELDS },
};

/** The body of PUT /plan/edit (admin): every field is optional and the code is not accepted (it never changes). */
export const PLAN_EDIT_BODY = { type: "object", properties: PLAN_BODY_FIELDS };

const PRICE_BODY_FIELDS = {
    type: { type: "string", enum: PRICE_TYPES, default: "recurring", description: "recurring renews each period; prepaid pays period_count periods at once; lifetime is one payment" },
    amount: { type: "integer", minimum: 1, description: `Minor units of the currency (700 = 7.00), never a decimal number. With per_seat true: of one person, at most ${MAX_SEAT_AMOUNT}` },
    per_seat: { type: "boolean", default: false, description: "true: the amount is per person and period (amount x seats is charged). Only in multi-tenant mode with TENANCY.SEATS on, and never for a lifetime price. Added in 2.1r" },
    currency: text("Optional: the currency of the project (PAYMENTS.CURRENCY, in GET /app/capabilities as billing.currency) when left out. Any case; another currency is refused with 400"),
    interval: { type: "string", enum: INTERVALS, description: "Required for recurring and prepaid; a lifetime price has none" },
    interval_count: { type: "integer", minimum: 1, maximum: 366, default: 1, description: "Every how many intervals it renews" },
    period_count: { type: "integer", minimum: 1, maximum: 1200, description: "Required for a prepaid price: how many periods one payment covers" },
    trial_days: { type: "integer", minimum: 0, maximum: 366, default: 0, description: "Days of free trial" },
    provider_price_ids: { type: ["object", "null"], additionalProperties: text(), description: "The id of this price at each payment provider, for example { \"STRIPE\": \"price_...\" }" },
    sort_order: { type: "integer", minimum: -1000000, maximum: 1000000, default: 0 },
};

/** The body of POST /plan_price/add (admin). */
export const PRICE_CREATE_BODY = {
    type: "object", required: ["plan_id", "amount"],
    properties: { plan_id: integer("The plan of the price"), ...PRICE_BODY_FIELDS },
};

/** The body of PUT /plan_price/edit (admin; only a price nobody used yet). Every field the route reads is checked again, so send the amount too. */
export const PRICE_EDIT_BODY = { type: "object", required: ["amount"], properties: PRICE_BODY_FIELDS };

const COUPON_BODY_FIELDS = {
    name: { type: "string", minLength: 1, maxLength: 150, description: "The name the admin sees" },
    max_redemptions: { type: ["integer", "null"], minimum: 1, maximum: 100000000, description: "How many owners may redeem it in total (null = no limit)" },
    max_per_owner: { type: "integer", minimum: 1, maximum: 1000, description: "How many times one owner may redeem it" },
    expires_at: { type: ["string", "null"], format: "date-time", description: "Until when it can be redeemed (null = no end)" },
    applies_to_plans: { type: ["array", "null"], items: text(), description: "Plan codes it applies to (empty or null = every plan)" },
    applies_to_prices: { type: ["array", "null"], items: integer(), description: "Price ids it applies to (empty or null = every price)" },
};

/** The body of POST /coupon/add (admin): what it takes off and how long it lasts are set here and never change. */
export const COUPON_CREATE_BODY = {
    type: "object", required: ["code", "name", "discount_type"],
    properties: {
        code: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{1,49}$", description: "What the customer types: 2 to 50 letters, digits, \"_\" or \"-\" (kept upper case)" },
        discount_type: { type: "string", enum: ["percent", "amount"] },
        percent_off: { type: "integer", minimum: 1, maximum: 100, description: "Required for a percent coupon" },
        amount_off: { type: "integer", minimum: 1, description: "Required for an amount coupon: minor units of currency (500 = 5.00)" },
        currency: text("Optional for an amount coupon: the currency of the project (PAYMENTS.CURRENCY) when left out; another currency is refused with 400"),
        duration: { type: "string", enum: ["once", "repeating", "forever"], default: "once", description: "For how many charges it discounts" },
        duration_periods: { type: "integer", minimum: 1, maximum: 1200, description: "Required when duration is repeating: how many charges" },
        ...COUPON_BODY_FIELDS,
    },
};

/** The body of PUT /coupon/edit (admin): the name, the limits, the dates and the targets; what it takes off and its duration never change. */
export const COUPON_EDIT_BODY = { type: "object", properties: COUPON_BODY_FIELDS };

/** The answer of the delete routes of plans and prices. */
export const DELETED = namedSchema("BillingDeleted", { type: "object", required: ["id", "deleted"], properties: { id: integer(), deleted: { type: "boolean" } } });

/** GET /plans. */
export const PLANS_LIST = namedSchema("PlansList", {
    type: "object", required: ["plans", "default_plan", "payment_providers"],
    properties: {
        plans: { type: "array", items: PLAN },
        default_plan: text("The code of the plan of whoever has no subscription"),
        payment_providers: { type: "array", items: { type: "object", required: ["name", "flows", "renews_automatically", "saves_card_for_trial", "public_config"], properties: {
            name: text(), flows: { type: "array", items: text() },
            renews_automatically: { type: "boolean", description: "true: with this provider the next period is charged without the customer (Stripe, PayPal with RENEWAL \"automatic\", Tilopay with its saved card); false: the customer pays each period and gets a notice" },
            saves_card_for_trial: { type: "boolean", description: "true: the provider can save a payment method without charging it, so a free trial can ask for the card at the start (PLANS.TRIAL_PAYMENT_METHOD \"start\")" },
            public_config: { anyOf: [{ type: "object", additionalProperties: { type: "string" } }, { type: "null" }],
                description: "What the front end needs to open the widget of the provider, only values that are public by design at the provider (Stripe: { publishable_key } for Stripe.js; PayPal: { client_id } for its JS SDK). null when the provider needs nothing (Tilopay: its SDK token comes in the next_action) or the value is not set. Never a secret key. Added in 2.1n" },
        } }, description: "The providers that are on (empty when the payments module is off)" },
    },
});

/** A subscription: the plan of a user (single mode) or of an organization (multi-tenant mode), with its dates. */
const SUBSCRIPTION_REQUIRED = ["id", "user_id", "plan_code", "quantity", "status", "current_period_start", "current_period_end", "cancel_at_period_end", "canceled_at",
               "trial_ends_at", "past_due_since", "next_retry_at", "grace_ends_at", "renewal_attempts", "ended_at", "provider", "has_saved_payment_method", "renews_automatically", "renewal_notice_at",
               "complimentary", "ends_at", "created_date"];
const SUBSCRIPTION_FIELDS = {
        id: integer(),
        user_id: text("The user that owns it (the payer)"),
        plan_code: text(),
        quantity: maybeSeats("The seats of the company: the ones it bought on a per-seat price, or the ones the platform gave with a complimentary plan. That many people fit (the limit members of the plan does not count). null: the plan is not by seat and its limit members applies. Added in 2.1r"),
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
        renewal_notice_at: maybeDate("When the owner is told to pay the next period (PLANS.RENEWAL_NOTICE_DAYS before the end); null when it renews by itself, ends at the period end, is complimentary, or has no notice"),
        complimentary: { type: "boolean", description: "true: the platform gave this plan (POST /subscriptions): nothing is ever charged, it never becomes past_due and gets no notice to pay. Added in 2.1p.2" },
        ends_at: maybeDate("When the plan ends by itself: the end of a complimentary plan (null when it has no end) or of a prepaid one, or current_period_end when it is set to end at the period end; null when it renews. Then the owner is on the default plan. Added in 2.1p.2"),
        created_date: date(),
};

export const SUBSCRIPTION = namedSchema("Subscription", { type: "object", required: SUBSCRIPTION_REQUIRED, properties: SUBSCRIPTION_FIELDS });

const SCHEDULED_CHANGE = {
    type: "object",
    required: ["price_id", "plan_code", "plan_name", "quantity", "amount", "amount_display", "currency", "interval", "applies_at"],
    properties: {
        price_id: integer("The price the subscription moves to (the one it has when only the seats change)"), plan_code: text(), plan_name: text(IN_LANGUAGE),
        quantity: maybeSeats("The seats it will have (null: the price is not per seat). Added in 2.1r"),
        amount: money("What it will charge each period (on a per-seat price: the total of those seats)"), amount_display: text("The amount as a decimal text (\"7.00\")"), currency: text(),
        interval: { type: ["string", "null"], enum: [...INTERVALS, null] },
        applies_at: date("When it applies: the end of the current period (current_period_end). When the owner already paid the next period at this lower price, it is the start of that paid period (the plan changes then, with no charge)"),
    },
};

const NEXT_CHARGE = {
    type: "object",
    required: ["price_id", "plan_code", "quantity", "amount", "discount", "credit", "total", "total_display", "currency", "interval", "interval_count"],
    properties: {
        price_id: integer("The price of the next period: the downgrade's when one waits, else the price the subscription is on"),
        plan_code: text("The plan of that price"),
        quantity: maybeSeats("The seats of the next period (null: the price is not per seat). Added in 2.1r"),
        amount: money("The list price of the next period (on a per-seat price: the total of its seats)"),
        discount: money("What the coupon of the owner takes off"),
        credit: money("What the credit of the owner takes off (never more than what is left to pay)"),
        total: money("What POST /me/subscription/renew charges: amount - discount - credit, never below 0. The notice to pay and the renewal Tenshi makes by itself charge the same"),
        total_display: text("The total as a decimal text (\"9.00\")"), currency: text(),
        interval: { type: ["string", "null"], enum: [...INTERVALS, null] },
        interval_count: integer("Every how many intervals it renews"),
        charged_by: { type: "string", enum: ["provider", "saved_method", "customer", "none"], description: "Who charges it: provider (Stripe or PayPal renew by themselves, at the full price), saved_method (Tenshi charges the saved card), customer (it pays by hand with POST /me/subscription/renew) or none (the coupon or the credit covers it all: total is 0, nobody has to pay and it renews by itself, whether it has a saved card or not). Added in 2.1v" },
    },
};

const CURRENT_PRICE = {
    type: "object",
    required: ["price_id", "amount", "amount_display", "per_seat", "total", "total_display", "currency", "type", "interval", "interval_count"],
    properties: {
        price_id: integer("The price the subscription is on"),
        amount: money("The amount of the price: with per_seat true, of one person each period"),
        amount_display: text("The amount as a decimal text (\"190.00\")"),
        per_seat: { type: "boolean", description: "true: the price is per person. Added in 2.1r" },
        total: money("What one more period costs at this price (amount x the seats on a per-seat price, else the amount), before a coupon. What the next period charges is subscription.next_charge (it can be the price of a downgrade that waits, minus the coupon and the credit). Added in 2.1r"),
        total_display: text("The total as a decimal text"), currency: text(),
        type: { type: "string", enum: PRICE_TYPES },
        interval: { type: ["string", "null"], enum: [...INTERVALS, null], description: "null for a lifetime price" },
        interval_count: integer("Every how many intervals it renews"),
    },
};

/** The subscription of the logged-in owner (GET /me/subscription): the subscription plus its price, the downgrade that waits and the card that pays it. */
export const CURRENT_SUBSCRIPTION = namedSchema("CurrentSubscription", {
    type: "object", required: [...SUBSCRIPTION_REQUIRED, "price", "scheduled_change", "next_charge", "payment_method"],
    properties: {
        ...SUBSCRIPTION_FIELDS,
        price: { ...nullable(CURRENT_PRICE), description: "The price the subscription is on now (it can be the yearly price while GET /me/subscription \"plan\" shows the first price the plan sells); null for a plan an admin assigned with no price, or a price that no longer exists. It is NOT what the next period charges: that is next_charge" },
        next_charge: { ...nullable(NEXT_CHARGE), description: "What paying the next period charges (POST /me/subscription/renew): the price of the next period (a downgrade that waits changes it), minus the coupon and the credit of the owner. It is charged at current_period_end. When the provider renews it by itself (charged_by \"provider\") it is what the provider will charge: the price x the seats (since 2.1v; before it was null). Offer to pay it by hand only when charged_by is \"customer\" (renews_automatically false). null when there is no next charge (the subscription ends at the period end, its price is lifetime or it has none), and when the provider renews a subscription that has no price here: nobody here knows how much it charges. Added in 2.1n.2" },
        scheduled_change: { ...nullable(SCHEDULED_CHANGE), description: "The downgrade that waits for the end of the period (POST /me/subscription/change/cancel undoes it); null when none waits or the subscription is set to end at the period end" },
        payment_method: {
            ...nullable({ type: "object", required: ["brand", "last4"], properties: {
                brand: text("visa, mastercard... as the provider said it; \"paypal\" for the PayPal wallet"),
                last4: { ...nullable(text("The last 4 digits")), description: "The last 4 digits of a card; null for a wallet (PayPal has no card number to show)" },
                type: { type: "string", enum: ["card", "wallet"], description: "card: brand and last4 of a card; wallet: the PayPal account of the customer (brand \"paypal\", last4 null), or (2.1x) a card added from Apple Pay or Google Pay (see wallet). Added in 2.1n: a client that ignores it keeps working with cards" },
                wallet: { type: ["string", "null"], enum: ["apple_pay", "google_pay", null], description: "2.1x: the principal saved method came from Apple Pay or Google Pay; null otherwise" },
                expired: { type: "boolean", description: "2.1x: the principal saved method has expired: show it like a failed card (add another one or make another the principal)" } } }),
            description: "The card that pays it: 2.1x, the principal saved method of the owner when it is of the provider of the subscription (GET /me/payment_methods); else how it was paid last, only what the provider told (brand and last 4 digits of a card, or the PayPal wallet); null when it told nothing (a bank transfer, a provider that does not say)",
        },
    },
});

/** 2.1r: the seats of a company, in GET /me/subscription and GET /me/usage. */
export const SEATS = namedSchema("SeatUse", {
    type: "object", required: ["per_seat", "quantity", "limit", "used", "available"],
    properties: {
        per_seat: { type: "boolean", description: "true: the plan is paid per seat, so more can be bought (POST /me/subscription/seats)" },
        quantity: maybeSeats("The seats bought (or given with a complimentary plan); null: the plan is not by seat"),
        limit: { type: ["integer", "null"], description: "How many people fit: quantity, or the limit members of the plan (null: no limit)" },
        used: integer("The seats in use now: active members plus pending invitations"),
        available: { type: ["integer", "null"], description: "The free ones (null: no limit)" },
    },
});
const MAYBE_SEATS = { ...nullable(SEATS), description: "The seats of the company; null when the app has no seats (single mode, or TENANCY.SEATS is off). Added in 2.1r" };

/** GET /me/subscription. */
export const MY_SUBSCRIPTION = namedSchema("MySubscription", {
    type: "object", required: ["plan", "subscription", "seats", "trial_available", "complimentary"],
    properties: {
        plan: nullable(PLAN), subscription: nullable(CURRENT_SUBSCRIPTION), seats: MAYBE_SEATS,
        trial_available: { type: "boolean", description: "true: the owner never had a free trial (nor, with PLANS.TRIAL_PER_OWNER_ACCOUNT, any company of its account) and has no current subscription, so a plan with a trial starts it" },
        owner_credit: {
            type: "array", description: "The credit of the owner in each currency (empty: none), in minor units. Its next purchase or renewal in that currency uses it by itself; it is there with no subscription too. Added in 2.1v",
            items: { type: "object", required: ["currency", "amount", "amount_display"], properties: { currency: text("ISO 4217"), amount: integer("In minor units"), amount_display: text("With decimals") } },
        },
        complimentary: { type: "boolean", description: "true: the plan was given by the platform (subscription.complimentary; in a client workspace covered by its agency, the plan of the agency is). The web shows \"Complimentary plan\" and subscription.ends_at. Added in 2.1p.2" },
        covered_by_agency: { type: "boolean", description: "Only present (true) in a client workspace whose subscription is paid by its agency (TENANCY.SUB_ACCOUNT_BILLING = parent): plan is the plan of the agency, subscription is null and nothing can be bought here. It never shows anything of the payment of the agency" },
        agency_name: { type: "string", description: "With covered_by_agency: the name of the agency that pays, which the people of the workspace read (\"Covered by ...\"), as in paid_by_agency of GET /me/credits. Added in 2.1.0" },
    },
});

/** A row of the admin routes of the subscriptions: the subscription with its company, its owner and the name of its plan. */
export const SUBSCRIPTION_ROW = namedSchema("SubscriptionRow", {
    type: "object", required: [...SUBSCRIPTION_REQUIRED, "organization_id", "organization_name", "owner", "plan_name"],
    properties: {
        ...SUBSCRIPTION_FIELDS,
        organization_id: maybeText("The company that owns the subscription (multi-tenant mode); null in single mode"),
        organization_name: maybeText("The name of that company"),
        owner: {
            type: "object", required: ["id", "first_name", "last_name", "email"],
            description: "The owner of the company (the active member with the owner role); the user itself in single mode",
            properties: { id: text(), first_name: maybeText(), last_name: maybeText(), email: maybeText() },
        },
        plan_name: maybeText("The original name of the plan (null when the plan no longer exists)"),
    },
});

/** The body of POST /subscriptions (admin). */
export const ASSIGN_SUBSCRIPTION_BODY = {
    type: "object", required: ["plan_code"],
    properties: {
        plan_code: text("The code of the plan to give (GET /plans)"),
        organization_id: text("Multi-tenant mode (required there): the company that gets the plan, never the active company of the caller"),
        user_id: text("Single mode (required there): the user that gets the plan"),
        current_period_end: date("The day the complimentary plan ends (a future date). Not with forever. Without both: it ends at the end of one period of the plan"),
        forever: { type: "boolean", description: "true: the complimentary plan has no end: a free period starts by itself after each one until the platform ends it (PUT /subscriptions/{id} status). Not with current_period_end. Added in 2.1p.2" },
        quantity: seatsBody("The seats given with the plan: that many people fit, whatever its limit members says. Without it the limit of the plan applies. Added in 2.1r"),
    },
};

/** The body of PUT /subscriptions/{id} (admin). */
export const UPDATE_SUBSCRIPTION_BODY = {
    type: "object",
    properties: {
        plan_code: text("Only for a complimentary subscription: another plan, by its code. The plan of a paid one changes with POST /me/subscription/change, which charges it: here it is a 409 paid_subscription"),
        current_period_end: date("A new end of the period"),
        cancel_at_period_end: { type: "boolean", description: "true: it ends at current_period_end instead of renewing" },
        quantity: { type: ["integer", "null"], minimum: 1, maximum: MAX_SEATS, description: "Only for a complimentary subscription: the seats given with it (null: the limit members of the plan applies). The seats of a paid one change with POST /me/subscription/seats, which charges them: here it is a 409 paid_subscription. Added in 2.1r" },
        status: { type: "string", enum: ["canceled", "expired"], description: "Ends the subscription now" },
    },
};

/** The body of POST /me/subscription/cancel (every field is optional). */
export const CANCEL_SUBSCRIPTION_BODY = {
    type: "object",
    properties: {
        reason: { type: "string", enum: [...CANCEL_REASONS], description: "Why the owner cancels (GET /app/capabilities billing.cancel_reasons is the list). Kept in the subscription (cancel_reason, counted by GET /subscriptions/metrics), in the event subscription.canceled and in the audit" },
        comment: { type: "string", description: "Free text; trimmed and cut at 500 characters" },
    },
};

/** return_host (2.1r.2): the same field in the body of every route that may open the page of a provider. */
export const RETURN_HOST = text("Where the customer comes back after the provider's page: the address the app is open at (location.host), when it is the custom domain of the company. " +
    "It only counts while that domain opens the active company (the rule of GET /me/organizations/by-domain); any other text is ignored, never an error, and the customer comes back to the main domain. Added in 2.1r.2");

/** The body of POST /me/subscription. */
export const SUBSCRIBE_BODY = {
    type: "object", required: ["plan_code"],
    properties: {
        plan_code: text("The plan to buy (GET /plans)"),
        price_id: { type: "integer", description: "One of the active prices of the plan (for example the yearly one); without it, the first price to sell" },
        quantity: seatsBody("On a per-seat price: how many seats to buy. Without it, the seats in use now (active members plus pending invitations), 1 at least. Fewer than the ones in use answers 409 plan_over_limit. Paying one more period of the plan it has keeps its seats (POST /me/subscription/seats changes them). Added in 2.1r"),
        coupon_code: text("A coupon to redeem with this request (GET /me/coupons/quote shows what it does); the same Idempotency-Key never redeems twice"),
        trial: { type: "boolean", description: "true = the request only asks for the free trial: when the owner cannot have it (it was used, or the price has none) the answer is 409 trial_not_available and no payment is made. Without it (or false) a plan whose trial is not available is paid" },
        provider: text("The payment provider (GET /plans payment_providers)"), flow: text("direct, redirect..."),
        payment_method_token: text("The token of the payment method from the provider's client library (never card data)"),
        manual_method: text("For a provider that is paid by hand (a bank transfer)"), return_host: RETURN_HOST,
    },
};

/** A payment as the user sees it (it adds next_action for its owner). */
export const PAYMENT = namedSchema("BillingPayment", {
    type: "object",
    required: ["id", "reference", "user_id", "amount", "amount_display", "currency", "status", "provider", "purpose"],
    properties: {
        id: integer(), reference: text(), user_id: text(),
        organization_id: maybeText("Multi-tenant: the company it was paid for (a person may pay for several); null when it is personal. Added in 3.1.27"),
        amount: money(), amount_display: text(), currency: text(),
        status: { type: "string", enum: ["pending", "requires_action", "processing", "succeeded", "failed", "canceled", "expired", "partially_refunded", "refunded", "unknown"] },
        flow: maybeText(), provider: text(), purpose: text("subscription, renewal, change, credits..."), plan_code: maybeText(),
        quantity: maybeSeats("The seats it pays (amount is already the total); null when what it pays is not per seat. Added in 2.1r"), subscription_id: { type: ["integer", "null"] },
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
    type: "object", required: ["id", "subscription_id", "from_price_id", "to_price_id", "from_quantity", "to_quantity", "kind", "status", "effective_at", "credit", "charge", "added_seats_until"],
    properties: {
        id: integer(), subscription_id: integer(), from_price_id: { type: ["integer", "null"] }, to_price_id: integer("The same as from_price_id when only the seats change"),
        from_quantity: maybeSeats("The seats before (null: that price is not per seat). Added in 2.1r"), to_quantity: maybeSeats("The seats after (null: that price is not per seat). Added in 2.1r"),
        kind: { type: "string", enum: ["upgrade", "downgrade"] },
        status: { type: "string", enum: ["pending_payment", "applied", "scheduled", "canceled", "failed"] },
        effective_at: date(), credit: money("The unused part of the current period (0 when only seats are added)"), charge: money("What is charged now"),
        added_seats_until: maybeDate("Only when seats are added on the same price: charge pays the added seats until this date, and the dates of the period do not move. null for any other change. Added in 2.1r"),
        payment_id: { type: ["integer", "null"] }, created_date: date(),
    },
});

/** POST /me/subscription/change and POST /me/subscription/seats. */
export const CHANGE_RESULT = namedSchema("ChangeResult", {
    type: "object", required: ["change", "subscription", "payment", "next_action"],
    properties: { change: SUBSCRIPTION_CHANGE, subscription: SUBSCRIPTION, payment: nullable(PAYMENT), next_action: NEXT_ACTION },
});

/** The body of POST /me/subscription/seats (2.1r). */
export const SEATS_BODY = {
    type: "object", required: ["quantity"],
    properties: {
        quantity: seatsBody("The seats the company will have in total (not how many to add)"),
        provider: text("The payment provider of the prorated charge (GET /plans payment_providers)"), flow: text("direct, redirect..."),
        payment_method_token: text("The token of the payment method from the provider's client library (never card data)"),
        manual_method: text("For a provider that is paid by hand (a bank transfer)"), return_host: RETURN_HOST,
    },
};

/** 2.1p: one metric over the limit of a plan (the plan fit). */
export const PLAN_FIT_OVER = namedSchema("PlanFitOver", {
    type: "object", required: ["metric", "limit", "used"],
    properties: {
        metric: { type: "string", description: "members (with TENANCY.SEATS: active members plus pending invitations) or client_workspaces (with TENANCY.SUB_ACCOUNTS: the workspaces the agency owns, not paused, handed over nor closed)" },
        limit: integer("The limit of the plan (the seats to buy, on a per-seat price)"), used: integer("What is active now"),
        members: integer("Only for members: the active members in used"), invitations: integer("Only for members: the pending invitations in used"),
    },
});

/** GET /me/subscription/fit?plan_code= (2.1p): whether what the company has active fits the plan. */
export const PLAN_FIT = namedSchema("PlanFit", {
    type: "object", required: ["plan_code", "fits", "over"],
    properties: {
        plan_code: text(),
        fits: { type: "boolean", description: "false: a move to this plan answers 409 plan_over_limit until what is over is adjusted" },
        over: { type: "array", items: PLAN_FIT_OVER, description: "Empty when it fits. The quotas of a period (*_per_month) never count" },
        quantity: integer("2.1r: the seats it was measured with, when the request sent them: they take the place of the limit members of the plan"),
    },
});

/** GET /me/subscription/quote (2.1v). */
export const PURCHASE_QUOTE = namedSchema("PurchaseQuote", {
    type: "object",
    required: ["plan_code", "price_id", "currency", "unit_amount", "unit_amount_display", "quantity", "subtotal", "subtotal_display", "discount", "discount_display", "coupon_code", "credit", "credit_display",
               "total", "total_display", "renews_current", "period_start", "period_end", "trial"],
    properties: {
        plan_code: text(), price_id: integer("The price that would be bought"), currency: text(),
        unit_amount: money("The amount of the price: of one seat, when it is per seat"), unit_amount_display: text("The amounts as decimal texts (\"7.00\")"),
        quantity: maybeSeats("The seats (null: the price is not per seat)"),
        subtotal: money("unit_amount x quantity"), subtotal_display: text(),
        discount: money("What the coupon takes off: a coupon already redeemed, or else coupon_code"), discount_display: text(),
        coupon_code: maybeText("The coupon that gives the discount, or null"),
        credit: money("What the credit of the owner pays (GET /me/subscription owner_credit)"), credit_display: text(),
        total: money("What POST /me/subscription charges now: subtotal - discount - credit, or 0 with a free trial. 0: it starts with no payment"), total_display: text(),
        renews_current: { type: "boolean", description: "true: it is the price the owner already has (or any price of its plan, on a free trial), so it pays one more period after the one in course; false: the subscription starts now" },
        period_start: date("The start of the period this purchase pays (with a trial: the first one after it)"), period_end: maybeDate("Its end; null for a lifetime price"),
        trial: {
            ...nullable({ type: "object", required: ["days", "first_charge_at", "first_charge", "first_charge_display"], properties: {
                days: integer("The days of the free trial"), first_charge_at: date("When the trial ends and the first charge comes"),
                first_charge: money("How much it is, with the coupon and the credit the owner has today"), first_charge_display: text(),
            } }),
            description: "The free trial this purchase would start; null: there is none to start (the price has none, or it was already used)",
        },
    },
});

/** GET /me/subscription/change/quote and GET /me/subscription/seats/quote. */
export const CHANGE_QUOTE = namedSchema("ChangeQuote", {
    type: "object",
    required: ["kind", "applies", "in_trial", "from_price_id", "to_price_id", "to_plan_code", "from_quantity", "to_quantity", "currency", "current_amount", "new_amount", "credit", "charge_now",
               "leftover_credit", "charge_now_display", "credit_display", "effective_at", "new_period_start", "new_period_end", "added_seats_until", "over"],
    properties: {
        over: { type: "array", items: PLAN_FIT_OVER, description: "2.1p: what the company has active over the limits of the new plan (the same as GET /me/subscription/fit); empty: it fits. Not empty: the change answers 409 plan_over_limit" },
        kind: { type: "string", enum: ["upgrade", "downgrade"] },
        applies: { type: "string", enum: ["now", "period_end"], description: "now, or at the end of the current period (a downgrade)" },
        in_trial: { type: "boolean", description: "true: no credit and no charge, the trial keeps its end" },
        from_price_id: integer(), to_price_id: integer(), to_plan_code: text(), currency: text(),
        from_quantity: maybeSeats("The seats it has now (null: its price is not per seat). Added in 2.1r"), to_quantity: maybeSeats("The seats it would have (null: the new price is not per seat). Added in 2.1r"),
        current_amount: money("What each period costs now (with its seats, on a per-seat price)"), new_amount: money("What each period would cost (with the new seats, on a per-seat price)"),
        credit: money("The unused part of the current period (0 when only seats are added: that period goes on)"),
        charge_now: money("What the change charges at once (the same code as the change). 0 also when it would be under PLANS.MIN_PRORATED_CHARGE, which no provider accepts"),
        leftover_credit: money("Credit that stays with the owner when it is more than the new price"),
        charge_now_display: text(), credit_display: text(),
        effective_at: date(), new_period_start: date("The period the subscription has after the change (the same one when only seats are added)"),
        new_period_end: date("When new_amount is charged next"),
        added_seats_until: maybeDate("Only for more seats on the same price: charge_now pays the added seats until this date, and the billing date does not move. null for any other change. Added in 2.1r"),
    },
});

/** POST /me/subscription/resume (the subscription and whether something was resumed). */
export const RESUME_RESULT = namedSchema("ResumeResult", {
    type: "object", required: [...SUBSCRIPTION_REQUIRED, "resumed"],
    properties: { ...SUBSCRIPTION_FIELDS, resumed: { type: "boolean", description: "false: it was not set to end (nothing to undo)" } },
});

const MONEY_BY_CURRENCY = (description: string) => ({
    type: "object", description: `${description} By currency, in minor units: { "USD": 12000, "CRC": 450000 }. Amounts of different currencies are never added; {} when there is none`,
    additionalProperties: { type: "integer" },
});

/** GET /subscriptions/metrics (the platform). */
export const SUBSCRIPTION_METRICS = namedSchema("SubscriptionMetrics", {
    type: "object",
    required: ["generated_at", "tenancy", "counted_by", "range", "mrr_past_due", "mrr", "arr", "counts", "complimentary_active", "paid_seats", "plans", "new_subscriptions", "trials_started", "trials_converted",
               "conversion_rate", "churned", "churned_by_reason", "active_at_start", "churn_rate", "revenue", "series"],
    properties: {
        generated_at: date("When it was calculated (the answer is kept 60 seconds when the module cache is on)"),
        tenancy: { type: "string", enum: ["single", "multi"] },
        counted_by: { type: "string", enum: ["organization", "user"], description: "What a count counts: a company (multi-tenant mode) or an account (single mode). Every owner has at most one current subscription" },
        range: { type: "object", required: ["from", "to"], description: "The range the \"in the range\" fields are about: from included, to excluded", properties: { from: date(), to: date() } },
        mrr_past_due: { type: "string", enum: ["include", "exclude"], description: "Whether a past_due subscription still in its grace days is in mrr (the query mrr_past_due)" },
        mrr: MONEY_BY_CURRENCY("Monthly recurring revenue now: the price the next renewal charges (the current price, times its seats when it is per seat, minus the recurring discount of the coupon, never minus the credit), normalized to a month, of every active subscription and, with mrr_past_due include, every past_due one in its grace days. No trials, no paused ones, no prepaid or lifetime prices."),
        arr: MONEY_BY_CURRENCY("Annual recurring revenue: mrr x 12."),
        counts: {
            type: "object", required: ["active", "trialing", "past_due", "cancel_scheduled", "paused"],
            description: "The current paid subscriptions now (never a complimentary one: those are complimentary_active). A paused one (the company is suspended) is only in paused; cancel_scheduled are the ones that end at the end of the period (they are also in active, trialing or past_due)",
            properties: { active: integer(), trialing: integer(), past_due: integer(), cancel_scheduled: integer(), paused: integer() },
        },
        complimentary_active: integer("The current complimentary subscriptions now (plans the platform gave with POST /subscriptions), not paused. They are not in counts, plans, mrr, new_subscriptions nor churn. Added in 2.1p.2"),
        paid_seats: integer("The seats paid now: the sum of the seats of the subscriptions on a per-seat price (active and past_due, not paused, not complimentary). 0 when no plan is sold per seat. Added in 2.1r"),
        plans: {
            type: "array", description: "By plan: the subscribers (active and past_due, not paused), their paid seats and their mrr",
            items: { type: "object", required: ["plan_code", "plan_name", "subscribers", "paid_seats", "mrr"], properties: {
                plan_code: text(), plan_name: maybeText("null when the plan no longer exists"), subscribers: integer(), paid_seats: integer("The paid_seats of the plan. Added in 2.1r"), mrr: MONEY_BY_CURRENCY("The mrr of the plan."),
            } },
        },
        new_subscriptions: integer("New paid subscriptions in the range: not a complimentary one, not one that started as a free trial (those are trials_started and, when they pay, trials_converted) and not one that replaces another because the owner bought another plan (unless the one replaced was complimentary: then it is a new paying customer). New customers that pay in the range = new_subscriptions + trials_converted"),
        trials_started: integer("Free trials that started in the range"),
        trials_converted: integer("Free trials whose first paid period started in the range (a charge of 0, a coupon of 100 % or a credit, counts as paid)"),
        conversion_rate: { type: ["number", "null"], description: "trials_converted / trials_started of the range (0 to 1, 4 decimals); null when no trial started" },
        churned: integer("Subscriptions that ended (canceled or expired) in the range. Not churn: a free trial that ended without ever paying, a subscription that another plan bought by the same owner replaced (plan_replaced), and a complimentary one"),
        churned_by_reason: {
            type: "object", required: [...CHURN_REASON_KEYS], description: "churned by why: what the owner chose (too_expensive, missing_features, not_using, switching, other), what the platform did " +
                "(organization_closed, admin, provider_canceled), unknown (canceled with no reason), expired_unpaid (the renewal never got paid) and expired (a prepaid or lifetime subscription whose periods ended). The values add up to churned",
            properties: Object.fromEntries(CHURN_REASON_KEYS.map(key => [key, integer()])),
        },
        active_at_start: integer("The paying subscriptions on the first day of the range (started before, not ended, past their trial, not complimentary): the base of churn_rate"),
        churn_rate: { type: ["number", "null"], description: "churned / active_at_start (0 to 1, 4 decimals); null when there were none at the start" },
        revenue: MONEY_BY_CURRENCY("What was charged with success in the range minus what was refunded in it (payments of plans and of packs of credits; a charge of 0 has no payment and adds 0). It is empty when the module payments is off."),
        series: {
            type: "array", description: "The last 12 calendar months of the clock of the server, the current one included, oldest first. The mrr of a past month is not kept: only the one of now is given",
            items: { type: "object", required: ["month", "new", "churned", "revenue"], properties: {
                month: text("\"2026-12\""), new: integer(), churned: integer(), revenue: MONEY_BY_CURRENCY("The revenue of the month."),
            } },
        },
    },
});

/** A coupon an owner redeemed (POST /me/coupons/redeem, GET /me/coupons). */
export const COUPON_REDEMPTION = namedSchema("CouponRedemption", {
    type: "object", required: ["id", "coupon_id", "code", "name", "discount_type", "duration", "uses_left", "status", "created_date", "limited_to_plans"],
    properties: {
        id: integer(), coupon_id: integer(), code: maybeText(), name: maybeText(),
        discount_type: { type: ["string", "null"], enum: ["percent", "amount", null] },
        percent_off: { type: ["integer", "null"] }, amount_off: { type: ["integer", "null"], description: "Minor units of currency" }, currency: maybeText(),
        duration: { type: ["string", "null"], enum: ["once", "repeating", "forever", null] },
        uses_left: { type: ["integer", "null"], description: "Charges the discount still applies to; null = forever" },
        status: { type: "string", enum: ["active", "used"] }, created_date: date(),
        limited_to_plans: { type: ["array", "null"], items: { type: "string" },
            description: "The codes of the plans it is for (a coupon limited to some prices: the plans of those prices); it takes nothing off a pack of credits. null: every plan, and the packs of credits. Added in 2.1v" },
    },
});

/** GET /me/coupons. */
export const MY_COUPONS = namedSchema("MyCoupons", { type: "array", items: COUPON_REDEMPTION });

/** GET /me/coupons/quote. */
export const COUPON_QUOTE = namedSchema("CouponQuote", {
    type: "object", required: ["code", "currency", "quantity", "price", "discount_amount", "total", "discount"],
    properties: {
        code: text("The coupon, upper case"), currency: text(),
        quantity: maybeSeats("The seats it was calculated with, on a per-seat price (null for the others). Added in 2.1r"),
        price: money("The price before the coupon (on a per-seat price: the total of the seats)"), discount_amount: money("What the coupon takes off the first charge: once over the total, never per seat"),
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

/** The body of PUT /me/plan_intent (and plan_intent of POST /auth/register). */
export const PLAN_INTENT_BODY = {
    type: "object", required: ["plan_code"],
    properties: {
        plan_code: text("The code of an active, public plan (GET /plans)"),
        price_id: { type: ["integer", "null"], description: "One of the active prices of that plan; null or missing = the plan only" },
        quantity: { type: ["integer", "null"], minimum: 1, maximum: MAX_SEATS, description: "The seats chosen, only for a price per seat (per_seat in GET /plans); null or missing = none chosen. The checkout sends it in POST /me/subscription. Added in 2.1r" },
    },
};

/** plan_intent of GET /me/context and the answer of PUT /me/plan_intent: the plan a person chose before paying. */
export const PLAN_INTENT = namedSchema("PlanIntent", {
    type: "object", required: ["plan_code", "price_id", "quantity", "plan_name", "created_date"],
    properties: {
        plan_code: text(), price_id: { type: ["integer", "null"] }, quantity: maybeSeats("The seats the person chose (null: none, or the price is not per seat). Added in 2.1r"), plan_name: text(`The name of the plan. ${IN_LANGUAGE}`),
        created_date: { type: "string", format: "date-time", description: "When it was chosen; it expires PLANS.INTENT_TTL_DAYS days later" },
        has_plan: { type: "boolean", description: "Only in GET /me/context: who pays in this session has a plan already (bought, on trial or given by an admin), so the choice is only an idea of another plan and nobody is sent to choose again. Added in 2.5" },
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
    type: "object", required: ["plan", "seats", "metrics"],
    properties: {
        plan: text("The code of the plan"),
        seats: MAYBE_SEATS,
        metrics: {
            type: "array",
            items: {
                type: "object", required: ["metric", "period", "limit", "used", "remaining", "resets_at"],
                properties: {
                    metric: text(), name: maybeText("Its name for people, in the language of the request (null: no module declares it)"), period: QUOTA_PERIOD,
                    limit: { type: ["integer", "null"], description: "null: unlimited" }, used: integer(), remaining: { type: ["integer", "null"] }, resets_at: maybeDate(),
                },
            },
        },
    },
});

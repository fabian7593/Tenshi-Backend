import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { PAYMENT } from "@TenshiJS/builtin/billing/BillingSchemas";
import { IN_LANGUAGE, TRANSLATIONS, translationsBody } from "@TenshiJS/i18n/TranslationSchemas";
import { CREDIT_ACTION_TEXTS } from "@TenshiJS/credits/CreditActions";
import { CREDIT_PACK_TEXTS } from "@TenshiJS/builtin/credits/validations/CreditValidations";

/*
    The contract of the answers of the AI credits routes (module credits). test/e2e/ContractResponsesBilling.e2e.test.ts checks real
    answers against these schemas.
*/

const maybeText = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const date = (description?: string) => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const integer = (description?: string) => ({ type: "integer", ...(description ? { description } : {}) });

const BALANCE_FIELDS = {
    owner: { type: "object", required: ["type", "id"], properties: { type: { type: "string", enum: ["user", "organization"] }, id: text() } },
    balance: integer("Credits the owner has"),
    reserved: integer("Credits held by AI calls that did not finish"),
    available: integer("balance - reserved: what can be spent now"),
    total: { ...integer(), description: "3.1.27: what the available ones are part of: the credits of the period (used or not) and of the packs not used up yet" },
    low: { type: "boolean", description: "Most of them are used (CREDITS.LOW_NOTICE_PERCENT, 80 %): the same rule as the notice credits.low" },
    expiring_soon: { type: "array", items: { type: "object", required: ["credits", "expires_at"], properties: { credits: integer(), expires_at: date() } } },
};

/** GET /me/credits: the balance of the wallet. */
export const CREDIT_BALANCE = namedSchema("CreditBalance", {
    type: "object", required: ["owner", "balance", "reserved", "available", "total", "low", "expiring_soon", "paid_by_agency"], properties: {
        ...BALANCE_FIELDS,
        balance: { type: ["integer", "null"] }, reserved: { type: ["integer", "null"] }, available: { type: ["integer", "null"] }, total: { type: ["integer", "null"] },
        paid_by_agency: {
            anyOf: [{ type: "object", required: ["name", "has_credits", "used_this_month"], properties: {
                name: text("The agency that pays"), has_credits: { type: "boolean", description: "false: none are left, ask the agency" },
                used_this_month: integer("What this workspace used this month (UTC)") } }, { type: "null" }],
            description: "Only in the workspace of a client whose agency pays the credits (TENANCY.SUB_ACCOUNT_CREDITS \"shared\"): the numbers of the wallet are null, " +
                "because they are of the agency. null for everybody else",
        },
    },
});

/** GET /me/credits/clients: how much of the credits of an agency each client used this month. */
export const CREDITS_BY_CLIENT = namedSchema("CreditsByClient", {
    type: "object", required: ["month", "shared", "total", "own", "clients"], properties: {
        month: text("The calendar month (UTC): 2026-12"), shared: { type: "boolean", description: "false: every client has its own credits, or there are no agencies" }, total: integer("Everything used this month"), own: integer("What the agency used itself"),
        clients: { type: "array", items: { type: "object", required: ["id", "name", "used"], properties: { id: text("The client workspace"), name: text(), used: integer() } } },
    },
});

/** 2.1x. The payment of a purchase row (amount in minor units, as GET /me/payments). */
const PURCHASE_PAYMENT = namedSchema("CreditPurchasePayment", {
    type: "object", required: ["id", "reference", "amount", "amount_display", "currency", "status", "method", "receipt_id"],
    properties: {
        id: integer("The payment (GET /me/payments/{id})"), reference: text(), amount: integer("Minor units of the currency (150 = 1.50)"),
        amount_display: text("The amount as /me/payments writes it: 1.50"), currency: text("ISO 4217"), status: text("succeeded, refunded, partially_refunded..."),
        method: { type: ["object", "null"], required: ["type", "brand", "last4"], description: "The card or wallet that paid (as subscription.payment_method); null when the provider did not say",
                  properties: { type: { type: "string", enum: ["card", "wallet"] }, brand: maybeText(), last4: maybeText() } },
        receipt_id: { type: ["integer", "null"], description: "The receipt: GET /me/receipts/get?id= and /me/receipts/pdf?id=. null without a receipt, or when the viewer may not read receipts (multi-tenant: no organization.billing). The admin wallet reads it at GET /payments/{id}/receipt" },
    },
});

/** One row of the ledger (never edited or deleted). */
export const CREDIT_ENTRY = namedSchema("CreditLedgerEntry", {
    type: "object", required: ["id", "type", "amount", "balance_after", "reserved_after", "available_after", "reason", "reference", "action", "used_by", "created_date", "payment"],
    properties: {
        id: integer(), type: text("grant, purchase, reserve, release, consume, expire, refund or adjust"), amount: integer(),
        balance_after: { type: ["integer", "null"], description: "null in the workspace of a client whose agency pays" },
        reserved_after: { type: ["integer", "null"] }, available_after: { type: ["integer", "null"] },
        reason: maybeText("Why. The charge of an action says its name: in /me/credits/history in the language of Accept-Language, when the action has a version in it"), reference: maybeText(),
        action: maybeText("The action of spendCredits that held (reserve) or spent (consume) the credits, such as product_description; null for the rest (AI calls, plans, packs)"),
        used_by: { anyOf: [{ type: "object", required: ["id", "name"], properties: { id: text(), name: text() } }, { type: "null" }],
                   description: "The client workspace that used credits of its agency; null: the owner of the wallet" },
        created_date: date(),
        payment: { anyOf: [PURCHASE_PAYMENT, { type: "null" }], description: "2.1x: the payment of a purchase row (a pack bought); null for every other row" },
    },
});

const HISTORY = {
    type: "object", required: ["rows", "pagination"],
    properties: { rows: { type: "array", items: CREDIT_ENTRY }, pagination: { $ref: "#/components/schemas/Pagination" } },
};

/** GET /me/credits/history: a page of the ledger, the newest first. */
export const CREDIT_HISTORY = namedSchema("CreditHistory", HISTORY);

/** GET /credits/wallets/:ownerType/:ownerId (admin): the balance and a page of the ledger. */
export const CREDIT_WALLET = namedSchema("CreditWallet", {
    type: "object", required: ["owner", "balance", "reserved", "available", "total", "low", "expiring_soon", "paid_by", "history"], properties: {
        ...BALANCE_FIELDS, history: HISTORY,
        paid_by: { anyOf: [{ type: "object", required: ["id", "name"], properties: { id: text(), name: text() } }, { type: "null" }],
                   description: "The agency whose credits this client workspace uses: give them to the agency (an adjustment that adds is refused here, 409)" },
    },
});

const PACK_ANSWER = {
    id: integer(), name: text(IN_LANGUAGE), credits: integer(), price: integer("Minor units of the currency (700 = 7.00)"), currency: text(),
    is_active: { type: "boolean" }, sort_order: integer(), created_date: date(), updated_date: date(),
};
const PACK_REQUIRED = ["id", "name", "credits", "price", "currency", "is_active", "sort_order"];

/** A pack of credits on sale. */
export const CREDIT_PACK = namedSchema("CreditPackOnSale", { type: "object", required: PACK_REQUIRED, properties: PACK_ANSWER });

/** A pack as the admin routes answer it (GET /credit_pack/get_all, get, POST add, PUT edit): the original name and its translations. */
export const CREDIT_PACK_ADMIN = namedSchema("CreditPackAdmin", {
    type: "object", required: [...PACK_REQUIRED, "translations"], properties: { ...PACK_ANSWER, name: text("The original name"), translations: TRANSLATIONS },
});

/** GET /me/credits/packs. */
export const CREDIT_PACKS = namedSchema("CreditPacksList", { type: "array", items: CREDIT_PACK });

/** GET /me/credits/packs/:id/quote: what its purchase would charge now. */
export const CREDIT_PACK_QUOTE = namedSchema("CreditPackQuote", {
    type: "object", required: ["pack_id", "credits", "currency", "price", "price_display", "discount", "discount_display", "coupon_code", "total", "total_display"],
    properties: {
        pack_id: integer(), credits: integer("The credits it gives"), currency: text(),
        price: integer("The price of the pack, in minor units of the currency (700 = 7.00)"), price_display: text("The amounts as decimal texts (\"7.00\")"),
        discount: integer("What a coupon the owner already redeemed takes off"), discount_display: text(),
        coupon_code: maybeText("The coupon that gives the discount, or null"),
        total: integer("What POST /me/credits/packs/:id/purchase charges now: price - discount (never 0)"), total_display: text(),
    },
});

/** POST /me/credits/packs/:id/purchase: the payment (its next action says what the client does) and the balance (the credits arrive when the payment succeeds). */
export const CREDIT_PURCHASE = namedSchema("CreditPurchaseResult", {
    type: "object", required: ["payment", "next_action", "credits"],
    properties: { payment: PAYMENT, next_action: { type: ["object", "null"], additionalProperties: true }, credits: CREDIT_BALANCE },
});

/** 3.1.3: GET, PUT and DELETE /me/credits/auto-pay: how the wallet pays by itself, and what may be chosen. */
export const CREDIT_AUTO_PAY = namedSchema("CreditAutoPay", {
    type: "object", required: ["setting", "options"],
    properties: {
        setting: {
            type: ["object", "null"], description: "What the owner chose; null = nothing (the AI stops when the credits run out)",
            required: ["mode", "is_active", "pack_id", "threshold", "max_per_month", "overage_limit", "owed", "charges_this_month", "charging", "paused", "paused_at", "pause_reason", "max_loss_usd"],
            properties: {
                mode: { type: "string", enum: ["top_up", "overage"] }, is_active: { type: "boolean" }, pack_id: integer("The pack it buys, or whose price per credit the overage pays"),
                threshold: integer("top_up: it buys when the available credits go below this"), max_per_month: integer("top_up: the most purchases a month"),
                overage_limit: integer("overage: the most credits used and not paid yet"), owed: integer("overage: the credits used and not paid yet"),
                charges_this_month: integer("top_up: the purchases started this month"), charging: { type: "boolean", description: "A charge is on its way" },
                paused: { type: "boolean", description: "A charge failed: nothing is charged by itself until POST /me/credits/auto-pay/retry (an overage owed also pauses the AI)" },
                paused_at: { type: ["string", "null"], format: "date-time" }, pause_reason: maybeText(),
                max_loss_usd: { type: "number", description: "overage: what the AI of the limit costs the platform if it is never paid (US dollars)" },
            },
        },
        options: {
            type: "object", required: ["top_up", "overage", "card"],
            properties: {
                top_up: { type: "object", required: ["available", "max_per_month"], properties: { available: { type: "boolean" }, max_per_month: integer("The most a customer may choose (CREDITS.AUTO_TOP_UP.MAX_PER_MONTH)") } },
                overage: { type: "object", required: ["available", "plan_max", "max_loss_usd"], properties: { available: { type: "boolean" }, plan_max: integer("The overage_max of the plan (0 = none)"),
                           max_loss_usd: { type: "number", description: "What the AI of plan_max costs if it is never paid (US dollars): shown before turning it on" } } },
                card: { type: ["object", "null"], required: ["provider", "brand", "last4", "chargeable"], description: "The principal card that pays (null = none: add one in /me/payment_methods)",
                        properties: { provider: text(), brand: maybeText(), last4: maybeText(), chargeable: { type: "boolean", description: "It can be charged by itself (a transfer or SINPE cannot)" } } },
            },
        },
    },
});

/** 3.1.3: POST /me/credits/auto-pay/retry: the payment of the retry and the state after it. */
export const CREDIT_AUTO_PAY_RETRY = namedSchema("CreditAutoPayRetry", {
    type: "object", required: ["payment", "auto_pay"], properties: { payment: PAYMENT, auto_pay: CREDIT_AUTO_PAY },
});

/** 3.1.5: GET and PUT /me/credits/caps: the monthly caps of the credits. */
const CAP_LIMIT = { type: ["integer", "null"], minimum: 0, description: "The credits a month (0 = none at all); null = no cap" };
export const CREDIT_CAPS = namedSchema("CreditCaps", {
    type: "object", required: ["enabled", "month", "resets_at", "mine", "wallet", "roles", "people", "paid_by_agency"],
    properties: {
        paid_by_agency: maybeText("The name of the agency that pays the credits of this client workspace: there is nothing to cap here (mine is the cap of a person of its team); else null"),
        enabled: { type: "boolean", description: "CREDITS.CAPS.ENABLED: false = no cap is checked nor can be set" },
        month: { type: "string", description: "The month of the caps (UTC), e.g. 2026-12" },
        resets_at: { type: "string", format: "date-time", description: "When the caps start again (the first day of the next month, UTC)" },
        mine: {
            type: "object", required: ["limit", "source", "used"], description: "The cap of the viewer and what it used this month",
            properties: { limit: CAP_LIMIT, source: { type: ["string", "null"], enum: ["role", "user", null], description: "role: the cap of its role; user: its own exception" },
                          used: integer("The credits the viewer used this month") },
        },
        wallet: {
            type: ["object", "null"], required: ["limit", "used"], description: "Who manages the billing only (else null): the cap of the whole wallet",
            properties: { limit: CAP_LIMIT, used: integer("The credits the whole wallet used this month") },
        },
        roles: {
            type: ["array", "null"], description: "Who manages the billing of an organization only (else null): the roles below its level and their cap",
            items: { type: "object", required: ["code", "name", "level", "monthly_credits"],
                     properties: { code: text(), name: text(), level: integer("The level of the role"), monthly_credits: CAP_LIMIT } },
        },
        people: {
            type: ["array", "null"], description: "Who manages the billing of an organization only (else null): the exceptions of people whose role is below its level",
            items: { type: "object", required: ["user_id", "name", "email", "role_code", "monthly_credits", "used"],
                     properties: { user_id: text(), name: text(), email: maybeText(), role_code: maybeText(),
                                   monthly_credits: integer("The cap of the person (it wins over the one of its role)"), used: integer("What the person used this month") } },
        },
    },
});

/** POST /credits/wallets/:ownerType/:ownerId/adjust (admin): the new row and the balance. */
export const CREDIT_ADJUSTMENT = namedSchema("CreditAdjustmentResult", {
    type: "object", required: ["entry", "credits"], properties: { entry: CREDIT_ENTRY, credits: CREDIT_BALANCE },
});

/** 2.1p.2: GET /me/credits/prices: what each active action costs ("Write a product description: 5 credits"). */
export const CREDIT_ACTION_PRICES_ON_SALE = namedSchema("CreditActionPricesList", {
    type: "array",
    items: {
        type: "object", required: ["code", "name", "description", "credits"],
        properties: { code: text("The action (product_description)"), name: text(`What the screens show. ${IN_LANGUAGE}`), description: maybeText(IN_LANGUAGE), credits: integer("What one run costs") },
    },
});

/** 2.1p.2: the price of an action as the admin routes answer it (GET /credit_action_price/get_all, get, PUT edit). */
export const CREDIT_ACTION_PRICE = namedSchema("CreditActionPrice", {
    type: "object", required: ["id", "code", "name", "description", "translations", "credits", "is_active", "declared", "created_date", "updated_date"],
    properties: {
        id: integer(), code: text("Declared in the code (declareCreditAction); it never changes"), name: text("The original name"), description: maybeText("The original description"),
        translations: TRANSLATIONS,
        credits: integer("What one run costs (0 = free)"), is_active: { type: "boolean", description: "false = the action is free: nothing is reserved nor charged" },
        declared: { type: "boolean", description: "false = the code no longer declares the action: nothing charges it" },
        created_date: date(), updated_date: date(),
    },
});

/** 2.1p.2: GET /credit_action_price/get_all. */
export const CREDIT_ACTION_PRICES = namedSchema("CreditActionPriceList", { type: "array", items: CREDIT_ACTION_PRICE });

/** 2.1p.2: POST /examples/credits/product-description, the sample of spendCredits("product_description"). */
export const CREDIT_ACTION_EXAMPLE = namedSchema("CreditActionExampleResult", {
    type: "object", required: ["done", "action", "credits"],
    properties: {
        done: { type: "boolean" }, action: text("The action charged"),
        credits: integer("What it costs (charged when the answer ends well; 0 when the action is free or the module credits is off)"),
    },
});

//*************************************** */
//   The bodies of the admin routes
//*************************************** */

const PACK_FIELDS = {
    name: { type: "string", minLength: 1, maxLength: 150, description: "The name people see (the original: the one of who has no translation)" },
    translations: translationsBody(CREDIT_PACK_TEXTS),
    credits: { type: "integer", minimum: 1, description: "How many credits the pack gives" },
    price: { type: "integer", minimum: 1, description: "Minor units of the currency (700 = 7.00), never a decimal number" },
    currency: { type: "string", pattern: "^[A-Za-z]{3}$", description: "Optional: the currency of the project (PAYMENTS.CURRENCY) when left out. Any case; another currency is refused with 400" },
    is_active: { type: "boolean", default: true, description: "false takes it off sale without deleting it" },
    sort_order: { type: "integer", description: "Smaller numbers show first" },
};

/** POST /credit_pack/add (admin). */
export const CREDIT_PACK_CREATE_BODY = { type: "object", required: ["name", "credits", "price"], properties: PACK_FIELDS };

/** PUT /credit_pack/edit (admin): what it sells (credits, price, currency) never changes: a pack may be sold already. */
export const CREDIT_PACK_EDIT_BODY = {
    type: "object", properties: { name: PACK_FIELDS.name, translations: PACK_FIELDS.translations, is_active: PACK_FIELDS.is_active, sort_order: PACK_FIELDS.sort_order },
};

const RATE_FIELDS = {
    provider: { type: "string", minLength: 1, maxLength: 50, description: "The AI provider (\"*\" = any provider)" },
    model: { type: "string", minLength: 1, maxLength: 150, description: "The model (\"*\" = any model)" },
    input_per_million: { type: "integer", minimum: 0, description: "Credits per million input tokens" },
    output_per_million: { type: "integer", minimum: 0, description: "Credits per million output tokens" },
    cached_input_per_million: { type: ["integer", "null"], minimum: 0, description: "Credits per million cached input tokens; null = cached input costs as input" },
};

/** GET /ai_credit_rate/options (admin): the providers and models to choose from. */
export const AI_CREDIT_RATE_OPTIONS = namedSchema("AiCreditRateOptions", {
    type: "object", required: ["providers"],
    properties: {
        providers: {
            type: "array",
            items: {
                type: "object", required: ["provider", "configured", "models"],
                properties: {
                    provider: { type: "string", description: "The code of the provider, as a rate stores it" },
                    configured: { type: "boolean", description: "An AI profile of this app uses it" },
                    models: {
                        type: "array",
                        items: { type: "object", required: ["model", "configured"], properties: { model: { type: "string" }, configured: { type: "boolean" } } },
                    },
                },
            },
        },
    },
});

/** POST /ai_credit_rate/add (admin). */
export const AI_CREDIT_RATE_CREATE_BODY = {
    type: "object", required: ["provider", "model", "input_per_million", "output_per_million"], properties: RATE_FIELDS,
};

/** PUT /ai_credit_rate/edit (admin): only the rates change; the provider and the model never do. */
export const AI_CREDIT_RATE_EDIT_BODY = {
    type: "object",
    properties: { input_per_million: RATE_FIELDS.input_per_million, output_per_million: RATE_FIELDS.output_per_million, cached_input_per_million: RATE_FIELDS.cached_input_per_million },
};

/** 2.1p.2: PUT /credit_action_price/edit (admin): at least one field; the code never changes. */
export const CREDIT_ACTION_PRICE_EDIT_BODY = {
    type: "object", minProperties: 1,
    properties: {
        credits: { type: "integer", minimum: 0, description: "What one run costs from now on (0 = free)" },
        name: { type: "string", minLength: 1, maxLength: 150, description: "What the screens show (the original: the one of who has no translation)" },
        description: { type: ["string", "null"], maxLength: 500 },
        translations: translationsBody(CREDIT_ACTION_TEXTS),
        is_active: { type: "boolean", description: "false = the action is free (nothing is reserved nor charged)" },
    },
};

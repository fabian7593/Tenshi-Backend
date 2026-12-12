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
    expiring_soon: { type: "array", items: { type: "object", required: ["credits", "expires_at"], properties: { credits: integer(), expires_at: date() } } },
};

/** GET /me/credits: the balance of the wallet. */
export const CREDIT_BALANCE = namedSchema("CreditBalance", {
    type: "object", required: ["owner", "balance", "reserved", "available", "expiring_soon"], properties: BALANCE_FIELDS,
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
    type: "object", required: ["id", "type", "amount", "balance_after", "reserved_after", "available_after", "reason", "reference", "action", "created_date", "payment"],
    properties: {
        id: integer(), type: text("grant, purchase, reserve, release, consume, expire, refund or adjust"), amount: integer(),
        balance_after: integer(), reserved_after: integer(), available_after: integer(),
        reason: maybeText("Why. The charge of an action says its name: in /me/credits/history in the language of Accept-Language, when the action has a version in it"), reference: maybeText(),
        action: maybeText("The action of spendCredits that held (reserve) or spent (consume) the credits, such as export_pdf; null for the rest (AI calls, plans, packs)"),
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
    type: "object", required: ["owner", "balance", "reserved", "available", "expiring_soon", "history"], properties: { ...BALANCE_FIELDS, history: HISTORY },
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

/** POST /credits/wallets/:ownerType/:ownerId/adjust (admin): the new row and the balance. */
export const CREDIT_ADJUSTMENT = namedSchema("CreditAdjustmentResult", {
    type: "object", required: ["entry", "credits"], properties: { entry: CREDIT_ENTRY, credits: CREDIT_BALANCE },
});

/** 2.1p.2: GET /me/credits/prices: what each active action costs ("Export to PDF: 5 credits"). */
export const CREDIT_ACTION_PRICES_ON_SALE = namedSchema("CreditActionPricesList", {
    type: "array",
    items: {
        type: "object", required: ["code", "name", "description", "credits"],
        properties: { code: text("The action (export_pdf)"), name: text(`What the screens show. ${IN_LANGUAGE}`), description: maybeText(IN_LANGUAGE), credits: integer("What one run costs") },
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

/** 2.1p.2: POST /examples/credits/export, the sample of spendCredits("export_pdf"). */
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
    currency: { type: "string", pattern: "^[A-Za-z]{3}$", description: "ISO 4217 such as USD (any case; kept upper case)" },
    is_active: { type: "boolean", default: true, description: "false takes it off sale without deleting it" },
    sort_order: { type: "integer", description: "Smaller numbers show first" },
};

/** POST /credit_pack/add (admin). */
export const CREDIT_PACK_CREATE_BODY = { type: "object", required: ["name", "credits", "price", "currency"], properties: PACK_FIELDS };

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

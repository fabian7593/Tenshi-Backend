import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { PAYMENT } from "@TenshiJS/builtin/billing/BillingSchemas";
import { SUPPORTED_LANGUAGES } from "@TenshiJS/i18n/Languages";

/*
    The contract of the answers of the payments and the receipts. A payment is the one of billing (BillingPayment: its owner also
    gets next_action). test/e2e/ContractResponsesBilling.e2e.test.ts checks real answers against these schemas.
*/

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const maybeText = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const date = (description?: string) => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const maybeDate = (description?: string) => ({ type: ["string", "null"], format: "date-time", ...(description ? { description } : {}) });
const integer = (description?: string) => ({ type: "integer", ...(description ? { description } : {}) });
const money = (description?: string) => ({ type: "integer", description: description ?? "Minor units of the currency (700 = 7.00)" });

const LAST_FAILURE = maybeText("Why it failed. With status pending or requires_action (2.1v): why the last try failed, for example card_declined; the page of the provider is still open and another card can pay it");
const QUANTITY = { type: ["integer", "null"], description: "2.1r: the seats it pays (amount is already the total); in a change (purpose change), the seats after it, so more seats on the same price say 5 when 2 were added to 3. null when what it pays is not per seat" };

export { PAYMENT };

/** A list of payments. */
export const PAYMENTS = namedSchema("PaymentsList", { type: "array", items: PAYMENT });

/** Who paid, with names (2.1w): only in the two answers of the admin. */
const PAYER_FIELDS = {
    organization: { type: ["object", "null"], required: ["id", "name"], properties: { id: text(), name: text() },
                    description: "2.1w: the company it was paid for (null in single mode: the payment is of the person)" },
    payer: { type: ["object", "null"], required: ["id", "name", "email"],
             properties: { id: text("The same as user_id"), name: text("First and last name of the account (empty when it has none)"), email: text() },
             description: "2.1w: the account that paid (null: the account does not exist any more)" },
    plan_name: { type: ["string", "null"], description: "The name of the plan in the language of the request (null: the payment is not for a plan)" },
};

/** GET /payments: a payment of anybody, with who paid it. */
export const ADMIN_PAYMENTS = namedSchema("AdminPaymentsList", { type: "array", items: namedSchema("AdminPayment", {
    allOf: [PAYMENT, { type: "object", required: ["organization", "payer"], properties: PAYER_FIELDS }],
}) });

/** GET /me/payments/:id: the payment, its next action and the proofs of a manual payment. */
export const PAYMENT_DETAIL = namedSchema("PaymentDetail", {
    type: "object",
    required: ["id", "reference", "amount", "currency", "status", "provider", "purpose", "next_action", "proofs"],
    properties: {
        id: integer(), reference: text(), user_id: text(), amount: money(), amount_display: text(), currency: text(), status: text(), flow: maybeText(),
        provider: text(), purpose: text(), plan_code: maybeText(), quantity: QUANTITY, subscription_id: { type: ["integer", "null"] }, amount_refunded: money(),
        failure_reason: LAST_FAILURE, created_date: date(), succeeded_at: maybeDate(),
        next_action: { type: "object", additionalProperties: true, description: "What the client does next (type: none, redirect, embedded, authenticate, manual_instructions)" },
        proofs: { type: "array", items: { type: "object", additionalProperties: true } },
    },
});

/** GET /payments/:id (admin): the payment with its refunds, proofs and the webhook events that touched it. */
export const PAYMENT_ADMIN_DETAIL = namedSchema("PaymentAdminDetail", {
    type: "object",
    required: ["id", "reference", "amount", "currency", "status", "provider", "purpose", "organization", "payer", "refunds", "proofs", "events"],
    properties: {
        ...PAYER_FIELDS,
        id: integer(), reference: text(), user_id: text(), amount: money(), amount_display: text(), currency: text(), status: text(), flow: maybeText(),
        provider: text(), purpose: text(), plan_code: maybeText(), quantity: QUANTITY, subscription_id: { type: ["integer", "null"] }, amount_refunded: money(),
        failure_reason: LAST_FAILURE, created_date: date(), succeeded_at: maybeDate(),
        refunds: { type: "array", items: { type: "object", required: ["id", "payment_id", "amount", "currency", "status"],
            properties: { id: integer(), payment_id: integer(), amount: money(), currency: text(), status: text(), reason: maybeText(), created_by: maybeText(),
                          failure_reason: maybeText(), created_date: date() } } },
        proofs: { type: "array", items: { type: "object", additionalProperties: true } },
        events: { type: "array", items: { type: "object", required: ["id", "provider", "type", "status"],
            properties: { id: integer(), provider: text(), provider_event_id: maybeText(), type: text(), status: text(), error: maybeText(), received_at: maybeDate(), processed_at: maybeDate() } } },
    },
});
/** POST /payments/:id/refund (admin). */
export const REFUND_RESULT = namedSchema("RefundResult", {
    type: "object", required: ["payment", "refund"],
    properties: {
        payment: PAYMENT,
        refund: { type: "object", required: ["id", "payment_id", "amount", "currency", "status"],
            properties: { id: integer(), payment_id: integer(), amount: money(), currency: text(), status: text(), reason: maybeText(), created_by: maybeText(),
                          failure_reason: maybeText(), created_date: date() } },
    },
});

/** The proof of a manual payment. */
export const PAYMENT_PROOF = namedSchema("PaymentProof", {
    type: "object", required: ["id", "payment_id", "file_name", "content_type", "size", "status"],
    properties: {
        id: integer(), payment_id: integer(), file_name: text(), content_type: text(), size: integer("Bytes"),
        status: { type: "string", enum: ["pending", "approved", "rejected"] }, reviewed_by: maybeText(), review_note: maybeText(), reviewed_at: maybeDate(), created_date: date(),
    },
});

const PARTY = {
    type: "object", required: ["name", "tax_id", "address", "email"],
    properties: { name: maybeText(), tax_id: maybeText(), address: { type: "array", items: { type: "string" } }, email: maybeText() },
};

/** One receipt in a list. */
export const RECEIPT_SUMMARY = namedSchema("ReceiptSummary", {
    type: "object", required: ["id", "number", "payment_id", "currency", "total", "total_display", "language", "issued_at", "refunded_total"],
    properties: {
        id: integer(), number: text("R-2026-000123"), payment_id: integer(), currency: text(), total: money("What was charged"), total_display: text(),
        language: { type: "string", enum: [...SUPPORTED_LANGUAGES] }, issued_at: date(), refunded_total: money("Refunded since it was issued"),
    },
});

/** GET /me/receipts. */
export const RECEIPTS_LIST = namedSchema("ReceiptsList", { type: "array", items: RECEIPT_SUMMARY });

/** A receipt in full (a snapshot taken when it was issued, plus the refunds made after). */
export const RECEIPT = namedSchema("Receipt", {
    type: "object",
    required: ["id", "number", "payment_id", "currency", "total", "total_display", "language", "issued_at", "seller", "buyer", "lines", "discount", "credit_applied",
               "payment", "refunds", "refunded_total"],
    properties: {
        id: integer(), number: text(), payment_id: integer(), currency: text(), total: money(), total_display: text(),
        language: { type: "string", enum: [...SUPPORTED_LANGUAGES] }, issued_at: date(),
        seller: PARTY, buyer: PARTY,
        lines: { type: "array", items: { type: "object", required: ["description", "quantity", "amount", "amount_display"],
            properties: { description: text(), quantity: integer("The seats, in a plan paid per seat (amount is already their total); 1 in the other lines"), amount: money(), amount_display: text() } } },
        discount: money("What a coupon took off"), credit_applied: money("What the unused credit of the plan took off"),
        payment: { type: "object", required: ["id", "reference", "provider"],
            properties: { id: integer(), reference: text(), provider: text(), provider_payment_id: maybeText(),
                method: { anyOf: [{ type: "object", required: ["brand", "last4"], properties: { brand: maybeText(), last4: maybeText(), type: { type: "string", enum: ["card", "wallet"], description: "card (default) or wallet: the PayPal account (brand paypal, last4 null). Added in 2.1n" } } }, { type: "null" }] } } },
        refunds: { type: "array", items: { type: "object", required: ["amount", "amount_display", "date"], properties: { amount: money(), amount_display: text(), date: date() } },
                   description: "The refunds made to the payment after the receipt was issued (the receipt itself never changes)" },
        refunded_total: money(),
    },
});

/** 2.1x. One saved payment method (never a ref of the provider nor a card number). */
export const PAYMENT_METHOD = namedSchema("PaymentMethod", {
    type: "object",
    required: ["id", "provider", "type", "brand", "last4", "exp_month", "exp_year", "wallet", "role", "expired", "expires_soon", "created_date"],
    properties: {
        id: integer(),
        provider: text("stripe, tilopay or fake"),
        type: { type: "string", enum: ["card", "wallet"], description: "wallet: added from Apple Pay or Google Pay (brand and last4 are the card inside)" },
        brand: maybeText("visa, mastercard, amex... as the provider says it"),
        last4: maybeText("The last 4 digits (never more)"),
        exp_month: { type: ["integer", "null"], description: "1 to 12; null when the provider does not say it (Tilopay)" },
        exp_year: { type: ["integer", "null"], description: "Four digits; null when the provider does not say it" },
        wallet: { type: ["string", "null"], enum: ["apple_pay", "google_pay", null] },
        role: { type: ["string", "null"], enum: ["principal", "backup", null], description: "principal: what the renewals charge; backup: tried once when the principal is declined" },
        expired: { type: "boolean", description: "The expiry month has passed (computed)" },
        expires_soon: { type: "boolean", description: "It expires within 30 days (computed; false once expired)" },
        created_date: maybeDate(),
    },
});

/** 2.1x. GET /me/payment_methods (and the answer of PATCH and DELETE). */
export const PAYMENT_METHOD_LIST = namedSchema("PaymentMethodList", {
    type: "object",
    required: ["methods", "providers", "renews_automatically", "renewal_provider"],
    properties: {
        methods: { type: "array", items: PAYMENT_METHOD, description: "The principal first, then the backup, then the newest" },
        providers: { type: "array", items: text(), description: "The providers that can save a method now (POST /me/payment_methods { provider }); empty: none can" },
        renews_automatically: { type: "boolean", description: "The current plan is charged without the person: its principal cannot be removed then" },
        renewal_provider: maybeText("The provider of that renewal, or null"),
    },
});

/** 2.1x. POST /me/payment_methods: the pending method and what the front end does next. */
export const PAYMENT_METHOD_STARTED = namedSchema("PaymentMethodStarted", {
    type: "object",
    required: ["id", "next_action"],
    properties: {
        id: integer("The pending method: POST /me/payment_methods/{id}/confirm when the person finished at the provider"),
        next_action: { type: "object", required: ["type"], additionalProperties: true,
                       description: "embedded (Stripe: client_secret of a SetupIntent and publishable_key, for the Payment Element or the Express Checkout Element) or redirect (Tilopay, the fake one: url)" },
    },
});

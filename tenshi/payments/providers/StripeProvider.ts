import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { isNotAtProvider, PaymentError } from "tenshi/payments/PaymentErrors";
import { callProvider, headerValue, parseJsonBody, PaymentFetch } from "tenshi/payments/PaymentHttp";
import { timestampedSignatureProblem } from "tenshi/security/HmacSignature";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    CreatePaymentInput, PaymentCapabilities, PaymentLookup, PaymentMethodSummary, PaymentStatus, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ChangeRecurringInput, ChangeRecurringResult, ProviderPublicConfig, ResumeRecurringResult,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, WebhookRequest,
    SavedAtProvider, SavedMethodDetails, SetupConfirmInput, SetupConfirmResult, SetupStartInput, SetupStartResult,
} from "tenshi/payments/PaymentTypes";

/*
    Stripe (https://docs.stripe.com/api), with its REST API and plain fetch (no SDK dependency).

      direct     a PaymentIntent confirmed at once with the PaymentMethod Stripe.js made in the browser.
                 If the bank asks for 3-D Secure the PaymentIntent is "requires_action": the front end
                 finishes it with stripe.handleNextAction({ clientSecret }) (or the redirect url), and the
                 webhook payment_intent.succeeded confirms it.
      redirect   a Checkout Session (Stripe's hosted page). With a plan that has PROVIDER_PRICE_IDS.STRIPE
                 it is a Checkout Session in subscription mode: Stripe renews it by itself (invoice.paid).
                 A per-seat price (2.1r) sends its seats as the quantity of the line: Stripe charges unit price x quantity every period
                 ("10 uses incurs a cost of 10 times the base price", https://docs.stripe.com/billing/subscriptions/quantities, read on
                 2026-12-09).
                 To save a card for a free trial without charging (PLANS.TRIAL_PAYMENT_METHOD "start") the same session
                 gets subscription_data[trial_period_days] and payment_method_collection=always: it completes with
                 payment_status "no_payment_required", and Stripe charges the first period when the trial ends.
      embedded   a PaymentIntent that is NOT confirmed: its client_secret goes to the Payment Element
                 (Stripe's widget); the webhook confirms the payment.

    PCI: this class never receives card numbers. The direct flow gets a PaymentMethod id ("pm_...")
    made by Stripe.js in the customer's browser: the card data goes from the browser to Stripe, never
    through this server, so the application stays out of most of the PCI DSS scope (SAQ A / A-EP).

    Every create and refund sends an Idempotency-Key: a retry of the same request (a timeout, the
    queue) never charges or refunds twice. Requests are form-encoded, as the Stripe API expects.
    Webhooks are checked with the official Stripe-Signature scheme (t=, v1= HMAC-SHA256 of
    "<t>.<raw body>" with the endpoint secret "whsec_...", and a time tolerance).
*/

/**
    The Stripe API version every call is pinned to (header Stripe-Version), so the answers and the webhooks of an
    account that Stripe upgrades keep the shape this adapter reads. Changelog: https://docs.stripe.com/changelog
    (PAYMENTS.PROVIDERS.STRIPE.API_VERSION overrides it; set the same version on the webhook endpoint in the dashboard).
*/
export const STRIPE_API_VERSION = "2026-11-18.endive";

/** The PaymentIntent statuses of Stripe, as the statuses of Tenshi. */
const INTENT_STATUS: Record<string, PaymentStatus> = {
    succeeded: "succeeded",
    requires_action: "requires_action",
    requires_source_action: "requires_action",
    requires_payment_method: "failed",
    processing: "pending",
    requires_confirmation: "pending",
    requires_capture: "pending",
    canceled: "canceled",
};

/** What a Checkout Session is read with to find the card behind it (https://docs.stripe.com/api/expanding_objects, read on 2026-12-07). */
const SESSION_EXPAND = "expand[]=payment_intent.payment_method&expand[]=setup_intent.payment_method&expand[]=subscription.default_payment_method";

/** The payment_intent.* webhooks and the status each one means. */
const INTENT_EVENTS: Record<string, PaymentStatus> = {
    "payment_intent.succeeded": "succeeded",
    "payment_intent.payment_failed": "failed",
    "payment_intent.canceled": "canceled",
    "payment_intent.processing": "pending",
    "payment_intent.requires_action": "requires_action",
};

/** A moment of Stripe (seconds) as an ISO 8601 text, or null. */
function dateOrNull(seconds: unknown): string | null {
    return Number.isSafeInteger(seconds) && (seconds as number) > 0 ? new Date((seconds as number) * 1000).toISOString() : null;
}

/**
 * The period an invoice of a renewal pays: the one of its line that ends last (invoice.period_start and period_end are of the period BEFORE it:
 * "the period end is one month after the last invoice"). https://docs.stripe.com/api/invoices/line_item (read on 2026-12-10)
 */
function paidPeriodOf(invoice: any): { periodStart: string | null; periodEnd: string | null } {
    const periods = (Array.isArray(invoice?.lines?.data) ? invoice.lines.data : []).map((line: any) => line?.period)
        .filter((period: any) => Number.isSafeInteger(period?.start) && Number.isSafeInteger(period?.end) && period.end > period.start)
        .sort((a: any, b: any) => b.end - a.end);
    return { periodStart: dateOrNull(periods[0]?.start), periodEnd: dateOrNull(periods[0]?.end) };
}

/** An id of a Stripe object that may come expanded ({ id }) or as text. */
function idOf(value: unknown): string | null {
    if (typeof value === "string" && value !== "") return value;
    if (value && typeof value === "object" && typeof (value as any).id === "string") return (value as any).id;
    return null;
}

/**
 * The brand and last 4 digits of an EXPANDED PaymentMethod (card.brand, card.last4), or null: the id of a payment method that was not
 * expanded, or a method that is not a card, says nothing. Only these two values are kept, never more.
 * https://docs.stripe.com/api/payment_methods/object#payment_method_object-card (read on 2026-12-07)
 */
export function cardSummaryOf(method: unknown): PaymentMethodSummary | null {
    const card = (method as any)?.card;
    if (!card || typeof card.last4 !== "string" || !/^\d{4}$/.test(card.last4)) return null;
    return { brand: typeof card.brand === "string" && card.brand !== "" ? card.brand.slice(0, 30) : null, last4: card.last4, type: "card" };
}

/**
 * 2.1x. What an EXPANDED card PaymentMethod is: brand, last 4, expiry and the wallet it came from (card.wallet.type "apple_pay" or
 * "google_pay"; any other wallet counts as a plain card). null when it is not a card.
 * https://docs.stripe.com/api/payment_methods/object#payment_method_object-card-wallet (read on 2026-12-12)
 */
export function savedMethodOf(method: unknown): SavedMethodDetails | null {
    const summary = cardSummaryOf(method);
    if (summary === null) return null;
    const card = (method as any).card;
    const walletType = String(card?.wallet?.type ?? "");
    const wallet = walletType === "apple_pay" || walletType === "google_pay" ? walletType : null;
    const month = Number(card?.exp_month);
    const year = Number(card?.exp_year);
    return {
        type: wallet ? "wallet" : "card", brand: summary.brand, last4: summary.last4, wallet,
        expMonth: Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
        expYear: Number.isInteger(year) && year >= 2000 && year <= 2200 ? year : null,
    };
}

/**
 * 2.1x. An EXPANDED card PaymentMethod that a customer keeps at Stripe (the default_payment_method of a subscription, the card of a
 * renewal), as a saved method: its id, its customer and its details. null when it is not expanded or not a card.
 */
export function savedAtStripeOf(method: unknown, customer: unknown = null): SavedAtProvider | null {
    const ref = idOf(method);
    const details = savedMethodOf(method);
    if (ref === null || details === null) return null;
    return { ref, customerRef: idOf((method as any).customer) ?? idOf(customer), details };
}

/** A whole amount of minor units, or null. */
function minorOrNull(value: unknown): number | null {
    return Number.isSafeInteger(value) ? value as number : null;
}

export class StripeProvider implements IPaymentProvider {
    readonly name = "stripe";
    private readonly apiUrl: string;
    private readonly apiVersion: string;
    private readonly timeoutMs: number;
    private readonly fetchImpl: PaymentFetch;
    private readonly now: () => number;

    constructor(private readonly settings: PaymentProviderConfig, options: PaymentProviderOptions) {
        this.apiUrl = String(settings.API_URL || "https://api.stripe.com").replace(/\/+$/, "");
        this.apiVersion = String(settings.API_VERSION || STRIPE_API_VERSION).trim();
        this.timeoutMs = options.timeoutMs;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.now = options.now ?? Date.now;
    }

    capabilities(): PaymentCapabilities {
        return { flows: ["direct", "redirect", "embedded"], refunds: true, partialRefunds: true,
                 subscriptions: true, recurringCharges: false, setupPaymentMethod: true, webhooks: "signed" };
    }

    /** The publishable key (pk_...) is public by design: Stripe.js needs it in the browser. null when it is not set. */
    publicConfig(): ProviderPublicConfig | null {
        const key = String(this.settings.PUBLISHABLE_KEY ?? "").trim();
        return key === "" ? null : { publishable_key: key };
    }

    //*************************************** */
    //   HTTP
    //*************************************** */

    /** A call to the Stripe API with the secret key (never in a message: callProvider only reports host and status). */
    private request(method: "GET" | "POST" | "DELETE", path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<any> {
        const headers: Record<string, string> = { Authorization: `Bearer ${String(this.settings.SECRET_KEY ?? "")}`, "Stripe-Version": this.apiVersion };
        if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
        return callProvider(`${this.apiUrl}${path}`, { method, headers, form, timeoutMs: this.timeoutMs, provider: "Stripe" }, this.fetchImpl);
    }

    /** The metadata every object gets: Stripe sends it back in the webhooks, so we find our payment. */
    private metadata(input: CreatePaymentInput, prefix: string = "metadata"): Record<string, string> {
        const fields: Record<string, string> = {
            [`${prefix}[tenshi_reference]`]: input.reference,
            [`${prefix}[tenshi_payment_id]`]: String(input.paymentId),
        };
        for (const [key, value] of Object.entries(input.metadata ?? {})) {
            fields[`${prefix}[${key}]`] = String(value);
        }
        return fields;
    }

    //*************************************** */
    //   Start a payment
    //*************************************** */

    async createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        switch (input.flow) {
            case "direct": return this.createDirect(input);
            case "redirect": return this.createCheckoutSession(input);
            case "embedded": return this.createEmbedded(input);
            default: throw new PaymentError("flow_not_supported", `Stripe does not offer the ${input.flow} flow: use direct, redirect or embedded`);
        }
    }

    /**
     * Direct: confirm=true with the PaymentMethod of Stripe.js. payment_method_types[]=card (instead of
     * automatic_payment_methods) keeps it to cards, the only method a token of the direct flow can be,
     * and return_url lets Stripe answer a 3-D Secure redirect url when the bank asks for one.
     */
    private async createDirect(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const token = String(input.paymentMethodToken ?? "").trim();
        if (token === "") {
            throw new PaymentError("invalid_request", "The direct flow of Stripe needs payment_method_token: the PaymentMethod id (pm_...) made by Stripe.js");
        }
        const intent = await this.request("POST", "/v1/payment_intents", {
            amount: String(input.amount),
            currency: input.currency.toLowerCase(),
            payment_method: token,
            [this.cardOnlyField()]: "card",
            confirm: "true",
            "expand[0]": "payment_method",
            return_url: input.returnUrl,
            description: input.description,
            ...this.metadata(input),
        }, input.idempotencyKey);
        return this.intentResult(intent);
    }

    /**
     * The field that keeps a PaymentIntent to cards. From API version 2026-09-30.endive Stripe removed
     * payment_method_types (it answers 400 payment_method_types_no_longer_supported) and offers
     * allowed_payment_method_types (added in 2026-07-29.dahlia); an older pinned version keeps the old field.
     */
    private cardOnlyField(): string {
        return this.apiVersion.slice(0, 10) >= "2026-07-29" ? "allowed_payment_method_types[0]" : "payment_method_types[0]";
    }

    /** Embedded: a PaymentIntent the Payment Element confirms in the browser. */
    private async createEmbedded(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const intent = await this.request("POST", "/v1/payment_intents", {
            amount: String(input.amount),
            currency: input.currency.toLowerCase(),
            "automatic_payment_methods[enabled]": "true",
            description: input.description,
            ...this.metadata(input),
        }, input.idempotencyKey);
        return {
            providerPaymentId: String(intent.id),
            status: "pending",
            nextAction: {
                type: "embedded", provider: this.name, client_secret: intent.client_secret ?? null,
                publishable_key: String(this.settings.PUBLISHABLE_KEY ?? "") || null,
            },
        };
    }

    /** Redirect: a Checkout Session, in subscription mode when the plan has a Stripe price. */
    private async createCheckoutSession(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        const priceId = input.setup ? (input.setup.providerPriceId ?? null) : (input.subscription?.providerPriceId ?? null);
        if (input.setup && !priceId) {
            throw new PaymentError("invalid_request", "Stripe saves the card of a free trial through a subscription: the price needs PROVIDER_PRICE_IDS.STRIPE");
        }
        const form: Record<string, string> = {
            success_url: input.returnUrl,
            cancel_url: input.cancelUrl,
            client_reference_id: input.reference,
            // In subscription mode Stripe multiplies its price by the seats; in payment mode the amount already is the total
            "line_items[0][quantity]": String((priceId ? (input.setup ?? input.subscription)?.quantity : null) ?? 1),
            ...this.metadata(input),
        };
        if (input.customer.email) form.customer_email = input.customer.email;
        if (priceId) {
            // Stripe renews it by itself every period (invoice.paid / invoice.payment_failed webhooks)
            form.mode = "subscription";
            form["line_items[0][price]"] = priceId;
            Object.assign(form, this.metadata(input, "subscription_data[metadata]"));
            if (input.setup) {
                // A free trial that asks for the card first: Stripe saves it now, charges nothing, and charges the first period when the trial ends
                form["subscription_data[trial_period_days]"] = String(input.setup.trialDays);
                form.payment_method_collection = "always";
            }
        } else {
            form.mode = "payment";
            form["line_items[0][price_data][currency]"] = input.currency.toLowerCase();
            form["line_items[0][price_data][unit_amount]"] = String(input.amount);
            form["line_items[0][price_data][product_data][name]"] = input.description;
            Object.assign(form, this.metadata(input, "payment_intent_data[metadata]"));
        }
        const session = await this.request("POST", "/v1/checkout/sessions", form, input.idempotencyKey);
        if (typeof session.url !== "string" || session.url === "") {
            throw new PaymentError("provider_error", "Stripe created the checkout session without a url");
        }
        return { providerPaymentId: String(session.id), status: "pending", nextAction: { type: "redirect", url: session.url } };
    }

    /** The answer of a PaymentIntent: its status and what the front end must do. */
    private intentResult(intent: any): ProviderPaymentResult {
        const status = INTENT_STATUS[String(intent.status)] ?? "pending";
        const result: ProviderPaymentResult = { providerPaymentId: String(intent.id), status, nextAction: { type: "none" } };
        const method = cardSummaryOf(intent.payment_method);
        if (method) result.paymentMethod = method;
        if (status === "requires_action") {
            result.nextAction = {
                type: "authenticate", provider: this.name, client_secret: intent.client_secret ?? null,
                url: intent.next_action?.redirect_to_url?.url ?? null,
            };
        }
        if (status === "failed") {
            result.failureReason = intent.last_payment_error?.code ?? "payment_failed";
        }
        return result;
    }

    //*************************************** */
    //   Read, confirm, cancel
    //*************************************** */

    /** A Checkout Session id starts with "cs_", a PaymentIntent with "pi_". */
    private isSession(providerPaymentId: string): boolean {
        return String(providerPaymentId).startsWith("cs_");
    }

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        const id = encodeURIComponent(providerPaymentId);
        if (this.isSession(providerPaymentId)) {
            const session = await this.request("GET", `/v1/checkout/sessions/${id}?${SESSION_EXPAND}`);
            return {
                status: this.sessionStatus(session),
                amount: minorOrNull(session.amount_total),
                currency: typeof session.currency === "string" ? session.currency.toUpperCase() : null,
                providerSubscriptionId: idOf(session.subscription),
                ...(this.sessionMethod(session) ? { paymentMethod: this.sessionMethod(session) } : {}),
                ...(this.sessionSaved(session) ? { savedMethod: this.sessionSaved(session) } : {}),
            };
        }
        const intent = await this.request("GET", `/v1/payment_intents/${id}?expand[]=payment_method`);
        const result = this.intentResult(intent);
        return {
            status: result.status,
            // requires_payment_method: the last card was declined (or none was tried yet) and the widget still takes another one
            ...(result.status === "failed" ? { mayRetry: true } : {}),
            ...(result.paymentMethod ? { paymentMethod: result.paymentMethod } : {}),
            failureReason: result.failureReason ?? null,
            amount: minorOrNull(intent.amount_received) || minorOrNull(intent.amount),
            currency: typeof intent.currency === "string" ? intent.currency.toUpperCase() : null,
        };
    }

    /** The card of a Checkout Session read with SESSION_EXPAND: the one of its payment, of its trial setup or of its subscription. */
    private sessionMethod(session: any): PaymentMethodSummary | null {
        return cardSummaryOf(session?.payment_intent?.payment_method) ?? cardSummaryOf(session?.setup_intent?.payment_method)
            ?? cardSummaryOf(session?.subscription?.default_payment_method) ?? null;
    }

    /**
     * 2.1x. The card a Checkout Session of a subscription leaves at Stripe to charge the next periods: the default_payment_method of its
     * subscription (Checkout sets it), or the card of its trial setup. A session of one payment keeps no card (no setup_future_usage).
     */
    private sessionSaved(session: any): SavedAtProvider | null {
        if (session?.mode !== "subscription" && session?.mode !== "setup") return null;
        return savedAtStripeOf(session?.subscription?.default_payment_method, session?.customer)
            ?? savedAtStripeOf(session?.setup_intent?.payment_method, session?.customer)
            ?? savedAtStripeOf(session?.payment_intent?.payment_method, session?.customer);
    }

    /** The object behind an event that carries only ids: one more read, with the method expanded. Best effort: a failure says nothing. */
    private async readSession(sessionId: string | null): Promise<any> {
        if (!sessionId) return null;
        try {
            return await this.request("GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}?${SESSION_EXPAND}`);
        } catch {
            return null;
        }
    }

    private async readIntent(intentId: string | null): Promise<any> {
        if (!intentId) return null;
        try {
            return await this.request("GET", `/v1/payment_intents/${encodeURIComponent(intentId)}?expand[]=payment_method`);
        } catch {
            return null;
        }
    }

    /** "paid" (or nothing to pay, a trial) is paid; an expired session is canceled; the rest waits. */
    private sessionStatus(session: any): PaymentStatus {
        if (session.payment_status === "paid" || session.payment_status === "no_payment_required") return "succeeded";
        if (session.status === "expired") return "canceled";
        return "pending";
    }

    /** Stripe needs no step after the customer approved: the state is read again. */
    async confirmPayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        return this.retrievePayment(providerPaymentId);
    }

    /**
     * Cancels a PaymentIntent or expires a Checkout Session. Stripe refuses it when the payment is
     * already final (it succeeded): that error is NOT hidden, so the caller reads the payment again
     * instead of marking as canceled something that was paid.
     */
    async cancelPayment(providerPaymentId: string): Promise<void> {
        const id = encodeURIComponent(providerPaymentId);
        if (this.isSession(providerPaymentId)) {
            await this.request("POST", `/v1/checkout/sessions/${id}/expire`, {});
        } else {
            await this.request("POST", `/v1/payment_intents/${id}/cancel`, {});
        }
    }

    //*************************************** */
    //   Refunds and subscriptions
    //*************************************** */

    /**
     * Refunds a PaymentIntent (a Checkout Session is refunded through its PaymentIntent). A full refund
     * sends no amount: Stripe refunds everything that is left. Stripe only accepts three reasons, so
     * ours travels in the metadata.
     */
    async refund(input: RefundInput): Promise<ProviderRefundResult> {
        let paymentIntent: string | null = input.providerPaymentId;
        if (this.isSession(input.providerPaymentId)) {
            const session = await this.request("GET", `/v1/checkout/sessions/${encodeURIComponent(input.providerPaymentId)}`);
            paymentIntent = idOf(session.payment_intent);
            if (paymentIntent === null) {
                throw new PaymentError("refund_not_supported",
                    "This Stripe checkout session has no PaymentIntent to refund (a subscription is refunded on its invoice, in the Stripe dashboard)");
            }
        }
        // tenshi_refund_key: findRefund looks the refund up by it when its answer was lost
        const form: Record<string, string> = { payment_intent: paymentIntent, "metadata[tenshi_reference]": input.reference,
                                               "metadata[tenshi_refund_key]": input.idempotencyKey };
        if (!input.full) form.amount = String(input.amount);
        if (input.reason) form["metadata[tenshi_reason]"] = input.reason.slice(0, 450);
        const refund = await this.request("POST", "/v1/refunds", form, input.idempotencyKey);
        return this.refundResult(refund);
    }

    /** A Stripe refund object as the result of Tenshi. */
    private refundResult(refund: any): ProviderRefundResult {
        const status = String(refund.status);
        if (status === "succeeded") return { providerRefundId: String(refund.id), status: "succeeded" };
        if (status === "failed" || status === "canceled") {
            return { providerRefundId: String(refund.id), status: "failed", failureReason: refund.failure_reason ?? status };
        }
        // "pending" or "requires_action": Stripe finishes it later
        return { providerRefundId: String(refund.id), status: "pending" };
    }

    //*************************************** */
    //   Reconciliation
    //*************************************** */

    /**
     * A payment whose answer was lost: by its id, or with the Search API by the metadata every object
     * of Tenshi carries (tenshi_reference, also in payment_intent_data of a Checkout Session). A
     * Checkout Session whose answer was lost never reached the customer (nobody got its url), so it
     * cannot be paid: not found then is the truth. Stripe indexes the search in about a minute; the
     * service waits PAYMENTS.RECONCILE_AFTER_MINUTES before it trusts a "not found".
     */
    async findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup> {
        if (lookup.providerPaymentId) {
            return { found: true, providerPaymentId: lookup.providerPaymentId, ...(await this.retrievePayment(lookup.providerPaymentId)) };
        }
        const query = encodeURIComponent(`metadata['tenshi_reference']:'${lookup.reference.replace(/'/g, "")}'`);
        const answer = await this.request("GET", `/v1/payment_intents/search?query=${query}&limit=1`);
        const intent = Array.isArray(answer.data) ? answer.data[0] : null;
        if (!intent) return { found: false };
        const result = this.intentResult(intent);
        return {
            found: true, providerPaymentId: String(intent.id), status: result.status, failureReason: result.failureReason ?? null,
            amount: minorOrNull(intent.amount_received) || minorOrNull(intent.amount),
            currency: typeof intent.currency === "string" ? intent.currency.toUpperCase() : null,
        };
    }

    /** A refund whose answer was lost: by its id, or among the refunds of the PaymentIntent by metadata.tenshi_refund_key. */
    async findRefund(lookup: RefundLookup): Promise<ProviderRefundLookup> {
        if (lookup.providerRefundId) {
            return { found: true, ...this.refundResult(await this.request("GET", `/v1/refunds/${encodeURIComponent(lookup.providerRefundId)}`)) };
        }
        let paymentIntent: string | null = lookup.providerPaymentId;
        if (this.isSession(lookup.providerPaymentId)) {
            const session = await this.request("GET", `/v1/checkout/sessions/${encodeURIComponent(lookup.providerPaymentId)}`);
            paymentIntent = idOf(session.payment_intent);
            if (paymentIntent === null) return { found: false };
        }
        const answer = await this.request("GET", `/v1/refunds?payment_intent=${encodeURIComponent(paymentIntent)}&limit=100`);
        const refund = (Array.isArray(answer.data) ? answer.data : []).find((item: any) => item?.metadata?.tenshi_refund_key === lookup.idempotencyKey);
        return refund ? { found: true, ...this.refundResult(refund) } : { found: false };
    }

    //*************************************** */
    //   2.1x: the saved payment methods
    //*************************************** */

    /**
     * The customer the new method belongs to: the one Tenshi already knows for this owner, else the customer of the subscription
     * Stripe renews (its default_payment_method can only be a method of that customer), else a new customer with the email.
     */
    private async customerFor(input: SetupStartInput): Promise<string> {
        if (input.providerCustomerRef) return input.providerCustomerRef;
        if (input.providerSubscriptionId) {
            const subscription = await this.request("GET", `/v1/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`);
            const customer = idOf(subscription?.customer);
            if (customer) return customer;
        }
        const form: Record<string, string> = { "metadata[tenshi_user_id]": input.customer.id };
        if (input.customer.email) form.email = input.customer.email;
        const created = await this.request("POST", "/v1/customers", form, `${input.idempotencyKey}:customer`);
        const id = idOf(created);
        if (!id) throw new PaymentError("provider_unavailable", "Stripe did not answer the id of the new customer");
        return id;
    }

    /**
     * A SetupIntent with usage off_session (the method can be charged later without the customer), kept to cards: Apple Pay and
     * Google Pay are card methods at Stripe, so the Payment Element and the Express Checkout Element offer them too. Nothing is charged.
     * https://docs.stripe.com/api/setup_intents/create (read on 2026-12-12)
     */
    async startSetup(input: SetupStartInput): Promise<SetupStartResult> {
        const customer = await this.customerFor(input);
        const intent = await this.request("POST", "/v1/setup_intents", {
            customer, usage: "off_session", [this.cardOnlyField()]: "card",
            "metadata[tenshi_payment_method_id]": String(input.methodId),
        }, input.idempotencyKey);
        if (typeof intent?.id !== "string" || typeof intent?.client_secret !== "string") {
            throw new PaymentError("provider_unavailable", "Stripe did not answer the SetupIntent as expected");
        }
        return {
            setupRef: intent.id, providerCustomerRef: customer,
            nextAction: { type: "embedded", provider: this.name, client_secret: intent.client_secret, publishable_key: String(this.settings.PUBLISHABLE_KEY ?? "") || null },
        };
    }

    /** Reads the SetupIntent with its PaymentMethod expanded: succeeded = saved; canceled = refused; anything else is still pending. */
    async confirmSetup(input: SetupConfirmInput): Promise<SetupConfirmResult> {
        if (!input.setupRef) return { status: "pending" };
        const intent = await this.request("GET", `/v1/setup_intents/${encodeURIComponent(input.setupRef)}?expand[]=payment_method`);
        const status = String(intent?.status ?? "");
        if (status === "canceled") return { status: "failed", reason: String(intent?.cancellation_reason ?? "setup_canceled").slice(0, 100) };
        if (status !== "succeeded") return { status: "pending" };
        const ref = idOf(intent.payment_method);
        const details = savedMethodOf(intent.payment_method);
        if (!ref || !details) return { status: "failed", reason: "not_a_card" };
        return { status: "saved", paymentMethodRef: ref, providerCustomerRef: idOf(intent.customer) ?? input.providerCustomerRef, details };
    }

    /**
     * Reads a saved card (GET /v1/payment_methods/:id): brand, last 4, expiry and wallet. null when Stripe does not have it or it is not a card.
     * https://docs.stripe.com/api/payment_methods/retrieve (read on 2026-12-12)
     */
    async describeSavedMethod(paymentMethodRef: string): Promise<SavedMethodDetails | null> {
        try {
            return savedMethodOf(await this.request("GET", `/v1/payment_methods/${encodeURIComponent(paymentMethodRef)}`));
        } catch (error) {
            if (isNotAtProvider(error)) return null;
            throw error;
        }
    }

    /** Detaches the method from its customer (POST /v1/payment_methods/:id/detach): Stripe cannot charge it again. One it does not have is a success. */
    async removePaymentMethod(paymentMethodRef: string): Promise<void> {
        try {
            await this.request("POST", `/v1/payment_methods/${encodeURIComponent(paymentMethodRef)}/detach`, {});
        } catch (error) {
            if (isNotAtProvider(error)) return;
            throw error;
        }
    }

    /** The method the subscription charges from its next invoice on (POST /v1/subscriptions/:id default_payment_method). */
    async setDefaultPaymentMethod(providerSubscriptionId: string, paymentMethodRef: string): Promise<void> {
        await this.request("POST", `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { default_payment_method: paymentMethodRef });
    }

    /**
     * Pays an open invoice with the backup method (POST /v1/invoices/:id/pay with payment_method and off_session). A clear refusal of
     * Stripe (a 402 card_declined) is "failed"; a lost answer goes up (the caller does not try again with the same key twice).
     * https://docs.stripe.com/api/invoices/pay (read on 2026-12-12)
     */
    async payInvoice(invoiceId: string, paymentMethodRef: string, idempotencyKey: string): Promise<{ status: "paid" | "failed"; reason: string | null }> {
        try {
            const invoice = await this.request("POST", `/v1/invoices/${encodeURIComponent(invoiceId)}/pay`,
                { payment_method: paymentMethodRef, off_session: "true" }, idempotencyKey);
            return String(invoice?.status) === "paid" ? { status: "paid", reason: null } : { status: "failed", reason: `invoice_${String(invoice?.status ?? "unknown").slice(0, 30)}` };
        } catch (error) {
            if (error instanceof PaymentError && error.code === "provider_error") return { status: "failed", reason: "card_declined" };
            throw error;
        }
    }

    /**
     * 2.1x. Registers a domain where the web shows Apple Pay and Google Pay (POST /v1/payment_method_domains): Stripe verifies it
     * and the wallets appear there. A domain it already has answers its registration again (it is the same).
     * https://docs.stripe.com/api/payment_method_domains/create (read on 2026-12-12)
     */
    async registerDomain(domain: string): Promise<{ id: string | null; applePay: string | null; googlePay: string | null }> {
        const answer = await this.request("POST", "/v1/payment_method_domains", { domain_name: domain, enabled: "true" }, `tenshi-domain:${domain}`);
        return {
            id: idOf(answer),
            applePay: typeof answer?.apple_pay?.status === "string" ? answer.apple_pay.status : null,
            googlePay: typeof answer?.google_pay?.status === "string" ? answer.google_pay.status : null,
        };
    }

    /**
     * Ends a subscription that Stripe renews (DELETE /v1/subscriptions/:id cancels it at once). One that is already over at Stripe
     * (the customer canceled it there, or an earlier try did) is a success: Stripe refuses to cancel it again, so it is read.
     */
    async cancelSubscription(providerSubscriptionId: string): Promise<void> {
        const path = `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
        try {
            await this.request("DELETE", path);
        } catch (error) {
            if (isNotAtProvider(error)) return;
            const current = await this.request("GET", path).catch(() => null);
            if (current && ["canceled", "incomplete_expired"].includes(String(current.status))) return;
            throw error;
        }
    }

    /**
     * A renewal whose webhook never came: the subscription and its last invoice are read and told as that webhook would have told them.
     * https://docs.stripe.com/api/subscriptions/retrieve (latest_invoice, expandable; read on 2026-12-10)
     */
    async subscriptionNews(providerSubscriptionId: string, since: Date): Promise<ProviderWebhookEvent[]> {
        const path = `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}?expand[]=latest_invoice`;
        const subscription = await this.request("GET", path).catch((error) => {
            if (isNotAtProvider(error)) return { id: providerSubscriptionId, status: "canceled" };
            throw error;
        });
        if (["canceled", "incomplete_expired"].includes(String(subscription.status))) {
            return [this.eventMeaning(`read:${providerSubscriptionId}:canceled`, "customer.subscription.deleted", { id: providerSubscriptionId })];
        }
        const invoice = subscription.latest_invoice;
        if (!invoice || typeof invoice !== "object" || Number(invoice.created ?? 0) * 1000 < since.getTime()) return [];
        const type = invoice.status === "paid" ? "invoice.paid" : Number(invoice.attempt_count ?? 0) > 0 ? "invoice.payment_failed" : null;
        const event = type ? this.eventMeaning(`read:${String(invoice.id)}:${String(invoice.status)}`, type, { ...invoice, subscription: providerSubscriptionId }) : null;
        return event && event.kind !== "ignored" ? [event] : [];
    }

    /**
     * Stripe's cancel at the end of the period (cancel_at_period_end=true): nothing more is charged and Stripe ends the subscription
     * when its period ends (for a free trial, when the trial ends), with customer.subscription.deleted.
     */
    async cancelSubscriptionAtPeriodEnd(providerSubscriptionId: string): Promise<void> {
        await this.request("POST", `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { cancel_at_period_end: "true" });
    }

    /** Undoes the cancel at the end of the period (cancel_at_period_end=false): Stripe charges again when the period ends. */
    async resumeSubscription(providerSubscriptionId: string): Promise<void> {
        await this.request("POST", `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { cancel_at_period_end: "false" });
    }

    /**
     * The company is suspended: Stripe stops charging WITHOUT ending the subscription. pause_collection[behavior]=void voids the invoices
     * made while it is paused (the customer is never charged for them).
     * https://docs.stripe.com/billing/subscriptions/pause-payment (read on 2026-12-07)
     */
    async pauseRecurring(providerSubscriptionId: string): Promise<void> {
        await this.request("POST", `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { "pause_collection[behavior]": "void" });
    }

    /**
     * The company is back: the pause is removed (pause_collection set to an empty value) and the next charge moves to [nextBillingAt], the
     * end of the period Tenshi calculated (the days of the suspension are given back). Stripe's way to move it: trial_end, which "updates the
     * billing_cycle_anchor to the trial_end value", with proration_behavior=none so no credit or charge is made now. A date that is not in
     * the future (the period already ended) only removes the pause.
     * https://docs.stripe.com/api/subscriptions/update (read on 2026-12-07)
     */
    async resumeRecurring(providerSubscriptionId: string, options: { nextBillingAt: Date | null }): Promise<ResumeRecurringResult> {
        const form: Record<string, string> = { pause_collection: "" };
        const at = options.nextBillingAt ? Math.floor(options.nextBillingAt.getTime() / 1000) : 0;
        if (at > Math.floor(this.now() / 1000) + 60) {
            form.trial_end = String(at);
            form.proration_behavior = "none";
        }
        await this.request("POST", `/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, form);
        return { outcome: "resumed" };
    }

    /**
     * Phase 2.1n, a change of plan of a subscription Stripe renews. Without it Stripe would go on charging the OLD price at the end of the
     * period (more than the customer chose after a downgrade, less after an upgrade).
     *   Same interval: the item is re-priced in place, POST /v1/subscriptions/:id { items[0][id], items[0][price], items[0][quantity],
     *     proration_behavior=none }. A change of seats (2.1r) is the same call with another quantity: Stripe would prorate it too.
     *     "If you don't want to prorate, set the proration_behavior option to none": nothing is charged or credited now (Tenshi charges the
     *     difference of an upgrade itself; a downgrade starts at the end of the period) and the next invoice is the new price. With the same
     *     interval the billing date does not move. No approval of the customer is needed.
     *   A change applied now starts a new period in Tenshi, already charged: the next charge moves to its end with trial_end (the same
     *     way as resumeRecurring), or Stripe would charge again on its old date for days Tenshi charged.
     *   Another interval (monthly to yearly, or the other way), a price with no Stripe price, or a subscription without its item: Stripe
     *     would reset the billing date and charge the whole new price at once, even with proration_behavior=none, so the subscription is
     *     ENDED at Stripe and Tenshi renews by hand at the new price (never charged twice for the same days).
     * https://docs.stripe.com/billing/subscriptions/change-price and https://docs.stripe.com/api/subscriptions/update (read on 2026-12-07; the quantity on 2026-12-09)
     */
    async changeRecurringPlan(input: ChangeRecurringInput): Promise<ChangeRecurringResult> {
        const path = `/v1/subscriptions/${encodeURIComponent(input.providerSubscriptionId)}`;
        const ended = async (): Promise<ChangeRecurringResult> => {
            await this.cancelSubscription(input.providerSubscriptionId);
            return { approvalUrl: null, ended: true };
        };
        if (!input.providerPlanId || !input.interval) return ended();
        const subscription = await this.request("GET", path);
        const item = Array.isArray(subscription?.items?.data) ? subscription.items.data[0] : null;
        const recurring = item?.price?.recurring ?? null;
        const sameInterval = recurring !== null
            && String(recurring.interval) === input.interval.unit
            && Math.max(1, Number(recurring.interval_count) || 1) === Math.max(1, input.interval.count);
        if (!item?.id || !sameInterval) return ended();
        const form: Record<string, string> = {};
        // Already on that price with those seats (a retry, or an undo that finds it unchanged): the item is left as it is
        if (item.price?.id !== input.providerPlanId || (Number(item.quantity) || 1) !== input.quantity) {
            Object.assign(form, { "items[0][id]": String(item.id), "items[0][price]": input.providerPlanId, "items[0][quantity]": String(input.quantity) });
        }
        const at = input.nextBillingAt ? Math.floor(input.nextBillingAt.getTime() / 1000) : 0;
        if (at > Math.floor(this.now() / 1000) + 60) form.trial_end = String(at);
        if (Object.keys(form).length === 0) return { approvalUrl: null, ended: false };
        await this.request("POST", path, { ...form, proration_behavior: "none" });
        return { approvalUrl: null, ended: false };
    }

    //*************************************** */
    //   Webhooks
    //*************************************** */

    async parseWebhook(request: WebhookRequest): Promise<ProviderWebhookEvent[]> {
        const tolerance = Number(this.settings.WEBHOOK_TOLERANCE_SECONDS);
        const problem = timestampedSignatureProblem({
            payload: request.rawBody,
            header: headerValue(request.headers, "stripe-signature"),
            secret: String(this.settings.WEBHOOK_SECRET ?? ""),
            toleranceSeconds: Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 300,
            nowSeconds: Math.floor(this.now() / 1000),
        });
        if (problem !== null) {
            throw new PaymentError("invalid_signature", `The Stripe webhook was refused: ${problem}`);
        }
        const event = parseJsonBody(request.rawBody, "Stripe");
        const eventId = String(event.id ?? "");
        if (eventId === "") {
            throw new PaymentError("invalid_request", "The Stripe webhook has no event id");
        }
        const object = event.data?.object ?? {};
        const meaning = this.eventMeaning(eventId, String(event.type ?? ""), object);
        // The webhook carries ids, not the card: the brand and last 4 digits are read once, when the payment is paid
        if (meaning.kind === "payment" && meaning.status === "succeeded") {
            if (String(event.type ?? "").startsWith("checkout.session.")) {
                const session = await this.readSession(meaning.providerPaymentId ?? null);
                const method = session ? this.sessionMethod(session) : null;
                const saved = session ? this.sessionSaved(session) : null;
                if (method) meaning.paymentMethod = method;
                // 2.1x: the card the subscription charges from now on, as a saved method
                if (saved) meaning.savedMethod = saved;
            } else {
                const intent = await this.readIntent(meaning.providerPaymentId ?? null);
                const method = cardSummaryOf(intent?.payment_method);
                if (method) meaning.paymentMethod = method;
                // 2.1x: a card the payment kept for later charges (setup_future_usage; Tenshi does not ask it, a project may)
                const saved = intent?.setup_future_usage ? savedAtStripeOf(intent.payment_method, intent.customer) : null;
                if (saved) meaning.savedMethod = saved;
            }
        }
        // 2.1x: the card a renewal was charged to (the PaymentIntent of the invoice), as a saved method. An invoice that does not name its
        // PaymentIntent (newer API versions list it in invoice.payments) is read from there; one that names none is left alone
        if (meaning.kind === "subscription_renewed") {
            const intentId = idOf(object.payment_intent) ?? idOf(object.payments?.data?.[0]?.payment?.payment_intent);
            const intent = intentId ? await this.readIntent(intentId) : null;
            const saved = intent ? savedAtStripeOf(intent.payment_method, intent.customer ?? object.customer) : null;
            if (saved) meaning.savedMethod = saved;
        }
        return [meaning];
    }

    /** What one Stripe event means for Tenshi. */
    private eventMeaning(eventId: string, type: string, object: any): ProviderWebhookEvent {
        const base: ProviderWebhookEvent = { eventId, type, kind: "ignored" };
        const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;

        if (INTENT_EVENTS[type]) {
            return {
                ...base, kind: "payment", status: INTENT_EVENTS[type], providerPaymentId: idOf(object.id),
                reference: object.metadata?.tenshi_reference ?? null,
                amount: minorOrNull(object.amount_received) || minorOrNull(object.amount), currency,
                failureReason: type === "payment_intent.payment_failed" ? (object.last_payment_error?.code ?? "payment_failed") : null,
                // A declined card inside an open Checkout (or the Payment Element): the same page takes another one. What ends that payment is
                // checkout.session.expired or checkout.session.async_payment_failed
                ...(type === "payment_intent.payment_failed" ? { mayRetry: true } : {}),
            };
        }
        if (type.startsWith("checkout.session.")) {
            return this.sessionEvent(base, type, object, currency);
        }
        if (type === "charge.refunded") {
            // Tenshi registers its own refunds; this event only reports what Stripe has refunded in total
            return { ...base, kind: "refund", providerPaymentId: idOf(object.payment_intent), currency,
                     refundAmount: minorOrNull(object.amount_refunded) };
        }
        return this.subscriptionEvent(base, type, object, currency);
    }

    private sessionEvent(base: ProviderWebhookEvent, type: string, session: any, currency: string | null): ProviderWebhookEvent {
        const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
        const statusByType: Record<string, PaymentStatus> = {
            "checkout.session.completed": paid ? "succeeded" : "pending",
            "checkout.session.async_payment_succeeded": "succeeded",
            "checkout.session.async_payment_failed": "failed",
            "checkout.session.expired": "canceled",
        };
        const status = statusByType[type];
        if (!status) return base;
        return {
            ...base, kind: "payment", status, providerPaymentId: idOf(session.id),
            reference: session.client_reference_id ?? session.metadata?.tenshi_reference ?? null,
            amount: minorOrNull(session.amount_total), currency,
            providerSubscriptionId: idOf(session.subscription),
            failureReason: status === "failed" ? "async_payment_failed" : null,
        };
    }

    /** Renewals of the subscriptions Stripe renews by itself. The first invoice is the checkout itself. */
    private subscriptionEvent(base: ProviderWebhookEvent, type: string, object: any, currency: string | null): ProviderWebhookEvent {
        if (type === "customer.subscription.deleted") {
            return { ...base, kind: "subscription_canceled", providerSubscriptionId: idOf(object.id) };
        }
        // Newer API versions moved invoice.subscription to invoice.parent.subscription_details.subscription
        const subscriptionId = idOf(object.subscription) ?? idOf(object.parent?.subscription_details?.subscription);
        if (subscriptionId === null) return base;
        const charge = { providerSubscriptionId: subscriptionId, currency, chargeId: idOf(object.id), ...paidPeriodOf(object) };
        if (type === "invoice.paid" && object.billing_reason === "subscription_cycle") {
            return { ...base, kind: "subscription_renewed", status: "succeeded", ...charge, amount: minorOrNull(object.amount_paid) ?? minorOrNull(object.amount_due) };
        }
        if (type === "invoice.payment_failed") {
            return { ...base, kind: "subscription_failed", status: "failed", ...charge, amount: minorOrNull(object.amount_due),
                     failureReason: "invoice_payment_failed" };
        }
        return base;
    }
}

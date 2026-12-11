import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { isNotAtProvider, PaymentError } from "tenshi/payments/PaymentErrors";
import { callProvider, headerValue, parseJsonBody, PaymentFetch } from "tenshi/payments/PaymentHttp";
import { fromDecimalString, toDecimalString } from "tenshi/payments/Money";
import { IPaymentProvider, PaymentProviderOptions } from "tenshi/payments/providers/IPaymentProvider";
import {
    ChangeRecurringInput, ChangeRecurringResult, CreatePaymentInput, PaymentCapabilities, PaymentLookup, PaymentMethodSummary, PaymentStatus, ProviderPublicConfig, ResumeRecurringResult, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, WebhookRequest,
} from "tenshi/payments/PaymentTypes";

/*
    PayPal, with the Orders v2 REST API (https://developer.paypal.com/docs/api/orders/v2/) and plain fetch.

      1. createPayment: POST /v2/checkout/orders (intent CAPTURE) answers an approval link: the front end
         sends the customer there (next action "redirect").
      2. The customer approves at PayPal and comes back to PAYMENTS.RETURN_URL. The order is APPROVED but
         NOT paid yet: it must be captured.
      3. confirmPayment: POST /v2/checkout/orders/:id/capture takes the money. The service calls it when
         the front end confirms the return (POST /me/payments/:id/confirm) or when the webhook
         CHECKOUT.ORDER.APPROVED arrives (the event is marked needsConfirmation).
      4. The webhook PAYMENT.CAPTURE.COMPLETED confirms it (a capture is idempotent: capturing twice is refused).

    Authentication: OAuth 2 client credentials (CLIENT_ID / CLIENT_SECRET, POST /v1/oauth2/token); the
    access token is kept until a minute before it expires. Webhooks are verified by PayPal itself
    (POST /v1/notifications/verify-webhook-signature with WEBHOOK_ID), because its signature uses
    certificates: there is no shared secret to compare. MODE "sandbox" (default) or "live" picks the host.
    The webhook_event is posted back byte for byte, as PayPal requires (https://developer.paypal.com/api/rest/webhooks/rest/).
    The order uses payment_source.paypal.experience_context (the successor of application_context).

    PAYMENTS.PROVIDERS.PAYPAL.RENEWAL picks how a recurring price renews (read live; it only changes purchases that start afterwards):
      "manual" (default)  Orders v2 as above: one payment at a time, the customer pays each period (the notice of PLANS.RENEWAL_NOTICE_DAYS).
      "automatic"         a PayPal billing subscription of the plan in PROVIDER_PRICE_IDS.PAYPAL (POST /v1/billing/subscriptions), with or
                          without a free trial cycle. PayPal charges every period and tells us with webhooks. Read on 2026-12-06:
                          - Subscriptions API:  https://developer.paypal.com/docs/api/subscriptions/v1/ (the details of a subscription carry
                            billing_info: next_billing_time, last_payment, cycle_executions and failed_payments_count);
                          - webhook events:     https://developer.paypal.com/api/rest/webhooks/event-names/ (BILLING.SUBSCRIPTION.ACTIVATED /
                            CANCELLED / EXPIRED / PAYMENT.FAILED, and PAYMENT.SALE.COMPLETED "a payment is made on a subscription").
                          TRAP: without a trial, the first PAYMENT.SALE.COMPLETED arrives right when the subscription is activated, and that
                          payment is already the one Tenshi applied when the customer came back (it started the period). It must not
                          renew the period a second time: SubscriptionService.applyProviderSubscriptionEvent ignores a sale that arrives
                          in the first half of the period it opened (a real renewal arrives at its end, a trial's first charge too).
                          A per-seat price (2.1r) sends its seats as "quantity" (a text) of the subscription: PayPal charges the price of
                          its plan x quantity every period. The plan must be made with quantity_supported true (false is PayPal's
                          default), so it is checked before the customer is sent to approve anything. Read on 2026-12-09:
                          https://developer.paypal.com/docs/api/subscriptions/v1/ (subscription_request_post quantity, plan quantity_supported)
                          and https://developer.paypal.com/docs/subscriptions/customize/change-quantity/ (revising it needs the buyer's
                          consent and never prorates: a change of seats ends the PayPal subscription, see changeRecurringPlan).
*/

/** The webhooks of the captures and the status each one means. */
const CAPTURE_EVENTS: Record<string, PaymentStatus> = {
    "PAYMENT.CAPTURE.COMPLETED": "succeeded",
    "PAYMENT.CAPTURE.PENDING": "pending",
    "PAYMENT.CAPTURE.DENIED": "failed",
    "PAYMENT.CAPTURE.DECLINED": "failed",
};

/** The headers PayPal signs a webhook with (all of them are needed to verify it). */
const SIGNATURE_HEADERS = ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"];

/**
 * What the customer paid with, from the payment_source of an order (or of a subscription's subscriber): a card says its brand and last 4
 * digits (payment_source.card.brand / last_digits); the PayPal wallet has no card, so it is { type "wallet", brand "paypal", last4 null }.
 * https://developer.paypal.com/docs/api/orders/v2/ (payment_source, read on 2026-12-07)
 */
export function methodOfPayPalSource(source: any): PaymentMethodSummary | null {
    if (!source || typeof source !== "object") return null;
    const card = source.card;
    if (card && typeof card === "object") {
        const digits = String(card.last_digits ?? "").replace(/\D/g, "").slice(-4);
        if (!/^\d{4}$/.test(digits)) return null;
        return { brand: typeof card.brand === "string" && card.brand !== "" ? card.brand.toLowerCase().slice(0, 30) : null, last4: digits, type: "card" };
    }
    if (source.paypal && typeof source.paypal === "object") return { brand: "paypal", last4: null, type: "wallet" };
    return null;
}

/** Days a PayPal billing cycle lasts, or null when it cannot be told exactly (a month or a year has no fixed number of days). */
function cycleDays(cycle: any): number | null {
    const count = Number(cycle?.frequency?.interval_count);
    const times = cycle?.total_cycles === undefined ? 1 : Number(cycle.total_cycles);
    if (!Number.isFinite(count) || !Number.isFinite(times) || count <= 0 || times <= 0) return null;
    const unit = String(cycle?.frequency?.interval_unit ?? "");
    if (unit === "DAY") return count * times;
    if (unit === "WEEK") return 7 * count * times;
    if (unit === "MONTH" && count * times === 1) return 30;
    return null;
}

/** Minor units of a PayPal amount { value: "7.00", currency_code: "USD" }, or null. */
function amountOf(amount: any): number | null {
    if (!amount || typeof amount.value !== "string" || typeof amount.currency_code !== "string") return null;
    try {
        return fromDecimalString(amount.value, amount.currency_code);
    } catch {
        return null;
    }
}

export class PayPalProvider implements IPaymentProvider {
    readonly name = "paypal";
    private readonly apiUrl: string;
    private readonly timeoutMs: number;
    private readonly fetchImpl: PaymentFetch;
    private readonly now: () => number;
    private token: { value: string; expiresAt: number } | null = null;

    constructor(private readonly settings: PaymentProviderConfig, options: PaymentProviderOptions) {
        const host = String(settings.MODE ?? "").toLowerCase() === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
        this.apiUrl = String(settings.API_URL || host).replace(/\/+$/, "");
        this.timeoutMs = options.timeoutMs;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.now = options.now ?? Date.now;
    }

    /** PAYMENTS.PROVIDERS.PAYPAL.RENEWAL: "automatic" = PayPal charges each period with its subscription; "manual" (default) = one order per payment. */
    private renewsAutomatically(): boolean {
        return String(this.settings.RENEWAL ?? "manual").trim().toLowerCase() === "automatic";
    }

    /**
     * RENEWAL "manual": Orders v2, the customer pays each period (a notice reminds them). "automatic": a PayPal subscription charges
     * every period by itself (subscriptions). Only "automatic" holds the payment method of a free trial (setupPaymentMethod): PayPal
     * holds it with a subscription that has a trial cycle, and that subscription charges by itself when the trial ends, which is
     * what "manual" promises not to do. With "manual" a trial that asks for the card at the start needs another provider.
     */
    capabilities(): PaymentCapabilities {
        const automatic = this.renewsAutomatically();
        return { flows: ["redirect"], refunds: true, partialRefunds: true, subscriptions: automatic, recurringCharges: false, setupPaymentMethod: automatic,
                 webhooks: "verified_by_api" };
    }

    /** The client id is public by design (the PayPal JS SDK loads with it, https://developer.paypal.com/sdk/js/configuration/). null when it is not set. */
    publicConfig(): ProviderPublicConfig | null {
        const clientId = String(this.settings.CLIENT_ID ?? "").trim();
        return clientId === "" ? null : { client_id: clientId };
    }

    //*************************************** */
    //   HTTP
    //*************************************** */

    /** An access token of the app (client credentials), reused until a minute before it expires. */
    private async accessToken(): Promise<string> {
        if (this.token !== null && this.token.expiresAt > this.now()) {
            return this.token.value;
        }
        const basic = Buffer.from(`${String(this.settings.CLIENT_ID ?? "")}:${String(this.settings.CLIENT_SECRET ?? "")}`).toString("base64");
        const answer = await callProvider(`${this.apiUrl}/v1/oauth2/token`, {
            method: "POST", headers: { Authorization: `Basic ${basic}` }, form: { grant_type: "client_credentials" },
            timeoutMs: this.timeoutMs, provider: "PayPal",
        }, this.fetchImpl);
        if (typeof answer.access_token !== "string" || answer.access_token === "") {
            throw new PaymentError("provider_error", "PayPal answered no access token: check CLIENT_ID and CLIENT_SECRET");
        }
        const seconds = Number(answer.expires_in) > 0 ? Number(answer.expires_in) : 300;
        this.token = { value: answer.access_token, expiresAt: this.now() + Math.max(0, seconds - 60) * 1000 };
        return this.token.value;
    }

    /** A call to the REST API with the access token (and PayPal-Request-Id, PayPal's idempotency key). */
    private async request(method: "GET" | "POST", path: string, json?: unknown, requestId?: string, rawJson?: string): Promise<any> {
        const headers: Record<string, string> = { Authorization: `Bearer ${await this.accessToken()}` };
        if (requestId) headers["PayPal-Request-Id"] = requestId;
        return callProvider(`${this.apiUrl}${path}`, { method, headers, json, rawJson, timeoutMs: this.timeoutMs, provider: "PayPal" }, this.fetchImpl);
    }

    //*************************************** */
    //   Start, read, capture
    //*************************************** */

    async createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult> {
        if (input.flow !== "redirect") {
            throw new PaymentError("flow_not_supported", `PayPal offers only the redirect flow (its approval page), not ${input.flow}`);
        }
        if (input.setup) return this.createTrialSubscription(input);
        if (input.recurring && this.renewsAutomatically()) {
            // RENEWAL "automatic": a recurring price is bought with a PayPal subscription, which charges every period by itself
            const planId = input.subscription?.providerPriceId ?? null;
            if (!planId) {
                throw new PaymentError("invalid_request",
                    "PAYMENTS.PROVIDERS.PAYPAL.RENEWAL is \"automatic\": this price needs PROVIDER_PRICE_IDS.PAYPAL (the id of the PayPal plan, P-...), or use RENEWAL \"manual\"");
            }
            return this.createTrialSubscription(input, planId);
        }
        const order = await this.request("POST", "/v2/checkout/orders", {
            intent: "CAPTURE",
            purchase_units: [{
                reference_id: input.reference,
                custom_id: input.reference,
                invoice_id: input.reference,
                description: input.description.slice(0, 127),
                amount: { currency_code: input.currency, value: toDecimalString(input.amount, input.currency) },
            }],
            payment_source: {
                paypal: {
                    experience_context: {
                        return_url: input.returnUrl,
                        cancel_url: input.cancelUrl,
                        brand_name: String(this.settings.BRAND_NAME ?? "").slice(0, 127) || undefined,
                        user_action: "PAY_NOW",
                        shipping_preference: "NO_SHIPPING",
                    },
                },
            },
        }, input.idempotencyKey);
        const approve = (Array.isArray(order.links) ? order.links : [])
            .find((link: any) => link?.rel === "payer-action" || link?.rel === "approve");
        if (!approve || typeof approve.href !== "string") {
            throw new PaymentError("provider_error", "PayPal created the order without an approval link");
        }
        return { providerPaymentId: String(order.id), status: "pending",
                 nextAction: { type: "redirect", url: approve.href, provider: this.name, order_id: String(order.id), subscription_id: null } };
    }

    /**
     * A free trial that asks for the payment method first (PLANS.TRIAL_PAYMENT_METHOD "start"): a PayPal billing subscription
     * of the plan the owner made in PayPal with a trial cycle (PROVIDER_PRICE_IDS.PAYPAL is its plan id, "P-..."). The customer
     * approves it on PayPal; nothing is charged until the trial cycle ends, then PayPal charges every period by itself.
     */
    private async createTrialSubscription(input: CreatePaymentInput, givenPlanId: string | null = null): Promise<ProviderPaymentResult> {
        const planId = givenPlanId ?? input.setup?.providerPriceId ?? null;
        if (!planId) {
            throw new PaymentError("invalid_request", "PayPal saves the payment method of a free trial through a billing plan: the price needs PROVIDER_PRICE_IDS.PAYPAL (the plan id, P-...)");
        }
        // The trial cycle of the plan must be the trial_days of the price: otherwise PayPal charges on another date than the one Tenshi promised
        const wantedTrialDays = input.setup ? input.setup.trialDays : (input.subscription?.trialDays ?? 0);
        const plan = await this.request("GET", `/v1/billing/plans/${encodeURIComponent(planId)}`);
        const problem = this.trialProblemOf(plan, planId, wantedTrialDays);
        if (problem !== null) throw new PaymentError("plan_trial_mismatch", problem);
        const quantity = (input.setup ?? input.subscription)?.quantity ?? null;
        const seatProblem = quantity === null ? null : this.seatProblemOf(plan, planId);
        if (seatProblem !== null) throw new PaymentError("invalid_request", seatProblem);
        // application_context is marked DEPRECATED in the create-subscription schema of PayPal (read on 2026-12-07,
        // https://developer.paypal.com/docs/api/subscriptions/v1/schema.json): the experience of the buyer goes in the payment source of
        // the subscriber, the same experience_context the orders already use
        const subscription = await this.request("POST", "/v1/billing/subscriptions", {
            plan_id: planId,
            ...(quantity !== null ? { quantity: String(quantity) } : {}),
            custom_id: input.reference,
            subscriber: {
                payment_source: {
                    paypal: {
                        experience_context: {
                            brand_name: String(this.settings.BRAND_NAME ?? "").slice(0, 127) || undefined,
                            return_url: input.returnUrl, cancel_url: input.cancelUrl, user_action: "SUBSCRIBE_NOW", shipping_preference: "NO_SHIPPING",
                        },
                    },
                },
            },
        }, input.idempotencyKey);
        const approve = (Array.isArray(subscription.links) ? subscription.links : []).find((link: any) => link?.rel === "approve");
        if (!approve || typeof approve.href !== "string") {
            throw new PaymentError("provider_error", "PayPal created the subscription without an approval link");
        }
        return { providerPaymentId: String(subscription.id), status: "pending",
                 nextAction: { type: "redirect", url: approve.href, provider: this.name, order_id: null, subscription_id: String(subscription.id) } };
    }

    /**
     * Compares the plan of PayPal (GET /v1/billing/plans/:id, billing_cycles with tenure_type TRIAL and REGULAR) with the days of the
     * trial of the Tenshi price. null = it matches; a text = what differs (the plan must be ACTIVE, and its trial cycle as long as the price says).
     * [perSeat]: the plan must take a quantity too (the seats of the price).
     * https://developer.paypal.com/docs/api/subscriptions/v1/#plans_get (read on 2026-12-07)
     */
    async trialCycleProblem(providerPlanId: string, trialDays: number, perSeat: boolean = false): Promise<string | null> {
        const plan = await this.request("GET", `/v1/billing/plans/${encodeURIComponent(providerPlanId)}`);
        return this.trialProblemOf(plan, providerPlanId, trialDays) ?? (perSeat ? this.seatProblemOf(plan, providerPlanId) : null);
    }

    /** 2.1r: why a per-seat price cannot use [plan] (PayPal only takes a quantity when the plan was made with quantity_supported), or null. */
    private seatProblemOf(plan: any, providerPlanId: string): string | null {
        return plan?.quantity_supported === true ? null
            : `The price is per seat but the PayPal plan ${providerPlanId} does not take a quantity: make it with quantity_supported true`;
    }

    /** The same check on a plan that was already read. */
    private trialProblemOf(plan: any, providerPlanId: string, trialDays: number): string | null {
        if (String(plan?.status ?? "") !== "ACTIVE") {
            return `The PayPal plan ${providerPlanId} is not ACTIVE (it is ${String(plan?.status ?? "unknown")}): activate it in PayPal`;
        }
        const cycles: any[] = Array.isArray(plan?.billing_cycles) ? plan.billing_cycles : [];
        const trials = cycles.filter(cycle => String(cycle?.tenure_type) === "TRIAL");
        if (trialDays <= 0) {
            return trials.length === 0 ? null : `The PayPal plan ${providerPlanId} has a free trial cycle but the price has trial_days 0: remove the cycle or set trial_days`;
        }
        if (trials.length !== 1) {
            return `The price has trial_days ${trialDays} but the PayPal plan ${providerPlanId} has ${trials.length} trial cycles (it needs exactly one)`;
        }
        const days = cycleDays(trials[0]);
        if (days === null || days !== trialDays) {
            return `The trial cycle of the PayPal plan ${providerPlanId} (${days === null ? "not a whole number of days" : `${days} days`}) is not the trial_days of the price (${trialDays})`;
        }
        return null;
    }

    /**
     * Phase 2.1n, a suspended company: POST /v1/billing/subscriptions/:id/suspend { reason } stops the charges and keeps the subscription
     * (it answers 204). https://developer.paypal.com/docs/api/subscriptions/v1/ (read on 2026-12-07)
     */
    async pauseRecurring(providerSubscriptionId: string): Promise<void> {
        await this.request("POST", `/v1/billing/subscriptions/${encodeURIComponent(providerSubscriptionId)}/suspend`, { reason: "Company suspended" });
    }

    /**
     * Phase 2.1n, a reactivated company. PayPal's activate has only a reason and no way to move the next billing date (the spec of
     * activate and revise, read on 2026-12-07, has no date field), so activating it could charge on the old date, for days the customer
     * did not have because Tenshi gave them back. The safest choice: the subscription is ENDED at PayPal and Tenshi renews by hand from
     * now on (the notice to pay the next period). Nothing can be charged by PayPal, and nobody pays for days they did not have.
     */
    async resumeRecurring(providerSubscriptionId: string, _options: { nextBillingAt: Date | null }): Promise<ResumeRecurringResult> {
        await this.cancelSubscription(providerSubscriptionId);
        return { outcome: "ended" };
    }

    /**
     * Phase 2.1n, a change of plan (and 2.1r, of seats): the PayPal subscription is ENDED and Tenshi renews by hand at the new price (the notice to pay each
     * period). Why not PayPal's revise (POST /v1/billing/subscriptions/:id/revise { plan_id, quantity }): it "requires the buyer's consent" at an
     * approve link, and a buyer who never approves keeps the OLD plan, so PayPal would charge the old price (more than the customer chose
     * after a downgrade). It also cannot charge the difference of an upgrade or move a date. Ending it can never charge a wrong amount.
     * https://developer.paypal.com/docs/api/subscriptions/v1/ (read on 2026-12-07)
     */
    async changeRecurringPlan(input: ChangeRecurringInput): Promise<ChangeRecurringResult> {
        await this.cancelSubscription(input.providerSubscriptionId);
        return { approvalUrl: null, ended: true };
    }

    /** A PayPal subscription id starts with "I-" (an order id does not). */
    private isSubscription(providerPaymentId: string): boolean {
        return String(providerPaymentId).startsWith("I-");
    }

    /** ACTIVE (a trial counts) is saved; ended ones are canceled; the rest waits for the customer. */
    private subscriptionState(subscription: any): ProviderPaymentState {
        const status = String(subscription?.status ?? "");
        const state: ProviderPaymentState = { status: "pending", amount: null, currency: null, providerSubscriptionId: subscription?.id ? String(subscription.id) : null };
        if (status === "ACTIVE") state.status = "succeeded";
        else if (status === "CANCELLED" || status === "EXPIRED" || status === "SUSPENDED") state.status = "canceled";
        // The subscriber says how it pays: a card (brand, last digits) or its PayPal account
        const subscriber = subscription?.subscriber ?? {};
        const method = methodOfPayPalSource(subscriber.payment_source) ?? (subscriber.payer_id || subscriber.email_address ? { brand: "paypal", last4: null, type: "wallet" as const } : null);
        if (method) state.paymentMethod = method;
        return state;
    }

    /**
     * Ends a subscription PayPal renews (cancelling it keeps nothing charged from then on). One that is already over at PayPal
     * (the customer canceled it there, or an earlier try did) is a success: PayPal refuses to cancel it again, so it is read.
     */
    async cancelSubscription(providerSubscriptionId: string): Promise<void> {
        const path = `/v1/billing/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
        try {
            await this.request("POST", `${path}/cancel`, { reason: "Canceled by the customer" });
        } catch (error) {
            if (isNotAtProvider(error)) return;
            const current = await this.request("GET", path).catch(() => null);
            if (current && ["CANCELLED", "EXPIRED"].includes(String(current.status))) return;
            throw error;
        }
    }

    /**
     * A renewal whose webhook never came: its charges since then, told as PAYMENT.SALE.COMPLETED tells them (the id of a transaction is the id
     * of its sale), or that the subscription ended or failed to be charged.
     * GET /v1/billing/subscriptions/:id and /transactions, https://developer.paypal.com/docs/api/subscriptions/v1/ (read on 2026-12-10)
     */
    async subscriptionNews(providerSubscriptionId: string, since: Date): Promise<ProviderWebhookEvent[]> {
        const path = `/v1/billing/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
        const subscription = await this.request("GET", path).catch((error) => {
            if (isNotAtProvider(error)) return { id: providerSubscriptionId, status: "CANCELLED" };
            throw error;
        });
        const news: ProviderWebhookEvent[] = [];
        if (subscription.status === "ACTIVE" || subscription.status === "SUSPENDED") {
            const range = `start_time=${encodeURIComponent(since.toISOString())}&end_time=${encodeURIComponent(new Date(this.now()).toISOString())}`;
            const answer = await this.request("GET", `${path}/transactions?${range}`);
            for (const item of Array.isArray(answer.transactions) ? answer.transactions : []) {
                if (String(item?.status) !== "COMPLETED" || !item.id) continue;
                const paid = item.amount_with_breakdown?.gross_amount;
                news.push(this.eventMeaning(`read:${String(item.id)}`, "PAYMENT.SALE.COMPLETED",
                    { id: item.id, billing_agreement_id: providerSubscriptionId, amount: { total: paid?.value, currency: paid?.currency_code } }));
            }
        } else if (subscription.status === "CANCELLED" || subscription.status === "EXPIRED") {
            news.push(this.eventMeaning(`read:${providerSubscriptionId}:ended`, "BILLING.SUBSCRIPTION.CANCELLED", { id: providerSubscriptionId }));
        }
        if (news.length === 0 && Number(subscription.billing_info?.failed_payments_count ?? 0) > 0) {
            news.push(this.eventMeaning(`read:${providerSubscriptionId}:failed:${this.now()}`, "BILLING.SUBSCRIPTION.PAYMENT.FAILED", { id: providerSubscriptionId }));
        }
        return news;
    }

    async retrievePayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        if (this.isSubscription(providerPaymentId)) {
            return this.subscriptionState(await this.request("GET", `/v1/billing/subscriptions/${encodeURIComponent(providerPaymentId)}`));
        }
        const order = await this.request("GET", `/v2/checkout/orders/${encodeURIComponent(providerPaymentId)}`);
        return this.orderState(order);
    }

    /** The state of an order: COMPLETED is paid (unless its capture says otherwise), VOIDED canceled, the rest waits. */
    private orderState(order: any): ProviderPaymentState {
        const unit = order?.purchase_units?.[0] ?? {};
        const capture = unit?.payments?.captures?.[0] ?? null;
        const state: ProviderPaymentState = { status: "pending", amount: amountOf(capture?.amount ?? unit.amount),
                                              currency: (capture?.amount ?? unit.amount)?.currency_code ?? null };
        const method = methodOfPayPalSource(order?.payment_source);
        if (method) state.paymentMethod = method;
        if (order?.status === "VOIDED") {
            state.status = "canceled";
        } else if (order?.status === "COMPLETED") {
            const captureStatus = String(capture?.status ?? "COMPLETED");
            if (captureStatus === "COMPLETED") state.status = "succeeded";
            else if (captureStatus === "DECLINED" || captureStatus === "FAILED") {
                state.status = "failed";
                state.failureReason = `capture_${captureStatus.toLowerCase()}`;
            }
        }
        return state;
    }

    /**
     * Captures the approved order (takes the money). When the capture is refused because it was already
     * captured (a webhook and the front end confirmed at the same time), the order is read instead:
     * if it is paid, that is the answer; otherwise the original error is thrown.
     */
    async confirmPayment(providerPaymentId: string): Promise<ProviderPaymentState> {
        if (this.isSubscription(providerPaymentId)) return this.retrievePayment(providerPaymentId); // nothing to capture: it is read
        const id = encodeURIComponent(providerPaymentId);
        try {
            const order = await this.request("POST", `/v2/checkout/orders/${id}/capture`, {}, `capture-${providerPaymentId}`);
            return this.orderState(order);
        } catch (error) {
            const current = await this.retrievePayment(providerPaymentId).catch(() => null);
            if (current !== null && current.status !== "pending") return current;
            throw error;
        }
    }

    /** PayPal orders that are not captured expire by themselves: nothing to call. */
    async cancelPayment(providerPaymentId?: string): Promise<void> {
        // A subscription that was never approved is ended; an order has nothing to do at PayPal
        if (providerPaymentId && this.isSubscription(providerPaymentId)) await this.cancelSubscription(providerPaymentId);
    }

    /**
     * Refunds the capture of the order (PayPal refunds captures, not orders): the order is read to
     * find its capture. A full refund sends no amount (PayPal refunds what is left).
     */
    async refund(input: RefundInput): Promise<ProviderRefundResult> {
        const order = await this.request("GET", `/v2/checkout/orders/${encodeURIComponent(input.providerPaymentId)}`);
        const captureId = order?.purchase_units?.[0]?.payments?.captures?.[0]?.id;
        if (typeof captureId !== "string" || captureId === "") {
            throw new PaymentError("refund_not_supported", "This PayPal order has no capture to refund (it was never paid)");
        }
        const body: Record<string, unknown> = {};
        if (!input.full) body.amount = { value: toDecimalString(input.amount, input.currency), currency_code: input.currency };
        if (input.reason) body.note_to_payer = input.reason.slice(0, 255);
        const refund = await this.request("POST", `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, body, input.idempotencyKey);
        return this.refundResult(refund);
    }

    /** A PayPal refund object as the result of Tenshi. */
    private refundResult(refund: any): ProviderRefundResult {
        const status = String(refund.status);
        if (status === "COMPLETED") return { providerRefundId: String(refund.id), status: "succeeded" };
        if (status === "PENDING") return { providerRefundId: String(refund.id), status: "pending" };
        return { providerRefundId: refund.id ? String(refund.id) : null, status: "failed", failureReason: `refund_${status.toLowerCase()}` };
    }

    //*************************************** */
    //   Reconciliation
    //*************************************** */

    /**
     * A payment whose answer was lost. With its order id, the order is read. Without it, the order
     * was created (or not) but its approval link never left Tenshi: a PayPal order is only paid after
     * the buyer approves it on that link, so nobody can have paid it (not found is the truth).
     */
    async findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup> {
        if (!lookup.providerPaymentId) return { found: false };
        return { found: true, providerPaymentId: lookup.providerPaymentId, ...(await this.retrievePayment(lookup.providerPaymentId)) };
    }

    /**
     * A refund whose answer was lost: by its id, or by sending it again with the same PayPal-Request-Id
     * (PayPal keeps the request ids of the refunds for 45 days and answers the first refund instead
     * of making another). After 40 days that is no longer safe: it throws, the refund stays unknown
     * (its amount still reserved) and an admin checks it in the PayPal dashboard
     * (POST /payments/:id/refunds/:refundId/resolve).
     */
    async findRefund(lookup: RefundLookup): Promise<ProviderRefundLookup> {
        if (lookup.providerRefundId) {
            return { found: true, ...this.refundResult(await this.request("GET", `/v2/payments/refunds/${encodeURIComponent(lookup.providerRefundId)}`)) };
        }
        if (this.now() - lookup.requestedAt.getTime() > 40 * 86_400_000) {
            throw new PaymentError("provider_error", "PayPal keeps refund request ids for 45 days: check this refund in the PayPal dashboard and resolve it by hand");
        }
        return { found: true, ...(await this.refund({ ...lookup, providerPaymentId: lookup.providerPaymentId })) };
    }

    //*************************************** */
    //   Webhooks
    //*************************************** */

    /** Asks PayPal whether the webhook is authentic; then reads what it means. */
    async parseWebhook(request: WebhookRequest): Promise<ProviderWebhookEvent[]> {
        const headers = SIGNATURE_HEADERS.map(name => headerValue(request.headers, name));
        if (headers.some(value => value === "")) {
            throw new PaymentError("invalid_signature", "The PayPal webhook was refused: its signature headers are missing");
        }
        const event = parseJsonBody(request.rawBody, "PayPal");
        const [authAlgo, certUrl, transmissionId, transmissionSig, transmissionTime] = headers;
        // PayPal: "webhook_event must be posted back exactly as it was received". Re-serializing the parsed event can change
        // its bytes (spacing, escapes, number formats) and fail the check, so the raw text goes inside the body as it came
        const fields = JSON.stringify({
            auth_algo: authAlgo, cert_url: certUrl, transmission_id: transmissionId, transmission_sig: transmissionSig,
            transmission_time: transmissionTime, webhook_id: String(this.settings.WEBHOOK_ID ?? ""),
        });
        const verification = await this.request("POST", "/v1/notifications/verify-webhook-signature", undefined, undefined,
            `${fields.slice(0, -1)},"webhook_event":${request.rawBody.toString("utf8").trim()}}`);
        if (verification?.verification_status !== "SUCCESS") {
            throw new PaymentError("invalid_signature", "The PayPal webhook was refused: PayPal did not verify its signature");
        }
        const eventId = String(event.id ?? "");
        if (eventId === "") {
            throw new PaymentError("invalid_request", "The PayPal webhook has no event id");
        }
        return [this.eventMeaning(eventId, String(event.event_type ?? ""), event.resource ?? {})];
    }

    private eventMeaning(eventId: string, type: string, resource: any): ProviderWebhookEvent {
        const base: ProviderWebhookEvent = { eventId, type, kind: "ignored" };
        if (type === "BILLING.SUBSCRIPTION.ACTIVATED") {
            // The customer approved the plan (a trial cycle first): the payment method is saved
            const subscriber = resource.subscriber ?? {};
            const method = methodOfPayPalSource(subscriber.payment_source) ?? (subscriber.payer_id || subscriber.email_address ? { brand: "paypal", last4: null, type: "wallet" as const } : null);
            return { ...base, kind: "payment", status: "succeeded", providerPaymentId: resource.id ? String(resource.id) : null,
                     providerSubscriptionId: resource.id ? String(resource.id) : null, reference: resource.custom_id ?? null,
                     ...(method ? { paymentMethod: method } : {}) };
        }
        if (type === "BILLING.SUBSCRIPTION.CANCELLED" || type === "BILLING.SUBSCRIPTION.EXPIRED") {
            return { ...base, kind: "subscription_canceled", providerSubscriptionId: resource.id ? String(resource.id) : null };
        }
        if (type === "BILLING.SUBSCRIPTION.PAYMENT.FAILED") {
            return { ...base, kind: "subscription_failed", status: "failed", providerSubscriptionId: resource.id ? String(resource.id) : null,
                     failureReason: "subscription_payment_failed" };
        }
        if (type === "PAYMENT.SALE.COMPLETED" && resource.billing_agreement_id) {
            // A charge of a PayPal subscription (the first one after the trial, and every period)
            return { ...base, kind: "subscription_renewed", status: "succeeded", mayBeOpeningCharge: true, providerSubscriptionId: String(resource.billing_agreement_id),
                     chargeId: resource.id ? String(resource.id) : null,
                     amount: amountOf({ value: resource.amount?.total, currency_code: resource.amount?.currency }), currency: resource.amount?.currency ?? null };
        }
        if (type === "CHECKOUT.ORDER.APPROVED") {
            // Approved is not paid: the service confirms it, which captures the order
            const unit = resource.purchase_units?.[0] ?? {};
            return { ...base, kind: "payment", status: "pending", needsConfirmation: true, providerPaymentId: resource.id ? String(resource.id) : null,
                     reference: unit.reference_id ?? unit.custom_id ?? null };
        }
        if (CAPTURE_EVENTS[type]) {
            const status = CAPTURE_EVENTS[type];
            return {
                ...base, kind: "payment", status, providerPaymentId: resource.supplementary_data?.related_ids?.order_id ?? null,
                reference: resource.custom_id ?? resource.invoice_id ?? null, amount: amountOf(resource.amount),
                currency: resource.amount?.currency_code ?? null, failureReason: status === "failed" ? `capture_${type.split(".").pop()!.toLowerCase()}` : null,
            };
        }
        if (type === "PAYMENT.CAPTURE.REFUNDED") {
            // Tenshi registers its own refunds: this one only reports it
            return { ...base, kind: "refund", reference: resource.custom_id ?? resource.invoice_id ?? null,
                     // What was refunded of the capture to date: resource.amount is only this refund
                     refundAmount: amountOf(resource.seller_payable_breakdown?.total_refunded_amount ?? resource.amount), currency: resource.amount?.currency_code ?? null,
                     providerRefundId: resource.id ? String(resource.id) : null };
        }
        return base;
    }
}

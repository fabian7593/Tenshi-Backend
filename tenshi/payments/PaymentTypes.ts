/*
    The words every part of the payments speaks (providers, service, routes, front end).

    Four flows, one answer: whatever the flow, starting a payment answers a "next action" that tells the
    front end what to do, so it handles every provider with the same code:

        { type: "none" }                                         nothing: it is already paid (or failed)
        { type: "authenticate", provider, client_secret, url }   3-D Secure: let the provider's library finish it
        { type: "redirect", url }                                send the customer to the hosted checkout
        { type: "embedded", provider, client_secret?, iframe_url?, publishable_key?, sdk_token? }
                                                                 show the provider's iframe / widget
        { type: "manual_instructions", method, reference, amount, currency, amount_display, instructions, upload_url }
                                                                 show how to pay by SINPE Movil or transfer
*/

export type PaymentFlow = "direct" | "redirect" | "embedded" | "manual";
export const PAYMENT_FLOWS: ReadonlyArray<PaymentFlow> = Object.freeze(["direct", "redirect", "embedded", "manual"]);

/**
 * "unknown" ("por conciliar"): the provider gave no clear answer when the payment started
 * (timeout, network, 5xx). It may have charged it: the reconciliation job asks the provider
 * (IPaymentProvider.findPayment) and moves it to what the provider says.
 */
export type PaymentStatus = "pending" | "requires_action" | "unknown" | "succeeded" | "failed" | "canceled" | "partially_refunded" | "refunded";

/**
 * subscription  a plan bought (or bought again)
 * renewal       the next period of a subscription
 * change: a change to a more expensive plan, charged now with the prorated credit (SubscriptionChanges)
 * trial_setup   amount 0: saves a payment method and starts a free trial that asks for the card at the start (PLANS.TRIAL_PAYMENT_METHOD)
 * credit_pack: a pack of AI credits (module credits, see tenshi/payments/PaymentPurposes.ts)
 * one_time      anything else
 */
export type PaymentPurpose = "subscription" | "renewal" | "change" | "credit_pack" | "credit_overage" | "one_time" | "trial_setup";

/** The states of a refund. "unknown": no clear answer of the provider; it still counts as pending. */
export type RefundStatus = "pending" | "succeeded" | "failed" | "unknown";

export type NextAction =
    | { type: "none" }
    | { type: "authenticate"; provider: string; client_secret: string | null; url: string | null }
    | { type: "redirect"; url: string; provider?: string; order_id?: string | null; subscription_id?: string | null }
    | { type: "embedded"; provider: string; client_secret?: string | null; iframe_url?: string | null; publishable_key?: string | null; sdk_token?: string | null; expires_in?: number | null }
    | { type: "manual_instructions"; method: string; reference: string; amount: number; currency: string; amount_display: string;
        instructions: Record<string, string>; upload_url: string };

/** What a provider can do (it declares it; the service refuses what it cannot). */
export interface PaymentCapabilities {
    flows: PaymentFlow[];
    refunds: boolean;
    partialRefunds: boolean;
    /** The provider renews subscriptions by itself (Stripe Checkout in subscription mode; PayPal with RENEWAL "automatic") */
    subscriptions: boolean;
    /** The backend can charge a saved payment method for a renewal (chargeRecurring) */
    recurringCharges: boolean;
    /**
     * A checkout can save a payment method WITHOUT charging it, for a free trial that asks for the card at the start
     * (PLANS.TRIAL_PAYMENT_METHOD = "start"). Fake: a token, or a redirect; Stripe: Checkout in subscription mode with a trial
     * period (needs the Stripe price id of the price); PayPal: a Billing Subscription whose plan has a trial cycle (needs the plan
     * id in provider_price_ids.PAYPAL; only with PAYPAL.RENEWAL "automatic"); Tilopay: the hosted page that saves the card (processTokenize).
     * Manual payments cannot.
     */
    setupPaymentMethod: boolean;
    /**
     * How its webhooks are trusted:
     *   "signed"            a signature checked with a shared secret (Stripe, Fake)
     *   "verified_by_api"   the provider's API confirms each event (PayPal)
     *   "confirm_by_api"    the event cannot be verified: it is only a hint, the payment is read again
     *                       from the provider's API before anything changes (Tilopay)
     *   "none"              no webhooks (manual payments)
     */
    webhooks: "signed" | "verified_by_api" | "confirm_by_api" | "none";
}

/** Who pays (never card data). */
export interface PaymentCustomer {
    id: string;
    email: string | null;
    firstName?: string | null;
    lastName?: string | null;
}

/** What the service asks a provider to start. The amount always comes from the server (a plan price). */
export interface CreatePaymentInput {
    /** Our id of the payment (payments.id) */
    paymentId: number;
    /** Our public reference ("PAY-7F3K9Q2M"): the order number at the provider */
    reference: string;
    /** Minor units (700 = 7.00) */
    amount: number;
    currency: string;
    flow: PaymentFlow;
    description: string;
    customer: PaymentCustomer;
    /** Where the hosted checkout sends the customer back (PAYMENTS.RETURN_URL with ?payment=<reference>) */
    returnUrl: string;
    cancelUrl: string;
    /**
     * Direct flow only: the token the provider's library made in the browser (Stripe "pm_...").
     * Never a card number: the backend never sees one (PCI DSS scope stays with the provider).
     */
    paymentMethodToken?: string | null;
    /** Manual flow only: "SINPE_MOVIL", "BANK_TRANSFER"... (PAYMENTS.PROVIDERS.MANUAL.METHODS) */
    manualMethod?: string | null;
    /** Sent to the provider so a repeated call never charges twice */
    idempotencyKey: string;
    /**
     * Set when the payment buys a plan that the provider should renew by itself. [quantity] (2.1r): the seats of a per-seat price, which the
     * provider multiplies by its own price every period; null when the price is not per seat.
     */
    subscription?: { planCode: string; providerPriceId: string | null; interval: "month" | "year"; trialDays?: number; quantity?: number | null } | null;
    /** true = a renewal charged without the customer (a saved method) */
    offSession?: boolean;
    /**
     * Set for a payment of purpose "trial_setup" (amount 0): save the payment method and charge nothing, because a free trial of
     * [trialDays] days starts. [providerPriceId] is the id of the price (Stripe) or of the plan with the trial cycle (PayPal) at the provider.
     * [quantity]: the seats the provider charges when the trial ends (null: the price is not per seat).
     */
    setup?: { trialDays: number; providerPriceId: string | null; quantity?: number | null } | null;
    /**
     * Set when the price bought renews (a monthly or yearly recurring price; purposes subscription and renewal). A provider that renews
     * by itself with its own subscription (PayPal "automatic") needs [subscription]: without it, it refuses with a clear error. A
     * provider that saves the card and lets Tenshi charge each period (Tilopay) saves it first.
     */
    recurring?: { interval: "month" | "year" } | null;
    metadata?: Record<string, string>;
}

/**
 * What the customer's browser brought back from a page that saved a payment method (Tilopay processTokenize: the query of the
 * redirect). It is the front end's word, never proof of payment: the charge that follows is the truth.
 */
export interface SetupReturnInput {
    paymentId: number;
    reference: string;
    /** Minor units to charge now with the saved method (0 = save it and charge nothing, the free trial) */
    amount: number;
    currency: string;
    customer: PaymentCustomer;
    /** The query parameters of the return (token, crd, code, brand, last-digits...) */
    params: Record<string, string>;
}

/** The card behind a saved payment method, for the receipts and the notices (never a number: the brand and the last 4 digits). */
export interface PaymentMethodSummary {
    /** "visa", "mastercard"... as the provider says it; "paypal" for the PayPal wallet */
    brand: string | null;
    /** null for a wallet (PayPal): it has no card digits */
    last4: string | null;
    /** "card" (default when absent) or "wallet" (the PayPal account of the customer: no card, no digits) */
    type?: "card" | "wallet";
}

/** 2.1x. The wallet a card was added from (Stripe: card.wallet.type), or null for a card typed by hand. */
export type CardWallet = "apple_pay" | "google_pay";

/** 2.1x. What a saved payment method is, as the provider told it (never a number: the brand, the last 4 digits and the expiry). */
export interface SavedMethodDetails {
    /** "wallet" when it was added from Apple Pay or Google Pay (the card inside still has its brand and last 4) */
    type: "card" | "wallet";
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
    wallet: CardWallet | null;
}

/** 2.1x. What a provider needs to start saving a payment method without charging it (POST /me/payment_methods). */
export interface SetupStartInput {
    /** The id of the row of payment_methods (pending until it is confirmed) */
    methodId: number;
    idempotencyKey: string;
    customer: PaymentCustomer;
    /** The customer at the provider this owner already has (Stripe cus_...), when Tenshi knows one */
    providerCustomerRef: string | null;
    /** The subscription the provider renews for this owner (Stripe sub_...): the new method must belong to its customer */
    providerSubscriptionId: string | null;
    /** Where the customer comes back from a page of the provider (the web, at /billing/payment-methods?added=<id>) */
    returnUrl: string;
}

/** 2.1x. The answer of startSetup: what the front end does next, and what to keep to read the method afterwards. */
export interface SetupStartResult {
    /** The id of the setup at the provider (Stripe seti_...); null when the return itself carries the method (Tilopay, the fake one) */
    setupRef: string | null;
    providerCustomerRef: string | null;
    nextAction: NextAction;
}

/** 2.1x. What confirmSetup reads: the setup it started and the query parameters of the return of the provider's page. */
export interface SetupConfirmInput {
    setupRef: string | null;
    providerCustomerRef: string | null;
    customer: PaymentCustomer;
    params: Record<string, string>;
}

/** 2.1x. The method was saved, is still being entered at the provider, or was refused (nothing is saved then). */
export type SetupConfirmResult =
    | { status: "saved"; paymentMethodRef: string; providerCustomerRef: string | null; details: SavedMethodDetails }
    | { status: "pending" }
    | { status: "failed"; reason: string };

/** What the front end needs from a provider to open its own widget (public by design at the provider: never a secret). */
export type ProviderPublicConfig = Record<string, string>;

/** What resumeRecurring did: the provider charges again ("resumed"), or its subscription was ended and Tenshi charges (or asks) from now on ("ended"). */
export interface ResumeRecurringResult {
    outcome: "resumed" | "ended";
}

/** The plan of a subscription the provider renews, to change (changeRecurringPlan). */
export interface ChangeRecurringInput {
    providerSubscriptionId: string;
    /** The plan (or price) of the new Tenshi price at the provider; null when the provider has none for it */
    providerPlanId: string | null;
    /** 2.1r: how many times the provider charges that price each period: the seats of a per-seat price, 1 for the others */
    quantity: number;
    /**
     * How often the new Tenshi price renews (null: unknown). Stripe re-prices in place only when it is the interval its subscription already
     * has: a new interval would move the billing date and charge the whole new price at once, on top of what Tenshi charged.
     */
    interval: { unit: "day" | "week" | "month" | "year"; count: number } | null;
    /**
     * "now": an upgrade that Tenshi charges itself (the provider must not charge the old price again); "next_cycle": a downgrade that starts
     * at the end of the period, or the undo of one (the price the subscription keeps).
     */
    when: "now" | "next_cycle";
    /**
     * "now" only: the end of the period Tenshi started with the change (a change applied now starts a new period today, and Tenshi charged
     * it). The provider moves its next charge there, so it never charges again for days Tenshi already charged. null: the date stays.
     */
    nextBillingAt: Date | null;
    returnUrl: string;
    cancelUrl: string;
}

/** What changeRecurringPlan did: the customer must approve at [approvalUrl] (null: nothing to approve); [ended] = the provider subscription was ended (Tenshi renews by hand). */
export interface ChangeRecurringResult {
    approvalUrl: string | null;
    ended: boolean;
}

/** What a provider answers when a payment starts (or is read again). */
export interface ProviderPaymentResult {
    /** Its id at the provider (null for manual payments) */
    providerPaymentId: string | null;
    status: PaymentStatus;
    nextAction: NextAction;
    failureReason?: string | null;
    /** A saved method for the renewals (only providers with recurringCharges) */
    paymentMethodRef?: string | null;
    /** The subscription at the provider (provider-managed renewals) */
    providerSubscriptionId?: string | null;
    /** The brand and last 4 digits of the card, when the provider says them */
    paymentMethod?: PaymentMethodSummary | null;
}

/**
 * 2.1x. A card the provider keeps to charge later, told with a payment (Stripe: the default_payment_method of the subscription a checkout
 * opened, or the card of the invoice it renewed with). It becomes a saved method of the owner: the principal only when there is none.
 */
export interface SavedAtProvider {
    /** Its id at the provider (Stripe pm_...) */
    ref: string;
    /** The customer it belongs to at the provider (Stripe cus_...), when told */
    customerRef: string | null;
    details: SavedMethodDetails;
}

/** The state of a payment as the provider reports it (retrievePayment, confirmPayment). */
export interface ProviderPaymentState {
    status: PaymentStatus;
    failureReason?: string | null;
    /** With "failed": only this try failed and the customer may still pay on the same page (another card). The payment stays open (PaymentStateMachine.ts) */
    mayRetry?: boolean;
    /** Minor units the provider says were paid (checked against ours when present) */
    amount?: number | null;
    currency?: string | null;
    providerSubscriptionId?: string | null;
    paymentMethodRef?: string | null;
    paymentMethod?: PaymentMethodSummary | null;
    /** 2.1x: the card the provider keeps for the subscription (see SavedAtProvider) */
    savedMethod?: SavedAtProvider | null;
}

export interface RefundInput {
    providerPaymentId: string;
    /** Minor units */
    amount: number;
    currency: string;
    /** Whether this refunds everything that is left */
    full: boolean;
    reason: string | null;
    idempotencyKey: string;
    /** Our reference (some providers refund by order number) */
    reference: string;
}

export interface ProviderRefundResult {
    providerRefundId: string | null;
    status: "pending" | "succeeded" | "failed";
    failureReason?: string | null;
}

/**
 * B1, the reconciliation of a payment that is "unknown": what Tenshi sent when it started it. The
 * provider looks it up by its id (when the first answer gave one) or by what it got from Tenshi:
 * the idempotency key ("payment:<id>") and our reference (metadata, order number).
 */
export interface PaymentLookup {
    providerPaymentId: string | null;
    reference: string;
    idempotencyKey: string;
    /** Minor units and currency of our payment */
    amount: number;
    currency: string;
    flow: PaymentFlow;
}

/** What the provider knows of it: not there (it never got it), or its state. */
export type ProviderPaymentLookup =
    | { found: false }
    | ({ found: true; providerPaymentId: string | null } & ProviderPaymentState);

/** B1, the reconciliation of a refund that is "unknown" (or "pending" for too long). */
export interface RefundLookup {
    /** The payment at the provider (what refund() got) */
    providerPaymentId: string;
    /** Its id at the provider, when the first answer gave one */
    providerRefundId: string | null;
    reference: string;
    /** The idempotency key sent with the refund ("refund:<id>") */
    idempotencyKey: string;
    amount: number;
    currency: string;
    full: boolean;
    reason: string | null;
    /** When Tenshi asked for it (some providers keep their idempotency keys for a limited time) */
    requestedAt: Date;
}

/** What the provider knows of a refund: not there (it never got it), or its state. */
export type ProviderRefundLookup =
    | { found: false }
    | ({ found: true } & ProviderRefundResult);

/** The raw webhook request as it arrived (the body untouched: signatures are over the exact bytes). */
export interface WebhookRequest {
    rawBody: Buffer;
    /** Header names in lower case */
    headers: Record<string, string | string[] | undefined>;
}

/**
 * What a provider's webhook means, already verified (or marked to be confirmed). One request may
 * carry several events.
 */
export interface ProviderWebhookEvent {
    /** Unique per provider: the same event sent twice has the same id (it is processed once) */
    eventId: string;
    /** The provider's own type ("payment_intent.succeeded") */
    type: string;
    /**
     * payment                 the state of a payment changed (status)
     * refund                  a refund was confirmed (refundAmount: everything refunded of that payment to date, never only this refund)
     * subscription_renewed    the provider charged a renewal (provider-managed subscriptions)
     * subscription_failed     the provider could not charge a renewal
     * subscription_canceled   the subscription ended at the provider
     * ignored                 an event Tenshi does not use (stored, nothing changes)
     */
    kind: "payment" | "refund" | "subscription_renewed" | "subscription_failed" | "subscription_canceled" | "ignored";
    providerPaymentId?: string | null;
    /** Our reference, when the provider sends it back (metadata, order number) */
    reference?: string | null;
    status?: PaymentStatus | null;
    failureReason?: string | null;
    /** See ProviderPaymentState.mayRetry */
    mayRetry?: boolean;
    amount?: number | null;
    currency?: string | null;
    refundAmount?: number | null;
    providerRefundId?: string | null;
    providerSubscriptionId?: string | null;
    /** A payment method the event saved (a trial that asks for the card at the start) */
    paymentMethodRef?: string | null;
    paymentMethod?: PaymentMethodSummary | null;
    /** 2.1x: payment (a checkout of a subscription) and subscription_renewed: the card the provider keeps and charges (see SavedAtProvider) */
    savedMethod?: SavedAtProvider | null;
    /**
     * subscription_renewed only: the provider cannot tell the first charge of a subscription (made when it is activated, already applied
     * as the payment that opened the period) from a renewal, so Tenshi ignores it while the period it opened is in its first half
     * (PayPal "automatic": PAYMENT.SALE.COMPLETED).
     */
    mayBeOpeningCharge?: boolean;
    /**
     * subscription_renewed and subscription_failed: what the provider calls this charge (the invoice of Stripe, the sale of PayPal). It renews
     * ONE period, whatever the number of events that tell it (and the answers of subscriptionNews): the same one is never applied twice.
     */
    chargeId?: string | null;
    /** The period that charge pays, when the provider says it (ISO 8601): the dates of the provider are the ones Tenshi writes */
    periodStart?: string | null;
    periodEnd?: string | null;
    /** true = read the payment again from the provider's API before trusting this event */
    needsConfirmation?: boolean;
}

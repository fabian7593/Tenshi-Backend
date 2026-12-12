import { PaymentProviderConfig } from "tenshi/config/ConfigManager";
import { PaymentFetch } from "tenshi/payments/PaymentHttp";
import {
    ChangeRecurringInput, ChangeRecurringResult, CreatePaymentInput, PaymentCapabilities, ProviderPublicConfig, ResumeRecurringResult, PaymentLookup, ProviderPaymentLookup, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, ProviderRefundResult, ProviderWebhookEvent, RefundInput, RefundLookup, SavedMethodDetails, SetupConfirmInput, SetupConfirmResult, SetupReturnInput,
    SetupStartInput, SetupStartResult, WebhookRequest,
} from "tenshi/payments/PaymentTypes";

/*
    One adapter per payment provider (Adapter pattern), picked by PaymentProviderFactory, the same way
    the AI layer picks IAIProvider and the login IOAuthProvider:

        PaymentService  ->  PaymentProviderFactory.forName("stripe")  ->  StripeProvider (HTTP to Stripe)

    The service never knows the details of a provider: it calls these methods and gets the common
    types of PaymentTypes.ts (status, next action, webhook events). To add a provider, write a class
    that implements this interface and add it to the factory.

    PCI: no method receives a card number. The direct flow gets a token made in the browser by the
    provider's own library (Stripe.js, the Tilopay SDK...): the card data goes from the customer to the
    provider, never through this server, which keeps the PCI DSS scope of the application minimal.
*/

/** What every adapter receives besides its own settings. */
export interface PaymentProviderOptions {
    /** The most one HTTP call may take (PAYMENTS.TIMEOUT_MS) */
    timeoutMs: number;
    /** fetch, or a double (tests) */
    fetchImpl?: PaymentFetch;
    /** Now in milliseconds (tests of the signature timestamps) */
    now?: () => number;
}

export interface IPaymentProvider {
    /** Lower case: "fake", "stripe", "paypal", "tilopay", "manual" (the :provider of the routes) */
    readonly name: string;

    /** What it can do; the service refuses the rest before calling it. */
    capabilities(): PaymentCapabilities;

    /** Starts a payment of [input.flow] and answers its state and the next action of the front end. */
    createPayment(input: CreatePaymentInput): Promise<ProviderPaymentResult>;

    /** Reads the payment again from the provider (reconciliation, confirmation of an unverified webhook). */
    retrievePayment(providerPaymentId: string, reference: string): Promise<ProviderPaymentState>;

    /**
     * The step after the customer approved at the provider, when the provider needs one (PayPal:
     * capture the order). Providers without it answer retrievePayment().
     */
    confirmPayment(providerPaymentId: string, reference: string): Promise<ProviderPaymentState>;

    /**
     * Cancels a payment that was not completed (when the provider can; otherwise it does nothing: the caller reads the payment again before
     * it closes it). A payment the provider will not cancel (it was paid meanwhile) throws.
     */
    cancelPayment(providerPaymentId: string): Promise<void>;

    /** Refunds [input.amount] (all, or part when partialRefunds). */
    refund(input: RefundInput): Promise<ProviderRefundResult>;

    /**
     * B1, reconciliation: whether the provider has the payment Tenshi started without a clear answer
     * (status "unknown"), looked up by its id or by what Tenshi sent (the idempotency key, the
     * reference). { found: false } only when the provider surely does not have it (it never got the
     * request, or nobody can pay it); when it cannot tell, it throws and the payment stays unknown.
     */
    findPayment(lookup: PaymentLookup): Promise<ProviderPaymentLookup>;

    /**
     * B1, reconciliation: the state of a refund that got no clear answer (or is pending for too
     * long), by its id or by the idempotency key sent. Same rule: { found: false } only when the
     * provider surely does not have it; throw when it cannot tell (the refund stays unknown and keeps
     * its amount reserved, so nothing is refunded twice).
     */
    findRefund(lookup: RefundLookup): Promise<ProviderRefundLookup>;

    /**
     * Verifies a webhook request (signature, or the provider's API) and answers what it means.
     * Throws PaymentError("invalid_signature") when it is not authentic.
     */
    parseWebhook(request: WebhookRequest): Promise<ProviderWebhookEvent[]>;

    /** Charges a saved payment method for a renewal (only with capabilities().recurringCharges). */
    chargeRecurring?(input: CreatePaymentInput & { paymentMethodRef: string }): Promise<ProviderPaymentResult>;

    /**
     * The customer came back from the page that saved a payment method (Tilopay): reads what came back, saves the method (a
     * paymentMethodRef) and, when [input.amount] > 0, charges it right away. Answers the state of the payment: "succeeded" or "failed"
     * (a clear answer), "unknown" when the charge got no clear answer (the ref is kept so the reconciliation can finish the job), or
     * "pending" when nothing usable came back. It never charges twice: the caller claims the payment before calling it.
     */
    completeSetupReturn?(input: SetupReturnInput): Promise<ProviderPaymentState>;

    /** Forgets a saved payment method at the provider (best effort; the caller logs a failure). Only providers that hold one for Tenshi. */
    removePaymentMethod?(paymentMethodRef: string): Promise<void>;

    /**
     * 2.1x. Starts saving a payment method WITHOUT charging it (POST /me/payment_methods): Stripe a SetupIntent with usage off_session
     * (the Payment Element, Apple Pay or Google Pay confirm it in the browser), Tilopay its page that saves the card, the fake one a
     * redirect back. Nothing is saved until confirmSetup reads it.
     */
    startSetup?(input: SetupStartInput): Promise<SetupStartResult>;

    /**
     * 2.1x. Reads the method of a setup once the customer finished at the provider: its ref and its card (brand, last 4, expiry,
     * wallet). "pending" while the customer has not finished; "failed" when the provider refused it. It can be called again.
     */
    confirmSetup?(input: SetupConfirmInput): Promise<SetupConfirmResult>;

    /**
     * 2.1x. Reads a method the provider keeps: its card (brand, last 4, expiry, wallet). For a method saved with its ref only (the card
     * of a checkout before 2.1x): the list asks once and keeps the answer. null when the provider does not have it.
     */
    describeSavedMethod?(paymentMethodRef: string): Promise<SavedMethodDetails | null>;

    /** 2.1x. The method a subscription the provider renews charges from now on (Stripe: default_payment_method). */
    setDefaultPaymentMethod?(providerSubscriptionId: string, paymentMethodRef: string): Promise<void>;

    /**
     * 2.1x. Pays an open invoice of a subscription the provider renews with another saved method (the backup), once: Stripe
     * POST /v1/invoices/:id/pay. "paid", or "failed" with a clear refusal; a lost answer is thrown.
     */
    payInvoice?(invoiceId: string, paymentMethodRef: string, idempotencyKey: string): Promise<{ status: "paid" | "failed"; reason: string | null }>;

    /**
     * Ends a subscription the provider renews by itself (only with capabilities().subscriptions). One that is already over there, or that
     * the provider does not have (404), is a success: the caller wants no more charges, and there will be none.
     */
    cancelSubscription?(providerSubscriptionId: string): Promise<void>;

    /**
     * ADR 0033. What the provider would have told since [since] about a subscription it renews, for one whose webhook never came: its renewal
     * (paid), its failure, or that it ended. The same events parseWebhook answers, with the same chargeId (so a webhook that arrives later
     * changes nothing). Empty: nothing new yet.
     */
    subscriptionNews?(providerSubscriptionId: string, since: Date): Promise<ProviderWebhookEvent[]>;

    /**
     * Stops the charges of a subscription the provider renews by itself WITHOUT ending it now: it ends when its current period (or
     * free trial) ends and nothing more is charged (Stripe: cancel_at_period_end). A provider without it (PayPal: its cancel is
     * immediate) is ended with cancelSubscription and Tenshi keeps the access until the period ends.
     */
    cancelSubscriptionAtPeriodEnd?(providerSubscriptionId: string): Promise<void>;

    /** Undoes cancelSubscriptionAtPeriodEnd while the period has not ended: the provider charges again when it ends. */
    resumeSubscription?(providerSubscriptionId: string): Promise<void>;

    /**
     * Phase 2.1n. Stops the charges of a subscription the provider renews while the company is suspended, WITHOUT ending it (Stripe:
     * pause_collection void; PayPal: suspend). Idempotent: pausing a paused subscription is not an error the caller cares about.
     */
    pauseRecurring?(providerSubscriptionId: string): Promise<void>;

    /**
     * Phase 2.1n. The company was reactivated. [nextBillingAt] is the end of the period Tenshi calculated (the paid days given
     * back). A provider that can move its next charge to that date (Stripe: trial_end) resumes and answers "resumed"; one that cannot
     * (PayPal: it keeps its own date, so it could charge days the customer did not have) ends its subscription and answers "ended":
     * Tenshi renews by hand from then on (the notice to pay).
     */
    resumeRecurring?(providerSubscriptionId: string, options: { nextBillingAt: Date | null }): Promise<ResumeRecurringResult>;

    /**
     * Phase 2.1n. A change of plan of a subscription the provider renews, so its next charge is the new price and never the old one.
     * Stripe re-prices it in place with no charge now (same interval) or ends it (another interval, or no Stripe price); PayPal always
     * ends it (its revise needs the buyer's approval, and an approval never given would keep charging the old price). "ended": Tenshi
     * renews by hand from then on (the notice to pay each period).
     */
    changeRecurringPlan?(input: ChangeRecurringInput): Promise<ChangeRecurringResult>;

    /**
     * Phase 2.1n. The public values the front end needs to open the provider's widget (Stripe: publishable_key; PayPal: client_id),
     * or null when it needs none or they are not set. Only values that are public by design at the provider: never a secret.
     */
    publicConfig?(): ProviderPublicConfig | null;

    /**
     * Phase 2.1n. Whether the plan of the provider has the trial cycle [trialDays] days long that the Tenshi price says (PayPal: the
     * plan is read from GET /v1/billing/plans/:id). null = it matches (or nothing to compare); a text = what differs.
     * [perSeat] (2.1r): the plan must also take a quantity (the seats).
     */
    trialCycleProblem?(providerPlanId: string, trialDays: number, perSeat?: boolean): Promise<string | null>;
}

/** The constructor every adapter has. */
export type PaymentProviderClass = new (settings: PaymentProviderConfig, options: PaymentProviderOptions) => IPaymentProvider;

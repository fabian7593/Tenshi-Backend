import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Payment } from "tenshi/entity/Payment";
import { Refund } from "tenshi/entity/Refund";
import { EventContext, PaymentEventPayload } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";
import { createHash, randomBytes } from "crypto";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { User } from "tenshi/entity/User";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { chargedSeats, periodTotal } from "tenshi/billing/SeatPricing";
import { PendingEvents } from "tenshi/billing/BillingEvents";
import { SubscriptionService } from "tenshi/billing/SubscriptionService";
import { getPlan, getPrice, purchasePrice } from "tenshi/billing/Plans";
import { isAmbiguousProviderError, PaymentError } from "tenshi/payments/PaymentErrors";
import { assertPositiveMinorAmount, isCurrencyCode } from "tenshi/payments/Money";
import { assertTransition, canTransition, FINAL_PAYMENT_STATUSES } from "tenshi/payments/PaymentStateMachine";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { PaymentRepository } from "tenshi/payments/PaymentRepository";
import { paymentPurposeHandler } from "tenshi/payments/PaymentPurposes";
import { parseMetadata } from "tenshi/payments/PaymentMetadata";
import { ReceiptService } from "tenshi/payments/Receipts";
import { returnUrlsOf } from "tenshi/payments/ReturnUrls";
import { tellPlatform } from "tenshi/billing/TellPlatform";
import { ownerOfPaid } from "tenshi/billing/BillingOwner";
import { RefundRepository } from "tenshi/payments/PaymentRecordsRepository";
import { IPaymentProvider } from "tenshi/payments/providers/IPaymentProvider";
import type { PaymentMethodService } from "tenshi/payments/PaymentMethodService";
import {
    CreatePaymentInput, NextAction, PaymentCustomer, PaymentFlow, PaymentMethodSummary, PaymentPurpose, PaymentStatus, ProviderPaymentResult, ProviderPaymentState,
    ProviderRefundLookup, PAYMENT_FLOWS,
} from "tenshi/payments/PaymentTypes";

/*
    Every payment, whatever its provider and flow, goes through here:

        startPayment   the server sets the amount (a plan price), the provider starts it, the front end
                       gets the next action (redirect, embedded, authenticate, manual instructions...)
        applyStatus    the ONLY way a payment changes state: checked by PaymentStateMachine, inside a
                       transaction with the row locked, together with its subscription; the events
                       (payment.succeeded...) are published after the commit
        confirm        read the payment again from the provider (PayPal: capture after the approval)
        cancel         a payment that was not finished (the provider is asked first: it may have been paid)
        refund         all or part of a succeeded payment
        chargeRenewal  the renewal of a subscription with its saved payment method (2.1x: when the principal is declined, the backup of
                       its owner is tried once in the same try, under its own idempotency key)

    The webhooks (PaymentWebhookService), the manual payments (ManualPaymentService) and the scheduled
    work (PaymentMaintenance) use applyStatus too.
*/

/** What a caller asks to start. */
export interface StartPaymentInput {
    userId: string;
    customer: PaymentCustomer;
    /** Minor units, set by the server (never taken from the client) */
    amount: number;
    currency: string;
    description: string;
    provider?: string | null;
    flow?: string | null;
    purpose: PaymentPurpose;
    planCode?: string | null;
    /** The price of plan_prices it charges (its amount is [amount], set by the server) */
    priceId?: number | null;
    /** 2.1r: the seats it pays, when that price is per seat ([amount] already is the total: see periodTotal) */
    quantity?: number | null;
    /** B1, multi-tenant: the organization whose subscription it pays (the webhooks and jobs run inside it) */
    organizationId?: string | null;
    /** The coupon redemption applied, and what it took off the price (minor units) */
    couponRedemptionId?: number | null;
    discountAmount?: number;
    subscriptionId?: number | null;
    /** Direct flow: the token of the provider's library (never a card number) */
    paymentMethodToken?: string | null;
    /** 2.1x, an off-session renewal: the backup method tried once when [paymentMethodToken] is declined, and its brand and last 4 */
    backupPaymentMethodToken?: string | null;
    backupPaymentMethod?: PaymentMethodSummary | null;
    /** Manual flow: SINPE_MOVIL, BANK_TRANSFER... */
    manualMethod?: string | null;
    /**
     * Required: the Idempotency-Key of the client (the same key twice gives the same payment; the same
     * key with another request is refused). The renewals and the jobs pass their own.
     */
    idempotencyKey?: string | null;
    /**
     * What the client asked (the fields of its body), compared with the first request of the same
     * Idempotency-Key. Default: the fields of this input. A route passes the body: what the server
     * adds (the purpose, the current subscription) may change between a request and its retry.
     */
    requestFingerprint?: Record<string, unknown> | null;
    /**
     * 2.1r.2: the custom domain the customer comes back to, already checked (OrganizationDomainService.returnDomainOf, never the text of a
     * request); null = the main domain. It is not part of the comparison of the key: the same payment from another domain is the same payment
     */
    returnDomain?: string | null;
    offSession?: boolean;
    metadata?: Record<string, string>;
    context?: EventContext;
}

export interface StartedPayment {
    payment: Payment;
    nextAction: NextAction;
    /** false = the idempotency key was used before: this is the payment of that first request */
    created: boolean;
}

/** Who asks (the owner, or an admin that may see every payment). */
export interface PaymentViewer {
    userId: string;
    isAdmin: boolean;
    /**
     * Multi-tenant mode: the active company of the request (null: none); undefined in single mode. The payments reached are the
     * ones of that company only: the viewer's own, and every one of the company when it may manage its billing (billing).
     */
    organizationId?: string | null;
    billing?: boolean;
}

/**
 * Whether [viewer] may reach [payment]: an admin of the module PAYMENT reaches every one. In single mode a person reaches its
 * own. In multi-tenant mode only the payments of the active company: whoever may manage its billing reaches all of them (as
 * its receipts), anybody else only the ones it made; a payment made for another company is never reached from this one.
 */
export function paymentReachableBy(viewer: PaymentViewer, payment: Pick<Payment, "user_id" | "organization_id">): boolean {
    if (viewer.isAdmin) return true;
    if (viewer.organizationId === undefined) return payment.user_id === viewer.userId;
    if ((payment.organization_id ?? null) !== viewer.organizationId) return false;
    return viewer.billing === true || payment.user_id === viewer.userId;
}

/** The longest Idempotency-Key accepted (the rest of the column is the scope: the user or the admin). */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 100;

/**
 * The Idempotency-Key of a request, checked: text of 1 to 100 characters. PaymentError
 * "idempotency_key_required" when it is missing (a double click must never create two payments).
 */
export function requireIdempotencyKey(key: string | null | undefined): string {
    const text = typeof key === "string" ? key.trim() : "";
    if (text === "" || text.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
        throw new PaymentError("idempotency_key_required",
            `Send the header Idempotency-Key (1 to ${IDEMPOTENCY_KEY_MAX_LENGTH} characters, unique per operation)`);
    }
    return text;
}

/**
 * The SHA-256 of what a request asks, with its keys in a fixed order: the same request always gives
 * the same hash, any different field gives another one.
 */
export function requestHash(fields: Record<string, unknown>): string {
    const ordered = Object.keys(fields).sort().map(key => [key, fields[key] === undefined ? null : fields[key]]);
    return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

/** Throws PaymentError "idempotency_key_reused" when a stored hash is not the one of this request. */
function assertSameRequest(storedHash: string | null | undefined, hash: string): void {
    // A row written before 2.0 has no hash: it is answered as before
    if (storedHash && storedHash !== hash) {
        throw new PaymentError("idempotency_key_reused", "This Idempotency-Key was already used with a different request");
    }
}

/** A public reference: "PAY-" + 10 characters without look-alikes (no 0/O, 1/I). */
export function newPaymentReference(): string {
    const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    const bytes = randomBytes(10);
    return `PAY-${[...bytes].map(byte => alphabet[byte % alphabet.length]).join("")}`;
}

/** The payload of a payment event. */
export function paymentEvent(payment: Payment, context: EventContext = systemContext()): PaymentEventPayload {
    return {
        paymentId: payment.id, reference: payment.reference, userId: payment.user_id, amount: Number(payment.amount),
        currency: payment.currency, provider: payment.provider, flow: payment.flow, purpose: payment.purpose,
        planCode: payment.plan_code, organizationId: payment.organization_id ?? null, context,
    };
}

/** The next action stored with a payment (none when there is nothing to do). */
export function storedNextAction(payment: Payment): NextAction {
    if (!payment.next_action || FINAL_PAYMENT_STATUSES.includes(payment.status as PaymentStatus) || payment.status === "succeeded") {
        return { type: "none" };
    }
    try {
        return JSON.parse(payment.next_action);
    } catch {
        return { type: "none" };
    }
}

export class PaymentService {
    constructor(readonly payments: PaymentRepository = new PaymentRepository(),
                private readonly refunds: RefundRepository = new RefundRepository(),
                readonly subscriptions: SubscriptionService = new SubscriptionService(),
                private readonly providerOf: (name: string) => IPaymentProvider = (name) => PaymentProviderFactory.forName(name),
                readonly receipts: ReceiptService = new ReceiptService()) {}

    /** 2.1x: the saved payment methods (set by paymentServices()); a checkout that saves a card registers it there as the principal */
    methods: Pick<PaymentMethodService, "registerFromCheckout" | "registerSavedAtProvider"> | null = null;

    provider(name: string): IPaymentProvider {
        return this.providerOf(name);
    }

    //*************************************** */
    //   Start
    //*************************************** */

    /** The name of the provider a request asks for: [asked], or PAYMENTS.DEFAULT_PROVIDER. */
    private providerNameOf(asked: string | null | undefined): string {
        const name = String(asked || ConfigManager.getInstance().getConfig().PAYMENTS.DEFAULT_PROVIDER || "").toLowerCase();
        if (name === "") throw new PaymentError("invalid_request", "Name a payment provider (provider) or set PAYMENTS.DEFAULT_PROVIDER");
        return name;
    }

    /** Whether the provider a request asks for renews its own subscriptions, always at its full price (Stripe, PayPal "automatic"). */
    renewsByItself(asked: string | null | undefined): boolean {
        return this.provider(this.providerNameOf(asked)).capabilities().subscriptions;
    }

    async startPayment(input: StartPaymentInput): Promise<StartedPayment> {
        const providerName = this.providerNameOf(input.provider);
        const provider = this.provider(providerName);
        const capabilities = provider.capabilities();
        // A renewal charged with a saved method has no checkout: its flow is "direct" whatever the flows of the provider (Tilopay has none)
        const offSessionCharge = input.offSession === true && provider.chargeRecurring !== undefined && Boolean(input.paymentMethodToken);
        const flow = (offSessionCharge ? "direct" : input.flow || capabilities.flows[0]) as PaymentFlow;
        if (!offSessionCharge && (!PAYMENT_FLOWS.includes(flow) || !capabilities.flows.includes(flow))) {
            throw new PaymentError("flow_not_supported", `${providerName} offers the flows ${capabilities.flows.join(", ")}, not "${String(input.flow).slice(0, 20)}"`);
        }
        if (input.purpose === "trial_setup") {
            // A free trial that asks for the card at the start: nothing is charged, the method is saved
            if (input.amount !== 0) throw new PaymentError("invalid_amount", "A trial_setup payment charges nothing: its amount is 0");
            if (!capabilities.setupPaymentMethod) {
                throw new PaymentError("invalid_request", `${providerName} cannot save a payment method without charging it: use another provider, or PLANS.TRIAL_PAYMENT_METHOD = "end"`);
            }
        } else {
            assertPositiveMinorAmount(input.amount);
        }
        if (!isCurrencyCode(input.currency)) {
            throw new PaymentError("invalid_request", "The currency must be an ISO 4217 code such as USD");
        }

        // The same Idempotency-Key of the same user answers the first payment again; with another
        // request it is refused (422). Without a key nothing is created (400)
        const key = `${input.userId}:${requireIdempotencyKey(input.idempotencyKey)}`;
        const hash = requestHash(input.requestFingerprint ? { userId: input.userId, ...input.requestFingerprint } : {
            userId: input.userId, amount: input.amount, currency: input.currency, provider: providerName, flow,
            purpose: input.purpose, planCode: input.planCode ?? null, subscriptionId: input.subscriptionId ?? null,
            paymentMethodToken: input.paymentMethodToken ?? null, manualMethod: input.manualMethod ?? null,
            offSession: input.offSession === true,
        });
        const existing = await this.payments.findByIdempotencyKey(key);
        if (existing) {
            assertSameRequest(existing.request_hash, hash);
            return { payment: existing, nextAction: storedNextAction(existing), created: false };
        }
        // While a payment of this user is being verified, another one (with another key) could
        // charge twice for the same thing: wait until the reconciliation knows what happened
        if (await this.payments.hasUnknownPayment(input.userId)) {
            throw new PaymentError("payment_being_verified",
                "A payment of yours is being verified with the provider (it did not answer in time): wait a few minutes and check GET /me/payments");
        }

        // The domain stays with the payment for the test page of the fake provider, which checks it again; no provider gets it
        const metadata = { ...(input.metadata ?? {}), ...(input.returnDomain ? { return_domain: input.returnDomain } : {}) };
        let payment: Payment;
        try {
            payment = await this.payments.savePayment({
                reference: newPaymentReference(), user_id: input.userId, amount: input.amount, currency: input.currency,
                status: "pending", flow, provider: providerName, provider_payment_id: null, idempotency_key: key, request_hash: hash,
                purpose: input.purpose, subscription_id: input.subscriptionId ?? null, plan_code: input.planCode ?? null,
                price_id: input.priceId ?? null, quantity: input.quantity ?? null, organization_id: input.organizationId ?? null,
                coupon_redemption_id: input.couponRedemptionId ?? null, discount_amount: input.discountAmount ?? 0,
                amount_refunded: 0, failure_reason: null, next_action: null,
                metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null, succeeded_at: null,
            });
        } catch (error) {
            // Two requests with the same key at the same moment: the second one gets the first payment
            const raced = isDuplicateKeyError(error) ? await this.payments.findByIdempotencyKey(key) : null;
            if (raced) {
                assertSameRequest(raced.request_hash, hash);
                return { payment: raced, nextAction: storedNextAction(raced), created: false };
            }
            throw error;
        }

        const plan = await getPlan(input.planCode);
        const price = (await getPrice(input.priceId)) ?? (plan ? purchasePrice(plan) : null);
        const priceId = price?.providerPriceIds[providerName.toUpperCase()] || null;
        // Only the providers' own monthly or yearly subscriptions are renewed by them
        const interval = price?.interval === "month" || price?.interval === "year" ? price.interval : null;
        // The seats the provider multiplies by its price (null: not a per-seat price)
        const quantity = chargedSeats(price, input.quantity);
        // A subscription of the provider charges ITS price (times the seats) now and every period: it is only opened when that is exactly this
        // charge. With a coupon, a credit or the prorated part of a change the customer pays this amount once, and Tenshi renews the plan
        const buysPlan = input.purpose === "subscription" || input.purpose === "renewal";
        const atListPrice = price !== null && buysPlan && input.amount === periodTotal(price, quantity);
        let result: ProviderPaymentResult;
        let principalFailure: string | null = null;
        try {
            const request: CreatePaymentInput = {
                paymentId: payment.id, reference: payment.reference, amount: payment.amount, currency: payment.currency, flow,
                description: input.description, customer: input.customer,
                ...returnUrlsOf(input.returnDomain ?? null, payment.reference),
                paymentMethodToken: input.paymentMethodToken ?? null, manualMethod: input.manualMethod ?? null,
                idempotencyKey: `payment:${payment.id}`, offSession: input.offSession === true,
                setup: input.purpose === "trial_setup" ? { trialDays: price?.trialDays ?? 0, providerPriceId: priceId, quantity } : null,
                subscription: plan && input.planCode && capabilities.subscriptions && atListPrice && priceId && interval && flow === "redirect"
                    ? { planCode: input.planCode, providerPriceId: priceId, interval, trialDays: price?.trialDays ?? 0, quantity } : null,
                // What is bought renews: a provider that renews by itself needs its plan id, one that saves the card saves it first
                recurring: price?.type === "recurring" && interval && buysPlan && (atListPrice || !capabilities.subscriptions) && !input.offSession
                    ? { interval } : null,
                metadata: { ...(input.metadata ?? {}), tenshi_reference: payment.reference },
            };
            result = input.offSession && provider.chargeRecurring && input.paymentMethodToken
                ? await provider.chargeRecurring({ ...request, paymentMethodRef: input.paymentMethodToken })
                : await provider.createPayment(request);
            // 2.1x: the principal was declined (a clear answer): the backup is tried once. The subscription keeps the principal (no ref
            // goes up) and the receipt shows the card that paid
            if (result.status === "failed" && input.offSession && provider.chargeRecurring && input.backupPaymentMethodToken) {
                const backup = await this.chargeBackup(provider, request, payment.id, input.backupPaymentMethodToken);
                if (backup !== null) {
                    principalFailure = result.failureReason ?? "declined";
                    result = { ...backup, paymentMethodRef: null, paymentMethod: input.backupPaymentMethod ?? backup.paymentMethod ?? null };
                }
            }
        } catch (error) {
            if (isAmbiguousProviderError(error)) {
                // No clear answer (timeout, network, 5xx): the provider may have charged it. Never
                // "failed" (a retry with another key could charge twice): "unknown" until the
                // reconciliation asks the provider (findPayment)
                await this.applyStatus(payment.id, { status: "unknown", failureReason: "provider_unavailable" }, input.context);
                return { payment: (await this.payments.findPayment(payment.id)) as Payment, nextAction: { type: "none" }, created: true };
            }
            // A clear refusal of the provider: the payment fails (its history says why) and the error goes up
            await this.applyStatus(payment.id, { status: "failed", failureReason: (error as PaymentError).code }, input.context);
            throw error;
        }

        payment.provider_payment_id = result.providerPaymentId;
        payment.next_action = JSON.stringify(result.nextAction);
        if (principalFailure !== null) payment.metadata = JSON.stringify({ ...parseMetadata(payment.metadata), paid_with_backup: true, principal_failure: principalFailure });
        await this.payments.savePayment(payment);
        if (result.status !== "pending") {
            await this.applyStatus(payment.id, {
                status: result.status, failureReason: result.failureReason ?? null,
                paymentMethodRef: result.paymentMethodRef ?? null, providerSubscriptionId: result.providerSubscriptionId ?? null,
                paymentMethod: result.paymentMethod ?? null,
            }, input.context);
        }
        const fresh = (await this.payments.findPayment(payment.id)) as Payment;
        return { payment: fresh, nextAction: result.status === "succeeded" || result.status === "failed" ? { type: "none" } : result.nextAction, created: true };
    }

    /**
     * 2.1x. The backup of an off-session renewal, under its own idempotency key: its answer when it paid, null when it was declined too (a
     * clear answer). A lost answer goes up: the payment becomes "unknown" (the backup may have charged), never "failed".
     */
    private async chargeBackup(provider: IPaymentProvider, request: CreatePaymentInput, paymentId: number, backupRef: string): Promise<ProviderPaymentResult | null> {
        try {
            const answer = await provider.chargeRecurring!({ ...request, idempotencyKey: `payment:${paymentId}:backup`, paymentMethodRef: backupRef });
            return answer.status === "succeeded" ? answer : null;
        } catch (error) {
            if (isAmbiguousProviderError(error)) throw error;
            return null;
        }
    }

    //*************************************** */
    //   The one way to change a state
    //*************************************** */

    /**
     * Moves the payment [paymentId] to [state.status] (no change when it is already there). Throws
     * PaymentError("invalid_transition") when the state machine does not allow it. A provider that
     * reports another amount than ours never makes the payment succeed (it fails as amount_mismatch, and the platform is told: money came in).
     * [confirmedByProvider]: a signed webhook or the reconciliation says it, so a payment that was closed and turns out paid is delivered
     * (the safety net of PaymentStateMachine.ts). Nobody else passes it.
     */
    async applyStatus(paymentId: number, state: ProviderPaymentState, context: EventContext = systemContext(),
                      { confirmedByProvider = false }: { confirmedByProvider?: boolean } = {}): Promise<{ payment: Payment; changed: boolean }> {
        const events = new PendingEvents();
        const outcome = await withTransaction(async (manager) => {
            const payment = await this.payments.lockPayment(paymentId, manager);
            if (!payment) throw new PaymentError("not_found", `The payment ${paymentId} does not exist`);
            let target = state.status;
            let reason = state.failureReason ?? null;
            // The same state again (providers repeat their events): nothing to do
            if (target === payment.status) return { payment, changed: false };
            if (target === "failed" && state.mayRetry && payment.flow !== "direct" && (payment.status === "pending" || payment.status === "requires_action")) {
                // Only this try failed: the page is still open and takes another card, so the payment stays open with the reason of the last try
                payment.status = "pending";
                payment.failure_reason = reason ? String(reason).slice(0, 500) : payment.failure_reason;
                return { payment: await this.payments.savePayment(payment, manager), changed: false };
            }
            const closedBefore = payment.status === "failed" || payment.status === "canceled";

            const amountDiffers = state.amount !== undefined && state.amount !== null && Number(state.amount) !== Number(payment.amount);
            const currencyDiffers = Boolean(state.currency) && String(state.currency).toUpperCase() !== payment.currency;
            if (target === "succeeded" && (amountDiffers || currencyDiffers)) {
                // Told once, however many times the provider says it
                if (payment.failure_reason === "amount_mismatch") return { payment, changed: false };
                tellPlatform("applyStatus", "PaymentService", `The payment ${payment.id} (${payment.reference}) was paid with another amount at ${payment.provider}: ${state.amount ?? "?"} ${state.currency ?? ""} instead of ` +
                    `${payment.amount} ${payment.currency}. Nothing was delivered: check it there and refund it`, { payment, reason: "wrong_amount" });
                if (closedBefore) return { payment: await this.payments.savePayment({ ...payment, failure_reason: "amount_mismatch" }, manager), changed: false };
                target = "failed";
                reason = "amount_mismatch";
            }
            assertTransition(payment.status, target, confirmedByProvider);
            // The number of the receipt is taken before anything is read: see ReceiptService.reserveNumber
            const reservedReceipt = target === "succeeded" && Number(payment.amount) > 0 ? await this.receipts.reserveNumber(manager) : null;

            const wasUnknown = payment.status === "unknown";
            payment.status = target;
            if (target === "failed" || target === "canceled" || target === "unknown") {
                payment.failure_reason = reason ? String(reason).slice(0, 500) : payment.failure_reason;
            } else if (wasUnknown || target === "succeeded") {
                // The provider answered after all, or another card paid it: the reason it was unknown (or of the last try) no longer applies
                payment.failure_reason = null;
            }
            if (target === "succeeded") payment.succeeded_at = new Date();
            // A card saved while the charge had no clear answer (Tilopay) waits in the metadata until the payment is settled
            const stored = parseMetadata(payment.metadata);
            const kept = stored.saved_method && typeof stored.saved_method === "object" ? stored.saved_method : null;
            const methodRef: string | null = state.paymentMethodRef ?? (kept && typeof kept.ref === "string" ? kept.ref : null);
            const method: PaymentMethodSummary | null = state.paymentMethod ?? (kept ? { brand: kept.brand ?? null, last4: kept.last4 ?? null } : null);
            if (kept && (target === "succeeded" || target === "failed" || target === "canceled")) {
                const { saved_method: _forgotten, ...rest } = stored;
                payment.metadata = JSON.stringify(rest);
            }
            if (method && target === "succeeded") {
                // The brand and last 4 digits the provider told (receipts and trial notices show them, never more)
                payment.metadata = JSON.stringify({ ...parseMetadata(payment.metadata), payment_method: { brand: method.brand, last4: method.last4, ...(method.type ? { type: method.type } : {}) } });
            }
            let saved = await this.payments.savePayment(payment, manager);

            if (target === "succeeded") {
                events.add("payment.succeeded", paymentEvent(saved, context));
                if (saved.purpose === "trial_setup") {
                    // The payment method is saved: the free trial starts now (once per owner, like any trial)
                    const trial = await this.subscriptions.applyTrialSetup(saved, manager,
                        { paymentMethodRef: methodRef, providerSubscriptionId: state.providerSubscriptionId }, context);
                    if (trial.subscription) {
                        saved.subscription_id = trial.subscription.id;
                        saved = await this.payments.savePayment(saved, manager);
                        events.addAll(trial.events);
                    } else if (state.providerSubscriptionId) {
                        // The trial was taken meanwhile: the customer must not be charged by a subscription that Tenshi never opened
                        await this.subscriptions.endings.require(saved.provider, state.providerSubscriptionId, null, manager);
                    }
                }
                if (saved.purpose === "subscription" || saved.purpose === "renewal" || saved.purpose === "change") {
                    const applied = await this.subscriptions.applySucceededPayment(saved, manager,
                        { paymentMethodRef: methodRef, providerSubscriptionId: state.providerSubscriptionId, closedBefore }, context);
                    if (applied.subscription && saved.subscription_id !== applied.subscription.id) {
                        saved.subscription_id = applied.subscription.id;
                        saved = await this.payments.savePayment(saved, manager);
                    }
                    events.addAll(applied.events);
                }
                // 2.1x: a checkout that saved a card makes it the principal of its owner (a renewal keeps the principal it charged)
                if (methodRef && this.methods && (saved.purpose === "subscription" || saved.purpose === "change" || saved.purpose === "trial_setup")) {
                    events.addAll(await this.methods.registerFromCheckout(saved, methodRef, method, manager, context));
                }
                // 2.1x: the card the provider keeps for the subscription (Stripe): a saved method, the principal only when the owner has none
                if (!methodRef && state.savedMethod && this.methods && (saved.purpose === "subscription" || saved.purpose === "change" || saved.purpose === "trial_setup")) {
                    events.addAll(await this.methods.registerSavedAtProvider(ownerOfPaid(saved), saved.provider, state.savedMethod, manager, context));
                }
                // The purposes of other modules (a pack of AI credits), in this same transaction
                await paymentPurposeHandler(saved.purpose)?.succeeded(saved, manager);
                // The receipt of what was charged (one per payment, numbered without gaps), in this same transaction
                await this.receipts.issueFor(saved, manager, events, context, reservedReceipt);
            }
            if (target === "failed") {
                events.add("payment.failed", { ...paymentEvent(saved, context), reason: saved.failure_reason });
                events.addAll(await this.subscriptions.applyFailedRenewal(saved, manager, context));
            }
            // A payment nobody will make (canceled by its owner, or it expired): the change it was for waits for nothing, and blocks nobody
            if (target === "canceled") await this.subscriptions.releaseChangeOf(saved, manager);
            return { payment: saved, changed: true };
        });
        await events.publish();
        if (outcome.changed && outcome.payment.status === "succeeded") {
            // The provider is told after the commit (never an HTTP call inside a transaction, the one of a manual approval included)
            const told = () => this.tellProvider(outcome.payment, Boolean(state.providerSubscriptionId), context);
            if (!runAfterCommit(told)) await told();
        }
        return outcome;
    }

    /** What the provider that renews by itself must know of a payment that succeeded: the new price of a change, or that the next charge costs less than its own. */
    private async tellProvider(payment: Payment, openedSubscription: boolean, context: EventContext): Promise<void> {
        if (!payment.subscription_id) return;
        if (payment.purpose === "change") {
            // An upgrade was paid: a subscription the provider renews by itself must not go on charging the old price (PayPal: ended there)
            await (await this.subscriptions.releaseProviderForChange(payment.subscription_id, payment.id, context)).publish();
        }
        if (openedSubscription) {
            // A coupon redeemed while the checkout of the provider was open: its subscription would charge the full price next time
            await (await this.subscriptions.releaseProviderForDiscount(await this.subscriptions.find(payment.subscription_id), context)).publish();
        }
    }

    //*************************************** */
    //   The owner (or an admin)
    //*************************************** */

    /** The payment [id] when the viewer may see it; PaymentError("not_found") otherwise (also for another user's). */
    async get(viewer: PaymentViewer, id: number): Promise<Payment> {
        const payment = await this.payments.findPayment(id);
        if (!payment || !paymentReachableBy(viewer, payment)) {
            throw new PaymentError("not_found", "The payment does not exist");
        }
        return payment;
    }

    /**
     * Reads the payment again from its provider and applies what it says (after a redirect back from
     * a hosted checkout; PayPal captures the approved order here).
     */
    async confirm(viewer: PaymentViewer, id: number, context: EventContext = systemContext(), returnParams: Record<string, string> | null = null): Promise<Payment> {
        const payment = await this.get(viewer, id);
        if (payment.status !== "pending" && payment.status !== "requires_action") return payment;
        const provider = this.provider(payment.provider);
        if (returnParams && Object.keys(returnParams).length > 0 && provider.completeSetupReturn) {
            return this.completeSetupReturn(payment, provider, returnParams, context);
        }
        const state = await this.provider(payment.provider).confirmPayment(payment.provider_payment_id ?? payment.reference, payment.reference);
        if (state.status !== payment.status && canTransition(payment.status, state.status)) {
            return (await this.applyStatus(payment.id, state, context)).payment;
        }
        return payment;
    }

    /**
     * The customer is back from the page of a provider that saved their card (Tilopay): the card is saved and charged on the server.
     * The charge API has no idempotency key, so the payment is CLAIMED first (pending -> unknown, locked): a second confirm at the same
     * moment finds it claimed and charges nothing. What the provider answers decides: succeeded or failed; no clear answer leaves it
     * "unknown" with the card kept in its metadata, and the reconciliation (consult) finishes it.
     */
    private async completeSetupReturn(payment: Payment, provider: IPaymentProvider, params: Record<string, string>, context: EventContext): Promise<Payment> {
        const claimed = await this.applyStatus(payment.id, { status: "unknown", failureReason: "confirming" }, context);
        if (!claimed.changed) return claimed.payment;
        const user = await new GenericRepository(User).findById(payment.user_id, true);
        let state: ProviderPaymentState;
        try {
            state = await provider.completeSetupReturn!({
                paymentId: payment.id, reference: payment.reference, amount: Number(payment.amount), currency: payment.currency, params,
                customer: { id: payment.user_id, email: user?.email ?? null, firstName: user?.first_name ?? null, lastName: user?.last_name ?? null },
            });
        } catch (error) {
            if (isAmbiguousProviderError(error)) return (await this.payments.findPayment(payment.id)) as Payment;
            // A clear refusal before anything was charged: the payment fails and its history says why
            return (await this.applyStatus(payment.id, { status: "failed", failureReason: (error as PaymentError).code }, context)).payment;
        }
        if (state.status === "unknown") {
            const current = (await this.payments.findPayment(payment.id)) as Payment;
            if (state.paymentMethodRef) {
                current.metadata = JSON.stringify({ ...parseMetadata(current.metadata),
                    saved_method: { ref: state.paymentMethodRef, brand: state.paymentMethod?.brand ?? null, last4: state.paymentMethod?.last4 ?? null } });
                return this.payments.savePayment(current);
            }
            return current;
        }
        // "pending": nothing usable came back (the customer may try again); the others are the end of the payment
        return (await this.applyStatus(payment.id, state, context)).payment;
    }

    /**
     * Closes a payment at its provider before Tenshi closes it, and answers what it became: [reason] canceled when nobody paid it, or what
     * the provider says when it cannot be canceled any more (it was charged at this moment). Not clear (no answer, or the provider will not
     * cancel it and it still waits) is "unknown": the reconciliation asks again, and money that came in is never closed as canceled. A
     * provider with nothing to cancel (PayPal orders, Tilopay) is read too: its page could have been paid. One that was turned off cannot be
     * asked: the payment is closed.
     */
    private async closeAtProvider(payment: Payment, reason: string): Promise<ProviderPaymentState> {
        const canceled: ProviderPaymentState = { status: "canceled", failureReason: reason };
        if (!payment.provider_payment_id) return canceled;
        const id = payment.provider_payment_id;
        let provider: IPaymentProvider;
        try {
            provider = this.provider(payment.provider);
        } catch {
            return canceled;
        }
        let refused = false;
        await Promise.resolve().then(() => provider.cancelPayment(id)).catch(() => { refused = true; });
        try {
            const now = await provider.retrievePayment(id, payment.reference);
            if (now.status === "succeeded" || now.status === "canceled") return now.status === "succeeded" ? now : canceled;
            if (now.status === "failed" && !now.mayRetry) return now;
            return refused ? { status: "unknown", failureReason: "cancel_not_confirmed" } : canceled;
        } catch {
            return { status: "unknown", failureReason: "cancel_not_confirmed" };
        }
    }

    /**
     * Closes [payment] for good when nobody paid it ([reason]: canceled_by_user, abandoned): see closeAtProvider. The answer is the payment as
     * it is now: canceled, succeeded (it had been paid) or unknown (the reconciliation finishes it).
     */
    async close(payment: Payment, reason: string, context: EventContext = systemContext()): Promise<{ payment: Payment; changed: boolean }> {
        return this.applyStatus(payment.id, await this.closeAtProvider(payment, reason), context);
    }

    /** Cancels a payment that was not finished (see close: when it had been paid, it is paid). */
    async cancel(viewer: PaymentViewer, id: number, context: EventContext = systemContext()): Promise<Payment> {
        const payment = await this.get(viewer, id);
        if (payment.status === "unknown") {
            // It may have been charged: only the reconciliation decides it
            throw new PaymentError("invalid_transition", "The payment is being verified with the provider: it cannot be canceled now");
        }
        assertTransition(payment.status, "canceled");
        return (await this.close(payment, "canceled_by_user", context)).payment;
    }

    //*************************************** */
    //   Refunds
    //*************************************** */

    /**
     * Refunds [amount] (default: everything that is left) of a succeeded payment, once per
     * [idempotencyKey] (required: the same key answers the first refund again; with another request
     * it is refused).
     *
     * No double refunds: inside one transaction the payment row is locked (FOR UPDATE), what is left
     * counts the refunds still waiting for their provider, and the pending refund row is written; two
     * refunds at the same moment wait for each other and the second sees the first one. The provider
     * is called after the commit (never an HTTP call inside a transaction), with an idempotency key
     * of the refund id, so a retry never refunds twice at the provider either.
     */
    async refund(adminId: string, id: number, amount: number | null, reason: string | null, context: EventContext = systemContext(),
                 idempotencyKey?: string | null): Promise<{ payment: Payment; refund: Refund; created: boolean }> {
        const key = `${adminId}:${requireIdempotencyKey(idempotencyKey)}`;
        const hash = requestHash({ paymentId: id, amount: amount ?? null, reason: reason ? reason.slice(0, 250) : null });

        const reserve = () => withTransaction(async (manager) => {
            const payment = await this.payments.lockPayment(id, manager);
            if (!payment) throw new PaymentError("not_found", "The payment does not exist");
            const previous = await this.refunds.lockByIdempotencyKey(key, manager);
            if (previous) {
                assertSameRequest(previous.request_hash, hash);
                return { payment, refund: previous, created: false, partial: false };
            }
            if (payment.status !== "succeeded" && payment.status !== "partially_refunded") {
                throw new PaymentError("invalid_transition", `Only a succeeded payment can be refunded (this one is ${payment.status})`);
            }
            // What is left: the refunds still waiting for their provider count as refunded
            const left = Number(payment.amount) - Number(payment.amount_refunded) - await this.refunds.pendingTotal(payment.id, manager);
            if (left <= 0) throw new PaymentError("invalid_amount", "Nothing is left to refund (the other refunds are done or in course)");
            const value = amount ?? left;
            assertPositiveMinorAmount(value, "The amount of the refund");
            if (value > left) throw new PaymentError("invalid_amount", `At most ${left} minor units are left to refund`);
            // Partial for the provider when it does not refund everything that was not refunded yet
            const partial = value < Number(payment.amount) - Number(payment.amount_refunded);
            const capabilities = this.provider(payment.provider).capabilities();
            if (!capabilities.refunds || (partial && !capabilities.partialRefunds)) {
                throw new PaymentError("refund_not_supported", `${payment.provider} cannot refund ${partial ? "part of " : ""}this payment`);
            }
            const refund = await this.refunds.saveRefund({
                payment_id: payment.id, amount: value, currency: payment.currency, status: "pending", provider_refund_id: null,
                reason: reason ? reason.slice(0, 250) : null, created_by: adminId, failure_reason: null,
                idempotency_key: key, request_hash: hash,
            }, manager);
            return { payment, refund, created: true, partial };
        });
        // Two refunds with the same key that both found nothing: the unique key stops the second one,
        // which then reads the first one
        const reserved = await reserve().catch(error => {
            if (isDuplicateKeyError(error)) return reserve();
            throw error;
        });

        if (!reserved.created) {
            // The same request again: the first refund, as it is now (never a second call to the provider)
            return { payment: (await this.payments.findPayment(id)) as Payment, refund: reserved.refund, created: false };
        }

        const payment = reserved.payment;
        const provider = this.provider(payment.provider);
        const value = Number(reserved.refund.amount);
        const refund = reserved.refund;
        try {
            const result = await provider.refund({
                providerPaymentId: payment.provider_payment_id ?? payment.reference, amount: value, currency: payment.currency,
                full: !reserved.partial, reason,
                idempotencyKey: `refund:${refund.id}`, reference: payment.reference,
            });
            Object.assign(refund, { status: result.status, provider_refund_id: result.providerRefundId, failure_reason: result.failureReason ?? null });
        } catch (error) {
            if (isAmbiguousProviderError(error)) {
                // No clear answer: the provider may have refunded it. "unknown" keeps its amount
                // reserved (pendingTotal), so no other refund can go over what is left, until the
                // reconciliation asks the provider (findRefund) or an admin resolves it
                return { ...await this.saveRefundAnswer({ ...refund, status: "unknown", failure_reason: "provider_unavailable" }, context), created: true };
            }
            // A clear refusal: nothing was refunded
            await this.saveRefundAnswer({ ...refund, status: "failed", failure_reason: (error as PaymentError).code }, context);
            throw error;
        }
        return { ...await this.saveRefundAnswer(refund, context), created: true };
    }

    /**
     * Saves what the provider answered to [refund]. A succeeded one counts in its payment (partially_refunded or refunded, payment.refunded) in ONE
     * transaction with the payment locked: another refund never sees this one finished while the payment does not count it yet. The notice of the
     * provider can arrive before its answer, and close and count this refund: what it closed stays as it is, or the same money would count twice.
     */
    private async saveRefundAnswer(refund: Refund, context: EventContext): Promise<{ payment: Payment; refund: Refund }> {
        const events = new PendingEvents();
        const saved = await withTransaction(async (manager) => {
            const payment = await this.payments.lockPayment(refund.payment_id, manager);
            if (!payment) throw new PaymentError("not_found", `The payment ${refund.payment_id} does not exist`);
            const row = await this.refunds.lockRefund(refund.id, manager);
            if (row?.status === "succeeded") return { payment, refund: row };
            const answered = await this.refunds.saveRefund(refund, manager);
            return { payment: answered.status === "succeeded" ? await this.addRefundToPayment(payment, answered, manager, events, context) : payment, refund: answered };
        });
        await events.publish();
        return saved;
    }

    /**
     * The provider says that [total] of [paymentId] is refunded (its webhook: also what was refunded from its dashboard). The money counts once, whoever
     * tells it: the refunds of Tenshi that are still open are part of that total, so they are closed first, and only the rest is written as a new
     * refund. One of them with exactly what is missing is the one it reports; with several, or another amount, the provider is asked about each one,
     * and those it cannot tell are closed while they fit (the oldest first). A closed one is never asked nor counted again. With the payment locked:
     * the same notice again, or two at the same moment, change nothing.
     */
    async registerProviderRefund(paymentId: number, total: number, providerRefundId: string | null, context: EventContext = systemContext()): Promise<void> {
        const known = await this.payments.findPayment(paymentId);
        const waiting = known && total > Number(known.amount_refunded) ? await this.refunds.openOf(paymentId) : [];
        if (known && (waiting.length > 1 || waiting.some(item => Number(item.amount) !== total - Number(known.amount_refunded)))) {
            // Never an HTTP call inside the transaction. One whose request is on its way right now is not asked: its answer comes by itself
            for (const item of waiting.filter(refund => refund.status === "unknown" || refund.provider_refund_id)) {
                const found = await this.askRefund(known, item).catch(() => null);
                if (found?.found) await this.settleRefund(item.id, found, context);
            }
        }
        const events = new PendingEvents();
        await withTransaction(async (manager) => {
            let payment = await this.payments.lockPayment(paymentId, manager);
            let missing = payment ? total - Number(payment.amount_refunded) : 0;
            if (!payment || missing <= 0) return;
            const open = await this.refunds.openOf(payment.id, manager);
            const same = open.find(item => Number(item.amount) === missing);
            for (const item of same ? [same] : open) {
                if (Number(item.amount) > missing) continue;
                payment = (await this.settleRefund(item.id, { status: "succeeded", providerRefundId: same ? providerRefundId : null }, context)).payment;
                missing -= Number(item.amount);
            }
            if (missing <= 0) return;
            const refund = await this.refunds.saveRefund({ payment_id: payment.id, amount: missing, currency: payment.currency, status: "succeeded",
                provider_refund_id: providerRefundId, reason: "registered from a webhook of the provider", created_by: "provider" }, manager);
            await this.addRefundToPayment(payment, refund, manager, events, context);
        });
        await events.publish();
    }

    /** What the provider of [payment] knows of its [refund]: by its id, or by the key it was asked with ("refund:<id>"). It throws when it cannot tell. */
    async askRefund(payment: Payment, refund: Refund): Promise<ProviderRefundLookup> {
        return this.provider(payment.provider).findRefund({
            providerPaymentId: payment.provider_payment_id ?? payment.reference, providerRefundId: refund.provider_refund_id,
            reference: payment.reference, idempotencyKey: `refund:${refund.id}`, amount: Number(refund.amount), currency: refund.currency,
            full: Number(refund.amount) === Number(payment.amount) - Number(payment.amount_refunded), reason: refund.reason,
            requestedAt: new Date(refund.created_date),
        });
    }

    /** The payment (locked by the caller) counts [refund]: partially_refunded or refunded, and payment.refunded. */
    private async addRefundToPayment(payment: Payment, refund: Refund, manager: EntityManager, events: PendingEvents, context: EventContext): Promise<Payment> {
        const refunded = Number(payment.amount_refunded) + Number(refund.amount);
        if (refunded > Number(payment.amount)) throw new PaymentError("invalid_amount", "The refunds would be more than the payment");
        const target: PaymentStatus = refunded === Number(payment.amount) ? "refunded" : "partially_refunded";
        assertTransition(payment.status, target);
        payment.amount_refunded = refunded;
        payment.status = target;
        const result = await this.payments.savePayment(payment, manager);
        // What of it had become a credit of its owner is taken back (ADR 0033), in this same transaction
        if (result.purpose === "subscription" || result.purpose === "renewal" || result.purpose === "change") {
            await this.subscriptions.paymentRefunded(result, Number(refund.amount), manager);
        }
        // What the purpose gave is taken back in the same transaction (the unused AI credits of a pack)
        await paymentPurposeHandler(result.purpose)?.refunded(result, refund, manager);
        events.add("payment.refunded", { ...paymentEvent(result, context), refundId: refund.id, refundedAmount: Number(refund.amount), full: target === "refunded" });
        return result;
    }

    /**
     * Closes an open refund ("pending" or "unknown") with what the provider says (the
     * reconciliation) or what an admin checked (resolveRefund). Succeeded counts it in its payment;
     * failed frees its amount; pending keeps it waiting (with the id of the provider). The payment and
     * the refund are locked: a refund that is no longer open is left as it is (changed false).
     */
    async settleRefund(refundId: number, outcome: { status: "succeeded" | "failed" | "pending"; providerRefundId?: string | null; failureReason?: string | null; byAdmin?: boolean },
                       context: EventContext = systemContext()): Promise<{ refund: Refund; payment: Payment; changed: boolean }> {
        const events = new PendingEvents();
        const result = await withTransaction(async (manager) => {
            // The payment first, then the refund: the same order as refund() (no deadlock between them)
            const current = await manager.findOne(Refund, { where: { id: refundId } });
            if (!current) throw new PaymentError("not_found", "The refund does not exist");
            const payment = await this.payments.lockPayment(current.payment_id, manager);
            if (!payment) throw new PaymentError("not_found", `The payment ${current.payment_id} does not exist`);
            const refund = (await this.refunds.lockRefund(refundId, manager)) as Refund;
            if (refund.status !== "pending" && refund.status !== "unknown") return { refund, payment, changed: false };
            if (outcome.providerRefundId) refund.provider_refund_id = outcome.providerRefundId;
            if (outcome.status === "pending") {
                refund.status = "pending";
                return { refund: await this.refunds.saveRefund(refund, manager), payment, changed: false };
            }
            refund.status = outcome.status;
            refund.failure_reason = outcome.status === "failed" ? String(outcome.failureReason ?? "failed").slice(0, 500) : null;
            const saved = await this.refunds.saveRefund(refund, manager);
            const paid = outcome.status === "succeeded" ? await this.addRefundToPayment(payment, saved, manager, events, context) : payment;
            // The customer waits for money that never left: who manages the payments is told (an admin that closed it by hand knows)
            if (outcome.status === "failed" && outcome.byAdmin !== true) {
                tellPlatform("settleRefund", "PaymentService", `The refund ${saved.id} of the payment ${payment.id} (${payment.reference}) failed at ${payment.provider}: ` +
                    `${saved.failure_reason}. The customer did not get ${saved.amount} ${payment.currency} (minor units)`, { payment, reason: "refund_failed" });
            }
            return { refund: saved, payment: paid, changed: true };
        });
        await events.publish();
        return result;
    }

    /**
     * An admin closes a refund the provider cannot be asked about (Tilopay, a PayPal refund older
     * than 40 days), after checking the provider's dashboard. Only an open refund of [paymentId].
     */
    async resolveRefund(paymentId: number, refundId: number, status: unknown, note: string | null,
                        context: EventContext = systemContext()): Promise<{ refund: Refund; payment: Payment; changed: boolean }> {
        if (status !== "succeeded" && status !== "failed") {
            throw new PaymentError("invalid_request", 'status must be "succeeded" (the provider refunded it) or "failed" (it did not)');
        }
        const refund = (await this.refunds.forPayment(paymentId)).find(item => item.id === refundId);
        if (!refund) throw new PaymentError("not_found", "The refund does not exist");
        if (refund.status !== "pending" && refund.status !== "unknown") {
            throw new PaymentError("invalid_transition", `The refund is ${refund.status}: only an open refund (pending or unknown) is resolved`);
        }
        return this.settleRefund(refund.id, { status, byAdmin: true, failureReason: status === "failed" ? `resolved by an admin${note ? `: ${note}` : ""}` : null }, context);
    }

    /** The open refunds the reconciliation asks about (every unknown one, and the pending ones older than [pendingBefore]). */
    async openRefunds(pendingBefore: Date): Promise<Refund[]> {
        return this.refunds.openRefunds(pendingBefore);
    }

    /** The refunds of a payment. */
    async refundsOf(paymentId: number): Promise<Refund[]> {
        return this.refunds.forPayment(paymentId);
    }
}

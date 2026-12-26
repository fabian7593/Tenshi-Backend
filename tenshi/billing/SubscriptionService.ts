import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Subscription, SubscriptionStatus, CURRENT_SUBSCRIPTION_STATUSES } from "tenshi/entity/Subscription";
import { Payment } from "tenshi/entity/Payment";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runWithTenant } from "tenshi/tenancy/TenantContext";
import { SubscriptionFilters, SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { getPlan, getPrice, planCatalog, purchasePrice } from "tenshi/billing/Plans";
import { addDays, addInterval } from "tenshi/billing/Periods";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import { BillingOwner, billingOwnerOf, ownerOfPaid, ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { ownedByAgency } from "tenshi/tenancy/AgencyAccess";
import { OwnerPlan, ownerPlanOf } from "tenshi/billing/OwnerPlan";
import { PendingEvents, subscriptionEvent } from "tenshi/billing/BillingEvents";
import { CancelReason, EventContext, SystemCancelReason } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { graceEndsAt, nextRetryAt, renewsAutomatically, retryDaysOf } from "tenshi/billing/RetrySchedule";
import { useCouponRedemption } from "tenshi/billing/CouponService";
import { PaymentMethodSummary } from "tenshi/payments/PaymentTypes";
import type { ReleasedCards } from "tenshi/payments/PaymentMethodService";
import { isAmbiguousProviderError } from "tenshi/payments/PaymentErrors";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { returnUrlsOf } from "tenshi/payments/ReturnUrls";
import { IPaymentProvider } from "tenshi/payments/providers/IPaymentProvider";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { SubscriptionChange, SubscriptionFreeCharge } from "tenshi/entity/BillingRecords";
import { nextChargeOf, nextPriceOf, renewsForFree } from "tenshi/billing/NextCharge";
import { scheduledChangePaid } from "tenshi/billing/PaidAhead";
import { MAX_SEATS, chargedSeats, isSeatQuantity, periodTotal } from "tenshi/billing/SeatPricing";
import { isUpgrade, unusedCredit } from "tenshi/billing/Proration";
import { minProratedCharge } from "tenshi/billing/ChangeDecision";
import { CreditSource, PaidPeriod, creditOf, sourcesOf, unusedParts, waivedOf } from "tenshi/billing/PaidPeriods";
import { PaymentEffect, buysNextPeriod, paymentEffect } from "tenshi/billing/PaymentEffect";
import { ProviderEndings } from "tenshi/billing/ProviderEndings";
import { OwnerCredit } from "tenshi/billing/OwnerCredit";
import { tellPlatform } from "tenshi/billing/TellPlatform";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";

/*
    The subscriptions to the plans of the database (tables plans and plan_prices).

    An owner (the user; in multi-tenant mode the organization, see BillingOwner.ts) has at most one
    current subscription (trialing, active or past_due); without one it is on the default plan
    (plans.is_default). How they move:

        trial / payment succeeded ──> active ──(period ends, renewed)──> active (next period)
                                        │
                                        ├─(period ends, no renewal / renewal failed)──> past_due ──(GRACE_DAYS)──> expired
                                        └─(cancel: at the end of the period)──────────────────────────────────> canceled

    The kinds of price (plan_prices.type) decide what happens when a period ends:
        recurring  it renews (the provider, the saved method or a new payment); a scheduled downgrade
                   (scheduled_price_id) takes its place first
        prepaid    period_count periods were paid at once (expires_at): the next period starts by
                   itself until expires_at, then it expires (no renewal; a notice EXPIRY_NOTICE_DAYS before)
        lifetime   one payment: a new monthly period starts by itself, forever
    Every period that starts is recorded once (subscription_periods) and publishes
    billing.period_started (gives the credits of the plan on it).

    2.1r: on a per-seat price the subscription has its number of seats (quantity) and a period costs amount x quantity (periodTotal of
    SeatPricing.ts, the only place that multiplies). The payment says the seats it pays, and the subscription takes them from it. More seats
    in the middle of a period keep its dates (addSeats; the money is rule 7 of Proration.ts).

    The money side is in tenshi/payments: a payment that succeeds calls applySucceededPayment inside
    its own transaction, so the payment and the subscription change together or not at all. Events are
    collected (PendingEvents) and published by the caller after the commit.

    ADR 0033: money that came in is never lost, and nobody pays for something they do not have. Here that means:
      - a payment whose plan, change or seats cannot be given any more is a credit of its owner, and the platform is told (keepAsCredit);
      - what was really paid for each period is written down (periodPaid): a change or a purchase gives back what was not used of it;
      - the credit goes with the owner from one subscription to the next (OwnerCredit.ts);
      - a subscription that ends, or that another provider renews, is ended at its provider until it confirms it (ProviderEndings.ts);
      - the provider that renews a subscription by itself says when its period starts and ends, and whether it was paid.
*/

/** Why a subscription operation was refused. */
export class SubscriptionError extends RuleError<"not_found" | "invalid_plan" | "already_canceled" | "invalid_request" | "idempotency_key_reused" | "nothing_to_resume" | "closing_scheduled"
    | "no_scheduled_change" | "organization_closed" | "trial_not_available" | "next_period_paid" | "lifetime_plan" | "covered_by_agency" | "plan_over_limit" | "complimentary" | "paid_subscription"> {}

/** The Idempotency-Key of a charge of 0 (see applyFreeCharge): the key as it is stored, the hash of what the client asked, and who asked (both null for the job). */
export interface FreeChargeRequest {
    key: string;
    hash: string | null;
    userId: string | null;
}

/** The job that charges the renewal of a subscription with its saved payment method. */
export const CHARGE_RENEWAL_JOB = "billing.charge_renewal";

/** What the maintenance job did. */
export interface MaintenanceResult {
    canceled: number;
    pastDue: number;
    expired: number;
    renewalsQueued: number;
    /** Periods that started by themselves (prepaid, lifetime) or whose date came after they were paid (the next period paid before the end) */
    periodsStarted: number;
    /** Notices of prepaid subscriptions that end soon */
    expiringNotices: number;
    /** B9: retries of a failed renewal charge that were queued */
    retriesQueued: number;
    /** B9: notices of free trials that end soon */
    trialNotices: number;
    /** Notices (and last-day reminders) to pay the next period, for owners that pay each period by hand, and the ones of a long period charged by itself */
    renewalNotices: number;
    /** Phase 2.1n: calls to the provider (pause, resume) that a failure left half done and this run finished */
    providerSynced: number;
    /** Phase 2.1n.2: downgrades whose next period was paid before the end, applied when that period started (no charge) */
    scheduledChangesApplied: number;
    /** 2.1v: subscriptions a provider had not confirmed as ended, and now did */
    providerEnded: number;
    /** 2.1v: changes of plan that waited for a payment that will not come */
    changesReleased: number;
}

/** What a payment that succeeded brings besides its row. */
export interface PaidDetails {
    paymentMethodRef?: string | null;
    providerSubscriptionId?: string | null;
    /** The payment was closed (failed, canceled) and the provider says it was charged after all */
    closedBefore?: boolean;
}

/** A provider and Tenshi never agree to the second: two ends of a period less than a day apart are the same one. */
const SAME_PERIOD_MS = 86_400_000;

/** Now for [subscription]: while its company is suspended its time stands still, at the moment it was suspended (see resumePausedOwner). */
function clockOfSubscription(subscription: Pick<Subscription, "paused_at">): Date {
    return subscription.paused_at ? new Date(subscription.paused_at) : new Date();
}

/** The time zone of the billing calendar (PLANS.TIMEZONE). */
function timeZone(): string {
    return ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
}

/**
 * The end of one period of [price] that starts at [start]: interval_count x interval; one month
 * for a lifetime price or none (a free plan, an assigned one). Exported for the tests of the calendar.
 */
export function periodEndOf(price: CatalogPrice | null, start: Date): Date {
    return addInterval(start, price?.interval ?? "month", price?.interval ? price.intervalCount : 1, timeZone());
}

/** A prepaid price: the end of its period_count periods from [start] (counted from the same anchor). */
export function prepaidEndOf(price: CatalogPrice, start: Date): Date {
    return addInterval(start, price.interval ?? "month", (price.interval ? price.intervalCount : 1) * (price.periodCount ?? 1), timeZone());
}

/**
 * The time a payment of [price] pays at [now]: after the one [renewed] (the subscription it renews) already has, or from now (null: a purchase).
 * The payment and the quote of a purchase read it here.
 */
export function paidPeriodOf(price: CatalogPrice | null, renewed: Pick<Subscription, "current_period_end" | "expires_at"> | null, now: Date): { start: Date; end: Date } {
    const prepaid = price?.type === "prepaid";
    const until = renewed ? new Date((prepaid ? renewed.expires_at : null) ?? renewed.current_period_end) : now;
    const start = until > now ? until : now;
    return { start, end: price && prepaid ? prepaidEndOf(price, start) : periodEndOf(price, start) };
}

/** Phase 2.1p.2: a period of a complimentary subscription from [start]: one period of its price, never past [expiresAt] (null: no end). */
export function complimentaryPeriodEnd(price: CatalogPrice | null, start: Date, expiresAt: Date | null): Date {
    const end = periodEndOf(price, start);
    return expiresAt && new Date(expiresAt) < end ? new Date(expiresAt) : end;
}

export class SubscriptionService {
    /** The subscriptions of the providers that must not charge any more */
    readonly endings: ProviderEndings;
    /** The credit of the owners */
    readonly credit: OwnerCredit;

    constructor(private readonly repository: SubscriptionRepository = new SubscriptionRepository(),
                /** Whether a provider can charge a saved method (set by the payments module, see registerBilling) */
                private readonly canChargeRecurring: (provider: string) => boolean = () => false,
                private readonly enqueueRenewal: (subscription: Subscription) => Promise<void> = async () => undefined) {
        this.endings = new ProviderEndings(repository);
        this.credit = new OwnerCredit(repository);
    }

    /** The current subscription of the owner of [userId] (the user, or its organization in multi-tenant mode). */
    async current(userId: string): Promise<Subscription | null> {
        return this.repository.currentOf(billingOwnerOf(userId).ownerId);
    }

    /** The plan of the owner of [userId]: the one of its current subscription (when the plan still exists), else the default (null: none). */
    async planCodeOf(userId: string): Promise<string | null> {
        return (await this.planOf(userId)).code;
    }

    /**
     * The plan, the seats and the limits of the owner of [userId] now (see OwnerPlan.ts). 2.1l.2: a client workspace of an agency in "parent"
     * billing has the ones of the agency (its own counters stay its own).
     */
    async planOf(userId: string): Promise<OwnerPlan> {
        return ownerPlanOf(billingOwnerOf(userId).ownerId, this.repository);
    }

    /** The repository (the changes of plan use it, see PlanChangeService.ts). */
    get records(): SubscriptionRepository {
        return this.repository;
    }

    /**
     * Starts the free trial of [planCode] (its price [priceId], or the first price to sell, with
     * trial_days > 0) for the owner of [userId]. ONE trial per owner, ever (table billing_trials,
     * unique owner): canceling and subscribing again, or another plan, never gives a second one; two
     * requests at the same moment give one. null = no trial applies (the owner must pay). [quantity]: the seats of a per-seat price.
     */
    async startTrial(userId: string, planCode: string, context: EventContext = systemContext(),
                     priceId: number | null = null, quantity: number | null = null): Promise<{ subscription: Subscription; events: PendingEvents } | null> {
        const plan = await getPlan(planCode);
        const price = plan ? purchasePrice(plan, priceId) : null;
        if (!plan || !price || price.trialDays <= 0) return null;
        const owner = billingOwnerOf(userId);
        if (owner.tenantId !== null && await ownedByAgency(owner.tenantId)) return null;
        const accountId = await this.trialAccountOf(owner);
        if (await this.repository.hasHadTrial(owner.ownerId, undefined, accountId)) return null;
        const events = new PendingEvents();
        const subscription = await withTransaction(async (manager) => {
            if (await this.repository.currentOf(owner.ownerId, manager)) return null;
            const now = new Date();
            const ends = addDays(now, price.trialDays);
            if (!(await this.repository.insertTrial({ owner_id: owner.ownerId, owner_account_id: accountId, tenant_id: owner.tenantId, user_id: userId, plan_code: planCode,
                                                      price_id: price.id, ends_at: ends, card_mode: "end" }, manager))) {
                return null;
            }
            const draft = this.newSubscription(owner, planCode, price, quantity, "trialing", now, ends, null);
            await this.credit.gather(draft, owner, manager);
            const saved = await this.repository.saveSubscription(draft, manager);
            await manager.query("UPDATE billing_trials SET subscription_id = ? WHERE owner_id = ?", [saved.id, owner.ownerId]);
            await this.startPeriod(saved, manager, events, context);
            return saved;
        });
        if (!subscription) return null;
        events.add("subscription.activated", subscriptionEvent(subscription, context));
        return { subscription, events };
    }

    /**
     * Whether the owner of [userId] may start the free trial of [planCode] now (the plan has a trial, the owner never had one and has
     * no current subscription), with no side effect. The price of the trial, or null. PLANS.TRIAL_PAYMENT_METHOD "start" asks it
     * before it opens a checkout that saves the payment method.
     */
    async trialPriceFor(userId: string, planCode: string, priceId: number | null = null): Promise<CatalogPrice | null> {
        const plan = await getPlan(planCode);
        const price = plan ? purchasePrice(plan, priceId) : null;
        if (!plan || !price || price.trialDays <= 0) return null;
        return (await this.trialAvailable(userId)) ? price : null;
    }

    /**
     * Whether the owner of [userId] still has its free trial to use: it never had one (nor, with PLANS.TRIAL_PER_OWNER_ACCOUNT, any
     * other company of its account) and has no current subscription. The same checks startTrial makes (GET /me/subscription trial_available).
     */
    async trialAvailable(userId: string): Promise<boolean> {
        const owner = billingOwnerOf(userId);
        // A workspace its agency still owns (covered by it, or paying for itself) has no free trial of its own: the agency may give a coupon
        if (owner.tenantId !== null && await ownedByAgency(owner.tenantId)) return false;
        if (await this.repository.hasHadTrial(owner.ownerId, undefined, await this.trialAccountOf(owner))) return false;
        return (await this.repository.currentOf(owner.ownerId)) === null;
    }

    /** The account whose trial counts for [owner] (PLANS.TRIAL_PER_OWNER_ACCOUNT: creating more companies never gives more trials), or null. */
    private async trialAccountOf(owner: BillingOwner, manager?: EntityManager): Promise<string | null> {
        return ConfigManager.getInstance().getConfig().PLANS.TRIAL_PER_OWNER_ACCOUNT ? this.repository.accountOf(owner, manager) : null;
    }

    /**
     * A payment of purpose "trial_setup" succeeded (called inside the transaction of the payment): the payment method is saved and the
     * free trial starts, with the mode "start" stored on the trial. The trial is recorded once per owner (and account) like any other:
     * when it was taken meanwhile nothing starts and rejected is true (the caller ends the provider's subscription, if it made one).
     */
    async applyTrialSetup(payment: Payment, manager: EntityManager, details: { paymentMethodRef?: string | null; providerSubscriptionId?: string | null } = {},
                          context: EventContext = systemContext()): Promise<{ subscription: Subscription | null; events: PendingEvents; rejected: boolean }> {
        const events = new PendingEvents();
        const plan = await getPlan(payment.plan_code);
        const price = plan ? ((await getPrice(payment.price_id)) ?? purchasePrice(plan)) : null;
        if (!plan || !price || !payment.plan_code || price.trialDays <= 0) return { subscription: null, events, rejected: true };
        const owner = ownerOfPaid(payment);
        const accountId = await this.trialAccountOf(owner, manager);
        if (await this.repository.hasHadTrial(owner.ownerId, manager, accountId) || await this.repository.currentOf(owner.ownerId, manager)) {
            return { subscription: null, events, rejected: true };
        }
        const now = new Date();
        const ends = addDays(now, price.trialDays);
        if (!(await this.repository.insertTrial({ owner_id: owner.ownerId, owner_account_id: accountId, tenant_id: owner.tenantId, user_id: payment.user_id,
                                                  plan_code: payment.plan_code, price_id: price.id, ends_at: ends, card_mode: "start" }, manager))) {
            return { subscription: null, events, rejected: true };
        }
        const draft = this.newSubscription(owner, payment.plan_code, price, payment.quantity, "trialing", now, ends, payment.provider);
        draft.payment_method_ref = details.paymentMethodRef ?? null;
        draft.provider_subscription_id = details.providerSubscriptionId ?? null;
        await this.credit.gather(draft, owner, manager);
        const saved = await this.repository.saveSubscription(draft, manager);
        await manager.query("UPDATE billing_trials SET subscription_id = ? WHERE owner_id = ?", [saved.id, owner.ownerId]);
        await this.startPeriod(saved, manager, events, context);
        events.add("subscription.activated", subscriptionEvent(saved, context));
        return { subscription: saved, events, rejected: false };
    }

    /**
     * A payment of a plan succeeded (called inside the transaction of the payment). What it does is decided by paymentEffect: what the owner has
     * renews the current subscription (recurring: one more period from its end, or from now when it already ended; prepaid: period_count more
     * periods of what is paid); another plan, or another price of the same one, ends the current one and starts the new one now, with the credit
     * of the owner and what was not used of the one it leaves. A change of plan (purpose "change") applies the change it paid (PlanChangeService),
     * from now; more seats on the same price, without moving the dates (applyPaidSeats). The coupon of the payment counts one use. What cannot be
     * given any more, or what the owner decided otherwise since, is kept as a credit (see whyUndeliverable).
     */
    async applySucceededPayment(payment: Payment, manager: EntityManager, details: PaidDetails = {},
                                context: EventContext = systemContext()): Promise<{ subscription: Subscription | null; events: PendingEvents }> {
        const events = new PendingEvents();
        const owner = ownerOfPaid(payment);
        const current = await this.repository.currentOf(owner.ownerId, manager);
        const { now, pausedAt } = await this.clockOf(owner, current);
        const plan = await getPlan(payment.plan_code);
        const change = payment.purpose === "change" ? await this.repository.findChangeOfPayment(payment, manager) : null;
        // The price it paid, or the price to sell of its plan (payments made before 2.0)
        const price = plan ? (await getPrice(payment.price_id)) ?? purchasePrice(plan) : null;
        // 2.1r: the seats it paid (null: its price is not per seat)
        const quantity = chargedSeats(price, payment.quantity ?? current?.quantity);
        const effect = payment.purpose === "change" ? null : await this.effectOf(payment, current, { price, quantity }, details.closedBefore === true, now, manager);
        const why = plan && payment.plan_code ? await this.whyUndeliverable(payment, owner, change, current, effect, now, manager) : "its plan does not exist any more";
        if (!plan || !payment.plan_code || why) {
            return this.keepAsCredit(payment, owner, String(why), manager, context, { change, providerSubscriptionId: details.providerSubscriptionId ?? null });
        }
        // 2.1r: more seats on the same price: the period in course goes on (no new dates, no new period)
        if (current && change?.added_seats_until) return this.applyPaidSeats(payment, change, current, manager, details, context);

        let subscription: Subscription;
        let kind: "subscription.renewed" | "subscription.activated" | "subscription.changed";
        let periodStarted = true;
        // What this payment pays: the new period of the subscription, or every period of a prepaid one
        let paidFrom: Date | null = null;
        let paidTo: Date | null = null;
        // What is left of the credit its change counted
        let changeCredit = 0;
        // 2.1p.2: the first paid period of a free trial (the notice "your plan is active" goes then)
        const fromTrial = current?.status === "trialing";
        if (current && change) {
            // An upgrade paid now: the new price starts now, for one period. One paid days after it was asked starts when it is paid, and what
            // was paid meanwhile for the time it replaces (a renewal that its credit did not count) is given back too
            changeCredit = await this.creditOfChange(current, { credit: Number(change.credit), left: 0, asked: new Date(change.effective_at), since: new Date(change.created_date), upTo: change.paid_up_to ?? null }, manager);
            if (changeCredit < Number(change.credit) - 1) {
                tellPlatform("applySucceededPayment", "SubscriptionService", `The change of plan ${change.id} (payment ${payment.reference}) counted a credit of ${change.credit} ${payment.currency} (minor units), ` +
                    `and ${Number(change.credit) - changeCredit} of it was refunded while it waited for its payment: the owner has the new plan for less than it costs`, { payment, reason: "paid_less" });
            }
            await this.giveBack(current, await this.unusedAfterChange(current, change, now, manager), manager);
            subscription = Object.assign(current, { plan_code: payment.plan_code, price_id: price?.id ?? null, quantity, status: "active",
                current_period_start: now, current_period_end: periodEndOf(price, now), past_due_since: null, scheduled_price_id: null, scheduled_quantity: null });
            await this.repository.cancelScheduledChanges(current.id, manager);
            change.effective_at = new Date();
            await this.repository.saveChange({ ...change, status: "applied", payment_id: payment.id || change.payment_id }, manager);
            kind = "subscription.changed";
        } else if (current && effect === "renews") {
            // The renewal of the current subscription, whatever plan the payment carries: the next period can be the one of a downgrade
            // that was waiting for the end of the period (the customer pays what the notice said), and that never starts a new subscription
            kind = "subscription.renewed";
            subscription = current;
            // The provider that renewed it by itself did not make this charge: it must not charge the same plan again
            await this.leaveProvider(current, details.providerSubscriptionId ?? null, manager);
            // A trial that is paid in another currency: its credit stays in the one it has
            await this.credit.leave(current, owner, price?.currency ?? null, manager);
            // The period paid before was the one of a downgrade that waits for its start: this payment is the period after it, so the
            // downgrade is applied first (it starts its period, with its credits) and this one renews the plan it left
            const waiting = current.scheduled_price_id ? await this.repository.scheduledChangeOf(current.id, manager, true) : null;
            if (waiting && scheduledChangePaid(current, waiting)) await this.applyPaidChange(current, waiting, manager, events, context);
            const paysScheduled = payment.purpose === "renewal" && price?.type === "recurring" && current.scheduled_price_id !== null && price.id === current.scheduled_price_id
                && quantity === chargedSeats(price, current.scheduled_quantity);
            let deferred = false;
            const pays = paidPeriodOf(price, current, now);
            if (paysScheduled && pays.start > now) {
                // The next period of a downgrade is paid before the current one ends: the customer keeps the plan it has until the old end
                // (it paid for it), the paid period starts there and the downgrade is applied then (applyPaidScheduledChanges), with the
                // credits of the new plan. Nothing starts now: no credits are given for a period that has not begun
                Object.assign(current, { current_period_start: pays.start, current_period_end: pays.end });
                periodStarted = false;
                deferred = true;
            } else if (paysScheduled) {
                // The old end already passed (a late payment): the downgrade starts with this period, now
                Object.assign(current, { scheduled_price_id: null, scheduled_quantity: null });
                await this.repository.cancelScheduledChanges(current.id, manager, "applied");
                Object.assign(current, { current_period_start: pays.start, current_period_end: pays.end });
            } else if (price?.type === "prepaid") {
                // N more periods after what is paid; a new period starts now only when the last one ended
                paidFrom = pays.start;
                current.expires_at = paidTo = pays.end;
                current.expiry_notified_at = null;
                periodStarted = new Date(current.current_period_end) <= now || current.status !== "active";
                if (periodStarted) Object.assign(current, { current_period_start: now, current_period_end: this.cappedPeriodEnd(current, price, now) });
            } else {
                Object.assign(current, { current_period_start: pays.start, current_period_end: pays.end });
                // Paid before the end of the period in course: the new period starts when its date comes (startDuePeriods), never at the payment
                // (no row, no billing.period_started, no credits now: the customer could change plan before it and get the money back)
                periodStarted = pays.start <= now;
                const has = await getPrice(current.price_id);
                if (!periodStarted && current.status !== "trialing" && (quantity !== chargedSeats(has, current.quantity) || (price && has && price.id !== has.id))) {
                    // The paid downgrade that waited took its place just now, and this payment is of the plan it had before: what it has stays until
                    // the end it already paid, and what this payment paid starts with its period
                    await this.deferPaidSeats(current, payment, price, quantity, pays.start, manager);
                    deferred = true;
                } else if (current.scheduled_price_id !== null) {
                    // It paid the plan it has, not the change that waits: that change now waits for the end of the period just paid
                    await this.repository.moveScheduledChanges(current.id, new Date(current.current_period_end), manager);
                }
            }
            // A saved method is of the provider that saved it
            if (payment.provider && payment.provider !== current.provider) current.payment_method_ref = null;
            // A payment with no provider (a charge of 0) keeps the provider the subscription has: its saved method still renews it
            Object.assign(current, { status: "active", past_due_since: null, cancel_at_period_end: false, canceled_at: null, cancel_reason: null, cancel_comment: null,
                                     provider: payment.provider ?? current.provider });
            if (!deferred) Object.assign(current, { plan_code: payment.plan_code, price_id: price?.id ?? current.price_id, quantity });
            await this.credit.gather(current, owner, manager);
        } else {
            // Phase 2.1p.2: a purchase replaces a complimentary plan (even of the same plan): the paid one starts now, like any other change
            if (current) {
                // What was paid for the plan it leaves and was not used is a credit of the owner
                await this.giveBack(current, await this.unusedOf(current, now, manager), manager);
                await this.end(current, "canceled", manager, events, context, null, "plan_replaced");
            }
            kind = "subscription.activated";
            subscription = this.newSubscription(owner, payment.plan_code, price, quantity, "active", now, periodEndOf(price, now), payment.provider);
            // Its company is suspended: its time starts to run the day it is reactivated (resumePausedOwner)
            if (pausedAt) Object.assign(subscription, { paused_at: pausedAt, created_date: new Date(), updated_date: new Date() });
            if (current) subscription.replaces_subscription_id = current.id;
            if (price?.type === "prepaid") {
                paidFrom = now;
                subscription.expires_at = paidTo = paidPeriodOf(price, null, now).end;
                subscription.current_period_end = this.cappedPeriodEnd(subscription, price, now);
            }
            await this.credit.gather(subscription, owner, manager);
        }
        // The method that paid a change is only of the subscription when the same provider charges it
        if (details.paymentMethodRef && (!change || payment.provider === subscription.provider)) subscription.payment_method_ref = details.paymentMethodRef;
        if (details.providerSubscriptionId) subscription.provider_subscription_id = details.providerSubscriptionId;
        // The credit of the owner that this charge used leaves the balance (what the coupon does not explain)
        const listTotal = price ? periodTotal(price, quantity) : 0;
        const creditUsed = change ? 0 : Math.min(Math.max(0, listTotal - Number(payment.discount_amount ?? 0) - Number(payment.amount)), Number(subscription.credit_balance ?? 0));
        if (creditUsed > 0) subscription.credit_balance = Number(subscription.credit_balance) - creditUsed;
        // Saved before the event: a new subscription gets its id here
        const saved = await this.repository.saveSubscription(subscription, manager);
        // A change was paid with its charge and with what was left of the plan before it (its credit, which had been paid)
        if (price) {
            await this.writePaid(saved, { total: listTotal, paid: Number(payment.amount) + (change ? changeCredit : creditUsed), paymentId: payment.id || null,
                                          start: paidFrom ?? new Date(saved.current_period_start), end: paidTo ?? new Date(saved.current_period_end) }, now, manager);
        }
        if (periodStarted) await this.startPeriod(saved, manager, events, context);
        if (payment.coupon_redemption_id) await this.useCoupon(payment.coupon_redemption_id, manager);
        if (kind === "subscription.changed" && change) {
            events.add("subscription.changed", { ...subscriptionEvent(saved, context), changeId: change.id, fromPriceId: change.from_price_id,
                toPriceId: change.to_price_id, ...changedSeats(change), kind: change.kind, status: "applied", credit: Number(change.credit), charge: Number(change.charge),
                effectiveAt: new Date(change.effective_at).toISOString() });
        } else if (kind === "subscription.renewed" && fromTrial) {
            events.add(kind, { ...subscriptionEvent(saved, context), fromTrial: true });
        } else {
            events.add(kind, subscriptionEvent(saved, context));
        }
        return { subscription: saved, events };
    }

    /**
     * The time of [owner] for what is paid: now, or the moment its company was suspended ([pausedAt]), because from then on its time stands still.
     * Reactivating moves the dates forward by the time it was suspended (resumePausedOwner), so what was paid meanwhile loses and wins no day.
     */
    private async clockOf(owner: BillingOwner, current: Subscription | null): Promise<{ now: Date; pausedAt: Date | null }> {
        if (current?.paused_at) return { now: clockOfSubscription(current), pausedAt: new Date(current.paused_at) };
        const now = new Date();
        return { now, pausedAt: owner.tenantId !== null && (await this.repository.organizationOf(owner.tenantId))?.status === "suspended" ? now : null };
    }

    /**
     * Whether buying [price] of [planCode] pays one more period of [current], and starts no other subscription (see PaymentEffect.ts): the same price.
     * Another way to pay the same plan (prepaid, each month, for life, another currency) starts again, and what was not used is a credit.
     */
    async renewsCurrent(current: Subscription | null, planCode: string | null, price: CatalogPrice | null): Promise<boolean> {
        return buysNextPeriod(current, await getPrice(current?.price_id ?? null), planCode, price);
    }

    /** SubscriptionError("lifetime_plan") when [owner] already has [planCode] for life: there is nothing to pay for it any more, and buying it in another way would make it end. */
    async assertNotForLife(owner: BillingOwner, planCode: string): Promise<void> {
        const current = await this.repository.currentOf(owner.ownerId);
        if (!current || current.complimentary || current.plan_code !== planCode || (await getPrice(current.price_id))?.type !== "lifetime") return;
        throw new SubscriptionError("lifetime_plan", "This plan was already paid for life: there is nothing to buy");
    }

    /** Whether the charge of 0 with [key] was already made: the same request again answers it. */
    async hasFreeCharge(key: string): Promise<boolean> {
        return (await this.repository.findFreeCharge(key)) !== null;
    }

    /** What [payment] (not of a change), which paid [bought], does to [current] (see PaymentEffect.ts). [closedBefore]: it was closed, and the provider says it was charged after all. */
    private async effectOf(payment: Payment, current: Subscription | null, bought: { price: CatalogPrice | null; quantity: number | null }, closedBefore: boolean, now: Date,
                           manager: EntityManager): Promise<PaymentEffect> {
        // A charge of 0 (no payment) is decided and applied at once: nothing can happen in between
        const decidedSince = current !== null && Number(payment.id) > 0 ? await this.repository.decidedSince(current, payment, manager) : null;
        const lengthOf = (price: CatalogPrice) => (price.type === "prepaid" ? prepaidEndOf(price, now) : periodEndOf(price, now)).getTime() - now.getTime();
        const purpose = await this.boughtOnTrial(payment, current, bought.price, manager) ? "subscription" : payment.purpose;
        const effect = paymentEffect({ plan_code: payment.plan_code, subscription_id: payment.subscription_id, purpose }, current, await getPrice(current?.price_id ?? null), bought, decidedSince, lengthOf);
        // Its owner had given it up, and took what it has since
        const since = current !== null && (decidedSince !== null || new Date(current.created_date) > new Date(payment.created_date));
        return effect === "replaces" && closedBefore && since ? "late" : effect;
    }

    /**
     * Whether [payment], written as a renewal of [current], really bought another price of its plan during its free trial: it was written that way
     * before 2.1v.3, and it may have been waiting for its money since. A renewal is of the price it has, or of one it changed to or was going to.
     */
    private async boughtOnTrial(payment: Payment, current: Subscription | null, price: CatalogPrice | null, manager: EntityManager): Promise<boolean> {
        return current !== null && price !== null && Number(payment.id) > 0 && payment.purpose === "renewal" && Number(payment.subscription_id) === Number(current.id)
            && payment.plan_code === current.plan_code && price.id !== Number(current.price_id ?? price.id) && !(await this.repository.hadPrice(current.id, price.id, manager));
    }

    /**
     * Why what [payment] bought cannot be given any more (then its money is a credit of the owner), or null when it can: the company closed,
     * its change or its seats came too late or no longer fit, the owner has another plan, price or number of seats since ([effect] late), or the
     * credit that paid the rest of it was used meanwhile.
     */
    private async whyUndeliverable(payment: Payment, owner: BillingOwner, change: SubscriptionChange | null, current: Subscription | null, effect: PaymentEffect | null, now: Date,
                                   manager: EntityManager): Promise<string | null> {
        if (owner.tenantId !== null && (await this.repository.organizationOf(owner.tenantId))?.status === "closed") return "its company is closed";
        if (payment.purpose === "change") {
            if (!change) return "its change of plan does not exist any more";
            return await this.changeStillApplies(change, current, now, manager) ? null : "its change of plan can no longer be applied";
        }
        if (effect === "late") return "its owner has another plan, another price or another number of seats since it was asked";
        return await this.creditIsGone(payment, owner, current, effect, now, manager) ? "the credit of its owner that paid the rest of the price had already paid something else" : null;
    }

    /**
     * Whether [payment] counted on a credit of the owner that is not there any more: two payments were opened with the same credit (each one was
     * lower because of it), and the other one was paid first. The credit pays once.
     */
    private async creditIsGone(payment: Payment, owner: BillingOwner, current: Subscription | null, effect: PaymentEffect | null, now: Date, manager: EntityManager): Promise<boolean> {
        const price = await getPrice(payment.price_id);
        if (!price) return false;
        const needed = periodTotal(price, chargedSeats(price, payment.quantity ?? current?.quantity)) - Number(payment.discount_amount ?? 0) - Number(payment.amount);
        if (needed <= 0) return false;
        let has = (await this.repository.creditRowsOf(owner, price.currency, manager)).reduce((sum, row) => sum + row.credit, 0);
        // A purchase that replaces the current plan gives back what was not used of it, and that pays too
        if (has < needed && current && effect === "replaces" && (await getPrice(current.price_id))?.currency === price.currency) {
            has += creditOf(await this.unusedOf(current, now, manager));
        }
        return has < needed;
    }

    /**
     * Whether the paid [change] can still be applied to [current]: the subscription it was asked for runs, the time its added seats pay is not
     * over, and it still starts from what it counted: the price and the seats the subscription has now, with nothing changed since. Two changes can
     * be paid for the same starting point (one was released, because its payment failed or was canceled, and then the provider says it was
     * charged): the first one that arrives applies, and the money of the other one is a credit.
     */
    private async changeStillApplies(change: SubscriptionChange, current: Subscription | null, now: Date, manager: EntityManager): Promise<boolean> {
        if (!current || current.id !== Number(change.subscription_id) || current.complimentary) return false;
        if (change.added_seats_until && (new Date(change.added_seats_until) <= now || Number(current.price_id) !== Number(change.to_price_id))) return false;
        return (change.status === "pending_payment" || change.status === "failed" || change.status === "canceled") && Number(current.price_id) === Number(change.from_price_id)
            && Number(current.quantity ?? 0) === Number(change.from_quantity ?? 0) && !(await this.repository.changedAfter(current.id, change.id, manager));
    }

    /**
     * The money of [payment] came in and what it bought cannot be given ([why]): it is a credit of its owner, for the next charges, and an
     * error log tells the platform. Its change (when it paid one) is canceled, and the subscription the provider opened or charged
     * ([about.providerSubscriptionId], of [about.subscriptionId]) is ended there. Answers the subscription that keeps the credit, for a payment
     * that had none.
     */
    async keepAsCredit(payment: Payment, owner: BillingOwner, why: string, manager: EntityManager, context: EventContext = systemContext(),
                       about: { change?: SubscriptionChange | null; providerSubscriptionId?: string | null; subscriptionId?: number | null } = {}):
        Promise<{ subscription: Subscription | null; events: PendingEvents }> {
        const events = new PendingEvents();
        const amount = Number(payment.amount);
        const kept = amount > 0 ? await this.credit.give(owner, payment.currency, amount, payment, manager) : null;
        if (kept) await this.credit.cameFrom([{ paymentId: payment.id, amount }], manager);
        if (about.providerSubscriptionId && payment.provider) {
            await this.endings.require(payment.provider, about.providerSubscriptionId, about.subscriptionId ?? kept?.id ?? null, manager);
        }
        if (amount > 0) {
            tellPlatform("keepAsCredit", "SubscriptionService", `The payment ${payment.id} (${payment.reference}) was charged by ${payment.provider}` +
                `${about.providerSubscriptionId ? ` (${about.providerSubscriptionId})` : ""} but nothing could be given for it: ${why}. ` +
                (kept ? `Its ${amount} ${payment.currency} (minor units) are a credit of its owner, in the subscription ${kept.id}` : "Its price does not exist any more, so it has no credit to go to: refund it"),
                { payment, reason: kept ? "kept_as_credit" : "no_credit" });
        }
        if (kept && isCurrent(kept)) {
            // The next charge is lower now: a provider that renews it by itself would charge all of it
            const release = async () => (await this.releaseProviderForDiscount(await this.repository.findSubscription(kept.id), context)).publish();
            if (!runAfterCommit(release)) await release();
        }
        const { change } = about;
        if (change) {
            await this.repository.saveChange({ ...change, status: "canceled", payment_id: payment.id || change.payment_id }, manager);
            const asked = await this.repository.findSubscription(Number(change.subscription_id), manager);
            if (asked) events.add("subscription.change_canceled", { ...subscriptionEvent(asked, context), changeId: change.id, toPriceId: change.to_price_id, fromPriceId: change.from_price_id, ...changedSeats(change) });
        }
        return { subscription: payment.subscription_id ? null : kept, events };
    }

    /** [subscription] (locked; the caller saves it) is not renewed any more by the provider that renewed it by itself, unless it is [keeps]: it is ended there. */
    private async leaveProvider(subscription: Subscription, keeps: string | null, manager: EntityManager): Promise<void> {
        const id = subscription.provider_subscription_id;
        if (!subscription.provider || !id || id === keeps) return;
        await this.endings.require(subscription.provider, id, subscription.id, manager);
        Object.assign(subscription, { provider_subscription_id: null, provider_paused_at: null });
    }

    //*************************************** */
    //   What was really paid (ADR 0033, see PaidPeriods.ts)
    //*************************************** */

    /**
     * The period that starts now in [subscription] (saved) was paid with [paid], in minor units ([paymentId]: the payment; null: no charge).
     * [waived]: the part of its price that was too small to be charged, which the next raise of seats of the period pays.
     */
    async periodPaid(subscription: Subscription, paymentId: number | null, paid: number, manager: EntityManager, waived: number = 0): Promise<void> {
        const price = await getPrice(subscription.price_id);
        if (!price) return;
        const dates = { start: new Date(subscription.current_period_start), end: new Date(subscription.current_period_end) };
        const base = await this.writePaid(subscription, { total: periodTotal(price, subscription.quantity) - waived, paid, paymentId, ...dates }, new Date(), manager);
        if (waived > 0) await this.repository.addPeriodPayment({ subscriptionId: subscription.id, periodPaymentId: base, paymentId: null, amount: waived, paid: 0, ...dates }, manager);
    }

    /**
     * Writes the row of a period that was paid. Before its start (the next period, paid early) the period in course has its own row: one that
     * had none (a free trial) gets one that says nothing was paid for it, so the order of the rows is always the order of the periods.
     */
    private async writePaid(subscription: Subscription, row: { total: number; paid: number; paymentId: number | null; start: Date; end: Date }, now: Date, manager: EntityManager): Promise<number> {
        if (row.start > now && (await this.repository.paidPeriods(subscription.id, manager)).length === 0) {
            await this.repository.addPeriodPayment({ subscriptionId: subscription.id, paymentId: null, amount: row.total, paid: 0, start: now, end: row.start }, manager);
        }
        return this.repository.addPeriodPayment({ subscriptionId: subscription.id, paymentId: row.paymentId, amount: row.total, paid: row.paid, start: row.start, end: row.end }, manager);
    }

    /**
     * [refunded] of [payment] (locked by the caller) went back to who paid it, in the transaction of the refund: what of it had become a credit of its
     * owner is taken from the balance (OwnerCredit.takeBack). What the owner already used is not: the platform is told, a person decides.
     */
    async paymentRefunded(payment: Payment, refunded: number, manager: EntityManager): Promise<void> {
        const { taken, used } = await this.credit.takeBack(payment, refunded, manager);
        if (used <= 0) return;
        tellPlatform("paymentRefunded", "SubscriptionService", `The payment ${payment.id} (${payment.reference}) was refunded ${refunded} ${payment.currency} (minor units) and ${used} of them had already paid ` +
            `something else as a credit of its owner (${taken} were taken back from its balance): the owner has both`, { payment, reason: "refund_spent" });
    }

    /** [unused] (what was paid and not used of the plan [subscription] leaves; the caller saves it) is a credit of its owner. A refund of what paid it takes it back. */
    private async giveBack(subscription: Subscription, unused: CreditSource[], manager: EntityManager): Promise<void> {
        subscription.credit_balance = Number(subscription.credit_balance ?? 0) + creditOf(unused);
        await this.credit.cameFrom(unused, manager);
    }

    /**
     * [counted.credit] is what a change of [subscription] (before its dates move) counted at [counted.asked] of what was not used: [counted.left] of it
     * goes to the balance, and the rest paid the new plan. Writes the payments it came from (a refund of one of them takes it back, or says what was
     * used). Answers what of that credit is still there: less when one of those payments was refunded since ([counted.since], the day it was really
     * asked: [counted.asked] moves with the dates of a suspension), while the change waited for its own.
     */
    async creditOfChange(subscription: Subscription, counted: { credit: number; left: number; asked: Date; since: Date; upTo: number | null }, manager: EntityManager): Promise<number> {
        if (counted.credit <= 0 || counted.upTo === null) return counted.credit;
        const periods = await this.repository.paidPeriods(subscription.id, manager);
        const found = sourcesOf(unusedParts(periods, new Date(subscription.current_period_start), new Date(subscription.current_period_end), counted.asked, 0, counted.upTo), counted.credit);
        await this.credit.cameFrom(found, manager, counted.left);
        const payments = periods.flatMap(period => period.map(part => part.paymentId)).filter((id): id is number => id !== null);
        return await this.repository.refundedSince(payments, counted.since, manager) ? Math.min(counted.credit, creditOf(found)) : counted.credit;
    }

    /** What was paid for [subscription] and is not used at [now], when a purchase replaces it. A lifetime one has no unused part. */
    private async unusedOf(subscription: Subscription, now: Date, manager: EntityManager): Promise<CreditSource[]> {
        const price = subscription.complimentary ? null : await getPrice(subscription.price_id);
        if (!price || price.type === "lifetime") return [];
        const periods = await this.repository.paidPeriods(subscription.id, manager);
        const last: PaidPeriod | undefined = periods[periods.length - 1];
        if (!last) return [];
        // A prepaid one: its last payment pays until expires_at, whatever the period in course is
        const prepaidEnd = price.type === "prepaid" && subscription.expires_at ? new Date(subscription.expires_at) : null;
        return prepaidEnd ? unusedParts(periods, new Date(prepaidEnd.getTime() - last[0].ms), prepaidEnd, now)
            : unusedParts(periods, new Date(subscription.current_period_start), new Date(subscription.current_period_end), now);
    }

    /**
     * What was paid for [current] after its [change] was asked, and the change replaces: a renewal paid while the change waited for its own
     * payment. Its credit counted the rows up to paid_up_to. A change asked before 2.1v does not say it: then, the period that started after it.
     */
    private async unusedAfterChange(current: Subscription, change: SubscriptionChange, now: Date, manager: EntityManager): Promise<CreditSource[]> {
        const unknown = change.paid_up_to === null || change.paid_up_to === undefined;
        if (unknown && new Date(current.current_period_start) <= new Date(change.effective_at)) return [];
        return unusedParts(await this.repository.paidPeriods(current.id, manager), new Date(current.current_period_start), new Date(current.current_period_end), now,
            unknown ? 0 : Number(change.paid_up_to));
    }

    /**
     * 2.1r: more seats on the price [subscription] already has apply now (the caller locked its row and saves the change). The dates of the
     * period do not move and no period starts (so no credits of the plan are given again); the recorded period gets the new seats, and what
     * was paid for them is written with it ([money]: what they are worth, see owed of ChangeDecision, and the payment; null: too small to be
     * charged, so the next raise pays it). A next period that was already paid on its own (with other seats, or at another price) keeps what
     * was paid for it: its change waits for its date. Any other change that waited is replaced, as with every change.
     */
    async addSeats(subscription: Subscription, change: Pick<SubscriptionChange, "to_quantity" | "added_seats_until" | "user_id"> & { effective_at?: Date }, manager: EntityManager,
                   money: { paymentId: number | null; owed: number }): Promise<Subscription> {
        const now = clockOfSubscription(subscription);
        const nextStart = new Date(subscription.current_period_start);
        const had = subscription.quantity;
        const waiting = nextStart > now && subscription.scheduled_price_id ? await this.repository.scheduledChangeOf(subscription.id, manager, true) : null;
        const waitingPaid = scheduledChangePaid(subscription, waiting);
        // What was paid ends where the paid next period starts: that period was not part of this charge
        const nextApart = nextStart > now && nextStart.getTime() >= new Date(change.added_seats_until as Date).getTime();
        await this.seatsPaid(subscription, change, waitingPaid ? subscription.scheduled_quantity : had, nextStart > now && !nextApart, money, now, manager);
        subscription.quantity = change.to_quantity;
        if (nextApart) {
            if (!waitingPaid) {
                // It was paid while this change waited for its payment, with the seats the company had
                await this.deferPaidSeats(subscription, { id: 0, user_id: change.user_id }, await getPrice(subscription.price_id), had, nextStart, manager);
            }
        } else {
            await this.repository.cancelScheduledChanges(subscription.id, manager);
            Object.assign(subscription, { scheduled_price_id: null, scheduled_quantity: null });
        }
        await this.repository.setSeatsInCourse(subscription.id, now, subscription.quantity, manager);
        return this.repository.saveSubscription(subscription, manager);
    }

    /**
     * Writes what was paid for added seats (before [subscription] takes them): a row with the period in course and, when the charge paid the next
     * period too ([nextToo], which had [nextHad] seats), one with that period. The earlier raises that were too small to be charged are paid by
     * this payment. Seats that were paid days after they were asked (a bank transfer) were not there those days: that part is a credit.
     */
    private async seatsPaid(subscription: Subscription, change: { to_quantity: number | null; effective_at?: Date }, nextHad: number | null, nextToo: boolean,
                            money: { paymentId: number | null; owed: number }, now: Date, manager: EntityManager): Promise<void> {
        const price = await getPrice(subscription.price_id);
        if (!price) return;
        const window = { start: new Date(subscription.current_period_start), end: new Date(subscription.current_period_end) };
        const ahead = window.start > now;
        const periods = await this.repository.paidPeriods(subscription.id, manager);
        const last: PaidPeriod | undefined = periods[periods.length - 1];
        const inCourse = ahead ? periods[periods.length - 2] ?? last : last;
        const waived = [waivedOf(inCourse), ...(last !== inCourse ? [waivedOf(last)] : [])];
        const end = ahead ? window.start : window.end;
        const nextPart = nextToo ? Math.max(0, periodTotal(price, change.to_quantity) - periodTotal(price, nextHad)) : 0;
        let part = Math.max(0, money.owed - waived.reduce((sum, item) => sum + item.amount, 0) - nextPart);
        let start = now;
        if (money.paymentId !== null && change.effective_at) {
            const asked = new Date(change.effective_at);
            const gone = part - unusedCredit(part, asked, end, now);
            if (gone > 0 && gone >= minProratedCharge(price.currency)) {
                await this.giveBack(subscription, [{ paymentId: money.paymentId, amount: gone }], manager);
                part -= gone;
            } else {
                start = asked;
            }
        }
        const base = inCourse?.[0].id
            ?? await this.repository.addPeriodPayment({ subscriptionId: subscription.id, paymentId: null, amount: periodTotal(price, subscription.quantity), paid: 0, ...window }, manager);
        const write = async (periodPaymentId: number, amount: number, from: Date, to: Date) => {
            if (amount <= 0) return;
            await this.repository.addPeriodPayment({ subscriptionId: subscription.id, periodPaymentId, paymentId: money.paymentId, amount, paid: money.paymentId === null ? 0 : amount,
                                                     start: from, end: to }, manager);
        };
        await write(base, part, start, end);
        await write(last?.[0].id ?? base, nextPart, end, window.end);
        if (money.paymentId !== null) await this.repository.payWaived(waived.flatMap(item => item.ids), money.paymentId, manager);
    }

    /**
     * The payment of added seats succeeded (inside its transaction): they apply to [current], the time they paid still runs (one that arrived
     * too late, a bank transfer approved days after, is a credit: see changeStillApplies).
     */
    private async applyPaidSeats(payment: Payment, change: SubscriptionChange, current: Subscription, manager: EntityManager, details: PaidDetails,
                                 context: EventContext): Promise<{ subscription: Subscription | null; events: PendingEvents }> {
        const events = new PendingEvents();
        if (details.paymentMethodRef && payment.provider === current.provider) current.payment_method_ref = details.paymentMethodRef;
        const saved = await this.addSeats(current, change, manager, { paymentId: payment.id || null, owed: Number(change.charge) });
        await this.repository.saveChange({ ...change, payment_id: payment.id || change.payment_id, status: "applied" }, manager);
        events.add("subscription.changed", { ...subscriptionEvent(saved, context), changeId: change.id, fromPriceId: change.from_price_id, toPriceId: change.to_price_id,
            ...changedSeats(change), kind: change.kind, status: "applied", credit: Number(change.credit), charge: Number(change.charge),
            effectiveAt: new Date(change.effective_at).toISOString() });
        return { subscription: saved, events };
    }

    /**
     * A charge that came to 0 (a coupon of 100 %, or the credit of the owner covers it): it works as
     * a payment that succeeded, without a payment row (nothing to charge at a provider). [quantity]: the seats of a per-seat price.
     */
    async applyFreeCharge(owner: BillingOwner, planCode: string, price: CatalogPrice, quantity: number | null, purpose: "subscription" | "renewal",
                          discount: number, redemptionId: number | null, context: EventContext = systemContext(),
                          subscriptionId: number | null = null, request: FreeChargeRequest):
        Promise<{ subscription: Subscription | null; events: PendingEvents; again: boolean }> {
        // [subscriptionId]: the subscription a renewal pays (it renews that one, whatever plan the charge carries); the credit it uses leaves its balance
        const free = Object.assign(new Payment(), {
            id: 0, user_id: owner.userId, organization_id: owner.tenantId, plan_code: planCode, price_id: price.id, quantity: chargedSeats(price, quantity), amount: 0,
            discount_amount: discount, coupon_redemption_id: redemptionId, purpose, provider: null, currency: price.currency, subscription_id: subscriptionId,
        });
        const amount = periodTotal(price, quantity);
        const applied = await withTransaction(async (manager) => {
            // The key first: the unique index decides which of two requests with the same key renews; the other one answers the first
            const now = new Date();
            const claimed = await this.repository.claimFreeCharge({
                tenant_id: owner.tenantId, owner_id: owner.ownerId, user_id: request.userId, purpose, plan_code: planCode, price_id: price.id,
                amount, discount, credit: Math.max(0, amount - discount), idempotency_key: request.key, request_hash: request.hash,
                subscription_id: subscriptionId, period_start: now, period_end: now,
            }, manager);
            if (claimed === null) return null;
            const result = await this.applySucceededPayment(free, manager, {}, context);
            // Nothing was started, and everything here is undone: the credit paid something else at this same moment, or the plan is gone
            if (!result.subscription) throw new SubscriptionError("invalid_request", "Nothing was charged: your credit or the plan changed at this moment. Check the amount and try again");
            await this.repository.completeFreeCharge(claimed, result.subscription.id, new Date(result.subscription.current_period_start), new Date(result.subscription.current_period_end), manager);
            return result;
        });
        if (applied) return { ...applied, again: false };
        // Another request with the same key got there first (at the same moment, or earlier): this one answers it and applies nothing
        await this.answerFreeCharge(request.key, request.hash);
        return { subscription: null, events: new PendingEvents(), again: true };
    }

    /**
     * The Idempotency-Key [key] of a charge of 0 that was already made: its row, or null when the key has none. The same key with another
     * request (another [hash]) is refused: SubscriptionError "idempotency_key_reused" (422). A row with no hash is answered as the same request.
     */
    async answerFreeCharge(key: string, hash: string | null): Promise<SubscriptionFreeCharge | null> {
        const found = await this.repository.findFreeCharge(key);
        if (found && found.request_hash && hash && found.request_hash !== hash) {
            throw new SubscriptionError("idempotency_key_reused", "This Idempotency-Key was already used with a different request");
        }
        return found;
    }

    /** One use of a redeemed coupon (the last one marks it "used"); a coupon "forever" (uses_left null) has no count. */
    async useCoupon(redemptionId: number, manager: EntityManager): Promise<void> {
        await useCouponRedemption(redemptionId, manager);
    }

    /** A prepaid period never goes past what is paid (expires_at). */
    private cappedPeriodEnd(subscription: Subscription, price: CatalogPrice, start: Date): Date {
        const end = periodEndOf(price, start);
        return subscription.expires_at && new Date(subscription.expires_at) < end ? new Date(subscription.expires_at) : end;
    }

    /**
     * The period of [subscription] that starts at its current_period_start begins: recorded once
     * (subscription_periods; the row of the subscription is locked by the caller) and, the first
     * time only, billing.period_started is published after the commit.
     */
    async startPeriod(subscription: Subscription, manager: EntityManager, events: PendingEvents, context: EventContext = systemContext()): Promise<boolean> {
        const period = await this.repository.recordPeriod(subscription, manager);
        if (!period) return false;
        const owner = ownerOfSubscription(subscription);
        events.add("billing.period_started", {
            periodId: period.id, subscriptionId: subscription.id, planCode: subscription.plan_code, priceId: subscription.price_id ?? null,
            periodStart: new Date(period.period_start).toISOString(), periodEnd: new Date(period.period_end).toISOString(),
            owner: { type: owner.tenantId ? "organization" : "user", id: owner.ownerId }, userId: subscription.user_id,
            organizationId: owner.tenantId, context,
        });
        return true;
    }

    /**
     * A renewal payment failed (inside its transaction): the subscription is past_due (it keeps working for GRACE_DAYS). One whose period has
     * not ended is paid: another try that failed (a card declined days before the end, a page nobody finished) takes nothing from it.
     */
    async applyFailedRenewal(payment: Payment, manager: EntityManager, context: EventContext = systemContext()): Promise<PendingEvents> {
        const events = new PendingEvents();
        if (payment.purpose === "change") {
            await this.releaseChangeOf(payment, manager);
            return events;
        }
        if (payment.purpose !== "renewal" || !payment.subscription_id) return events;
        const subscription = await this.repository.findSubscription(payment.subscription_id, manager, true);
        if (subscription && (subscription.status === "active" || subscription.status === "trialing")) {
            if (new Date(subscription.current_period_end) <= new Date()) await this.markPastDue(subscription, manager, events, context);
        } else if (subscription && subscription.status === "past_due") {
            // B9: a retry failed too: the owner is told again, with the date of the next one
            this.addRenewalFailed(subscription, events, context);
        }
        return events;
    }

    /** [payment] will not be made (it failed, its owner canceled it, it expired): the change of plan it was for waits for nothing, so another one can be asked. */
    async releaseChangeOf(payment: Payment, manager: EntityManager): Promise<void> {
        const change = payment.purpose === "change" ? await this.repository.findChangeOfPayment(payment, manager) : null;
        if (change) await this.repository.setChangeStatus(change.id, "failed", "pending_payment", manager);
    }

    /**
     * The owner cancels: it ends at the end of the current period. [why] is what the owner said (optional): it goes into the event
     * subscription.canceled, and so into the audit and the webhooks, and also into the subscription (cancel_reason and cancel_comment, so the
     * business metrics can count them by reason); a resume clears them in the row, the event and the audit keep the history.
     */
    async cancelAtPeriodEnd(userId: string, context: EventContext = systemContext(),
                            why: { reason?: CancelReason; comment?: string } = {}): Promise<{ subscription: Subscription; events: PendingEvents }> {
        const owner = billingOwnerOf(userId);
        const events = new PendingEvents();
        const subscription = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(owner.ownerId, manager);
            if (!current) throw new SubscriptionError("not_found", "There is no current subscription to cancel");
            if (current.cancel_at_period_end) throw new SubscriptionError("already_canceled", "The subscription already ends at the end of the period");
            Object.assign(current, { cancel_at_period_end: true, canceled_at: new Date(), cancel_reason: why.reason ?? null, cancel_comment: why.comment ?? null });
            return this.repository.saveSubscription(current, manager);
        });
        await this.cancelAtProvider(subscription);
        events.add("subscription.canceled", { ...subscriptionEvent(subscription, context), atPeriodEnd: true,
                                               ...(why.reason ? { reason: why.reason } : {}), ...(why.comment ? { comment: why.comment } : {}) });
        return { subscription, events };
    }

    /**
     * Undoes the downgrade that waits for the end of the period (scheduled_price_id): the subscription stays on the price and the seats it
     * has and renews with them. The change row of that downgrade is marked canceled. SubscriptionError("no_scheduled_change") when none waits.
     * [via] "platform": the platform super admin did it for another company (the audit says so).
     */
    async cancelScheduledChange(owner: BillingOwner, context: EventContext = systemContext(), via: "platform" | null = null):
        Promise<{ subscription: Subscription; events: PendingEvents }> {
        const events = new PendingEvents();
        const subscription = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(owner.ownerId, manager);
            if (!current) throw new SubscriptionError("not_found", "There is no current subscription");
            if (!current.scheduled_price_id) throw new SubscriptionError("no_scheduled_change", "No change of plan is waiting for the end of the period");
            // The next period was already paid at the price of this downgrade: undoing it would leave the plan and the paid price apart
            if (scheduledChangePaid(current, await this.repository.scheduledChangeOf(current.id, manager))) {
                throw new SubscriptionError("next_period_paid", "The next period is already paid with the new plan");
            }
            const rows = await manager.query("SELECT id, from_price_id, from_quantity, to_quantity FROM subscription_changes WHERE subscription_id = ? AND status = 'scheduled' ORDER BY id DESC LIMIT 1", [current.id]);
            const toPriceId = current.scheduled_price_id;
            Object.assign(current, { scheduled_price_id: null, scheduled_quantity: null });
            const saved = await this.repository.saveSubscription(current, manager);
            await this.repository.cancelScheduledChanges(current.id, manager);
            events.add("subscription.change_canceled", { ...subscriptionEvent(saved, context), changeId: Number(rows[0]?.id ?? 0), toPriceId,
                                                          fromPriceId: rows[0]?.from_price_id === undefined || rows[0]?.from_price_id === null ? saved.price_id ?? null : Number(rows[0].from_price_id),
                                                          ...changedSeats(rows[0]),
                                                          ...(via ? { via } : {}) });
            return saved;
        });
        // The provider was told the lower price when the downgrade was scheduled (Stripe): it goes back to the price the subscription keeps
        const kept = { price: await getPrice(subscription.price_id), quantity: subscription.quantity };
        events.addAll((await this.changeAtProvider(subscription, kept, "next_cycle", context)).events);
        return { subscription, events };
    }

    /**
     * A subscription the provider renews by itself (Stripe, PayPal "automatic"; a free trial or a paid period) would be charged again
     * by the provider: a cancel tells the provider to charge nothing more. The access stays until the paid period (or the trial) ends
     * in both cases:
     *   - Stripe stops the charges and ends its subscription at the end of the period (cancel_at_period_end), so a resume can undo it;
     *   - PayPal has no cancel at the end of the period: its subscription ends now and Tenshi forgets it (provider_subscription_id
     *     null), so its "canceled" event ends nothing early. A resume then keeps the subscription, which renews by hand from then on
     *     (the notice to pay the next period) because PayPal can no longer charge it.
     * Tilopay needs nothing: Tenshi charges, and a canceled subscription is simply not charged (its card is removed when it ends).
     * A provider that is down never blocks the cancel: its subscription is ended there as soon as it answers (ProviderEndings), so nothing
     * is charged after a cancel, and a resume renews by hand.
     * The same for everybody who cancels at the end: the owner, the platform and the closing of the company (after the commit, see cancelAtProvider).
     */
    private async stopProviderCharges(subscription: Subscription | null): Promise<void> {
        if (!subscription || !subscription.provider || !subscription.provider_subscription_id) return;
        try {
            const provider = PaymentProviderFactory.forName(subscription.provider);
            if (provider.cancelSubscriptionAtPeriodEnd) return await provider.cancelSubscriptionAtPeriodEnd(subscription.provider_subscription_id);
        } catch (error) {
            await this.logProviderChange(subscription, "cancel at the end of the period", error);
        }
        await this.endRenewalAtProvider(subscription);
    }

    /** [subscription] (saved) is set to end at the end of its period: its provider is told once the transaction in course ends (never an HTTP call inside one). */
    private async cancelAtProvider(subscription: Subscription): Promise<void> {
        const stop = () => this.stopProviderCharges(subscription);
        if (!runAfterCommit(stop)) await stop();
    }

    /** The provider does not renew [subscription] any more: Tenshi forgets its subscription there, which is ended (now, or when the provider answers). */
    private async endRenewalAtProvider(subscription: Subscription): Promise<void> {
        const { provider, provider_subscription_id: id } = subscription;
        if (!provider || !id) return;
        await withTransaction(async (manager) => {
            await this.repository.clearProviderSubscription(subscription.id, id, manager);
            await this.endings.require(provider, id, subscription.id, manager);
        });
        subscription.provider_subscription_id = null;
    }

    //*************************************** */
    //   Phase 2.1n: the provider that charges by itself, while the company is suspended or the plan changes
    //*************************************** */

    /**
     * What the company [ownerId] being suspended (or reactivated) means for a subscription the PROVIDER renews (Stripe, PayPal "automatic"):
     * the provider keeps charging unless it is told. After the commit of the suspension (never an HTTP call inside a transaction) the
     * provider is asked to pause (suspended) or to resume (reactivated). A failure never stops the suspension or the reactivation: it is
     * logged and the job tenshi:subscriptions finishes it (the state is provider_paused_at, so every step is idempotent).
     */
    async syncProviderPause(ownerId: string, context: EventContext = systemContext()): Promise<PendingEvents> {
        const events = new PendingEvents();
        const current = await this.repository.currentOf(ownerId);
        if (current) await this.syncProviderPauseOf(current, events, context);
        return events;
    }

    /**
     * One subscription: paused in Tenshi and not at the provider = pause it there; running in Tenshi and paused at the provider = resume it
     * there, with the end of the period Tenshi calculated as the next charge date. A provider that cannot pause is ended (Tenshi renews by
     * hand, and asks for a method when there is none). Answers what was done ("failed": nothing changed, the job tries again).
     */
    async syncProviderPauseOf(subscription: Subscription, events: PendingEvents, context: EventContext = systemContext()):
        Promise<"paused" | "resumed" | "ended" | "none" | "failed"> {
        const providerSubscriptionId = subscription.provider_subscription_id;
        if (!subscription.provider || !providerSubscriptionId) {
            // Nothing is held at a provider any more (it was ended): there is nothing left to pause or resume
            if (subscription.provider_paused_at) await this.repository.setProviderPaused(subscription.id, null, null);
            return "none";
        }
        const wantPause = Boolean(subscription.paused_at) && !subscription.provider_paused_at;
        const wantResume = !subscription.paused_at && Boolean(subscription.provider_paused_at);
        if (!wantPause && !wantResume) return "none";
        try {
            const provider = PaymentProviderFactory.forName(subscription.provider);
            let action: "paused" | "resumed" | "ended";
            if (wantPause) {
                if (provider.pauseRecurring) {
                    await provider.pauseRecurring(providerSubscriptionId);
                    action = "paused";
                } else if (provider.cancelSubscription) {
                    // It cannot pause: it is ended there and Tenshi goes on with its own charge (a saved method) or asks for one at the end
                    await provider.cancelSubscription(providerSubscriptionId);
                    action = "ended";
                } else {
                    return "none";
                }
            } else {
                const result = provider.resumeRecurring
                    ? await provider.resumeRecurring(providerSubscriptionId, { nextBillingAt: new Date(subscription.current_period_end) })
                    : { outcome: "ended" as const };
                if (result.outcome === "ended" && !provider.resumeRecurring) await provider.cancelSubscription?.(providerSubscriptionId);
                action = result.outcome;
            }
            if (action === "paused") {
                await this.repository.setProviderPaused(subscription.id, new Date(), providerSubscriptionId);
                subscription.provider_paused_at = new Date();
            } else {
                // Resumed: the provider charges again. Ended: Tenshi charges (or asks) from now on, so the reference is forgotten
                await this.repository.setProviderPaused(subscription.id, null, providerSubscriptionId, action === "ended");
                subscription.provider_paused_at = null;
                if (action === "ended") {
                    await this.endings.confirm(subscription.provider, providerSubscriptionId, subscription.id);
                    subscription.provider_subscription_id = null;
                }
            }
            events.add("subscription.provider_changed", { ...subscriptionEvent(subscription, context), provider: subscription.provider, action,
                providerSubscriptionId, nextBillingAt: action === "resumed" ? new Date(subscription.current_period_end).toISOString() : null });
            return action;
        } catch (error) {
            await insertLogBackend("syncProviderPause", "SubscriptionService",
                `The provider ${subscription.provider} did not take the ${wantPause ? "pause" : "resume"} of subscription ${subscription.id}: ${error instanceof Error ? error.message : String(error)}`,
                502, "ERROR", null, null).catch(() => undefined);
            return "failed";
        }
    }

    /**
     * The change of plan that [paymentId] paid applied now, and the provider renews the subscription: its next charge must be the NEW price
     * (see changeAtProvider). Best effort, never blocks the change.
     */
    async releaseProviderForChange(subscriptionId: number, paymentId: number, context: EventContext = systemContext()): Promise<PendingEvents> {
        const subscription = await this.repository.findSubscription(subscriptionId);
        if (!subscription) return new PendingEvents();
        const change = await this.repository.changeOfPaymentId(paymentId);
        // It could not be applied any more (see keepAsCredit): the plan did not change, but the money is a credit for the next charge
        if (change && change.status !== "applied") return this.releaseProviderForDiscount(subscription, context);
        if (change?.added_seats_until) return (await this.seatsAddedAtProvider(subscription, context)).events;
        return (await this.changeAtProvider(subscription, { price: await getPrice(subscription.price_id), quantity: subscription.quantity }, "now", context)).events;
    }

    /**
     * 2.1r: more seats on the same price, for the provider that renews [subscription]: the next charge is the one of the new seats, on the SAME
     * date as before ("next_cycle": Stripe only changes the quantity, with no proration of its own and without touching its billing anchor).
     */
    async seatsAddedAtProvider(subscription: Subscription, context: EventContext = systemContext(),
                               returnDomain: string | null = null): Promise<{ approvalUrl: string | null; events: PendingEvents }> {
        const next = (await nextPriceOf(subscription)) ?? { price: await getPrice(subscription.price_id), quantity: subscription.quantity };
        return this.changeAtProvider(subscription, next, "next_cycle", context, returnDomain);
    }

    /**
     * Tells the provider that renews [subscription] by itself (Stripe, PayPal "automatic") that its next charge is [target] (a price
     * and, when it is per seat, its seats): after an upgrade ("now": a new period started), or when the billing date does not move ("next_cycle"):
     * more seats, a downgrade that waits for the end of the period, or that downgrade undone. Stripe
     * re-prices its subscription with nothing charged now (same interval) or ends it; PayPal ends it (see the adapters). "ended": the
     * provider charges nothing more and Tenshi renews by hand at the price of the subscription (the notice to pay each period).
     * Never blocks the change: when the provider fails, its subscription is ENDED instead, so it can never charge a price the customer did
     * not choose (the job asks again until the provider confirms it). Nothing is done for a provider Tenshi charges itself (Tilopay, fake).
     * [returnDomain]: where the owner comes back when the provider asks for its approval (see StartPaymentInput.returnDomain).
     */
    async changeAtProvider(subscription: Subscription, target: { price: CatalogPrice | null; quantity: number | null }, when: "now" | "next_cycle",
                           context: EventContext = systemContext(), returnDomain: string | null = null): Promise<{ approvalUrl: string | null; events: PendingEvents }> {
        const events = new PendingEvents();
        const { price } = target;
        const providerName = subscription.provider;
        const providerSubscriptionId = subscription.provider_subscription_id;
        if (!providerName || !providerSubscriptionId) return { approvalUrl: null, events };
        // The provider would charge the full price of a period that costs less (a coupon, a credit the change left): Tenshi charges it
        if (await this.owesLessThanList(subscription)) return { approvalUrl: null, events: await this.endProviderRenewal(subscription, context) };
        try {
            const provider: IPaymentProvider = PaymentProviderFactory.forName(providerName);
            if (!provider.changeRecurringPlan) return { approvalUrl: null, events };
            const result = await provider.changeRecurringPlan({
                providerSubscriptionId, when, ...returnUrlsOf(returnDomain),
                // A change applied now started a new period (already charged by Tenshi): the provider's next charge moves to its end
                nextBillingAt: when === "now" && subscription.current_period_end ? new Date(subscription.current_period_end) : null,
                providerPlanId: price?.providerPriceIds[providerName.toUpperCase()] ?? null, quantity: chargedSeats(price, target.quantity) ?? 1,
                interval: price && price.type === "recurring" && price.interval ? { unit: price.interval, count: price.intervalCount } : null,
            });
            if (result.ended) {
                await this.repository.clearProviderSubscription(subscription.id, providerSubscriptionId);
                await this.endings.confirm(providerName, providerSubscriptionId, subscription.id);
                subscription.provider_subscription_id = null;
                events.add("subscription.provider_changed", this.providerEndedEvent(subscription, providerSubscriptionId, context));
            }
            return { approvalUrl: result.approvalUrl, events };
        } catch (error) {
            await this.logProviderChange(subscription, "change", error);
        }
        // It could not be re-priced: it is ended, so it never charges the old price
        return { approvalUrl: null, events: await this.endProviderRenewal(subscription, context) };
    }

    /**
     * 2.1r: a provider that renews by itself charges ITS price in full, so it only holds a subscription whose next charge is exactly that (the
     * rule PaymentService.startPayment opens it with). When a coupon redeemed later, or a credit of the owner, makes the next charge lower,
     * its subscription is ended and Tenshi renews: the owner pays what the screen and the notice say, never more.
     */
    async releaseProviderForDiscount(subscription: Subscription | null, context: EventContext = systemContext()): Promise<PendingEvents> {
        if (!subscription?.provider || !subscription.provider_subscription_id || !(await this.owesLessThanList(subscription))) return new PendingEvents();
        return this.endProviderRenewal(subscription, context);
    }

    /** Whether the next period of [subscription], charged by Tenshi, costs less than its list total (a coupon or a credit of the owner applies). */
    private async owesLessThanList(subscription: Subscription): Promise<boolean> {
        const next = await nextChargeOf(Object.assign(new Subscription(), subscription, { provider_subscription_id: null }));
        return next !== null && next.total < next.amount;
    }

    /** Ends the subscription the provider renews, so Tenshi renews [subscription] from its next period. */
    private async endProviderRenewal(subscription: Subscription, context: EventContext): Promise<PendingEvents> {
        const events = new PendingEvents();
        const providerSubscriptionId = subscription.provider_subscription_id as string;
        await this.endRenewalAtProvider(subscription);
        events.add("subscription.provider_changed", this.providerEndedEvent(subscription, providerSubscriptionId, context));
        return events;
    }

    /** The current subscription of [ownerId], locked in the transaction [manager], or null. */
    async lockCurrent(ownerId: string, manager: EntityManager): Promise<Subscription | null> {
        return this.repository.currentOf(ownerId, manager);
    }

    /**
     * The company of [current] changed hands: what the people in [from] put to pay it stops paying it, and its payer is [to] ([cards]: what
     * PaymentMethodService.releaseCardsOf took out). The plan goes on until the day it is paid. Inside the transaction [manager]:
     *   - a card that Tenshi charges (Tilopay, the fake one) and left: the new principal pays, or nobody does and the period is paid by hand;
     *   - a provider that renews by itself (Stripe, PayPal "automatic") charges the account of who opened it: it is told to end it, unless the
     *     principal it charges is of somebody who stays.
     * [payBefore]: the day the plan runs until, when nobody pays the next period by itself. [cardRenews]: then a card saved for the company pays it.
     */
    async payerLeft(current: Subscription | null, from: string[], to: string, cards: Pick<ReleasedCards, "gone" | "kept" | "principalLeft" | "principal">,
                    manager: EntityManager, context: EventContext = systemContext()): Promise<{ payBefore: string | null; cardRenews: boolean; events: PendingEvents }> {
        const events = new PendingEvents();
        if (current === null) return { payBefore: null, cardRenews: false, events };
        const { provider, payment_method_ref: ref } = current;
        const theirs = from.includes(String(current.user_id));
        const principalHere = cards.principal !== null && cards.principal.provider === provider;
        if (ref && (cards.gone.some(card => card.provider_ref === ref) || (theirs && !cards.kept.includes(ref)))) {
            current.payment_method_ref = principalHere && this.canChargeRecurring(provider as string) ? cards.principal?.provider_ref ?? null : null;
        }
        if (theirs) current.user_id = to;
        await manager.query("UPDATE subscriptions SET user_id = ?, payment_method_ref = ? WHERE id = ?", [current.user_id, current.payment_method_ref, current.id]);
        const chargedThere = cards.principalLeft?.provider === provider || (theirs && (!principalHere || cards.gone.some(card => card.provider === provider)));
        if (provider && current.provider_subscription_id && chargedThere) events.addAll(await this.endProviderRenewal(current, context));
        const running = current.status === "active" || current.status === "trialing" || current.status === "past_due";
        if (!running || current.cancel_at_period_end || !(await this.paidByHand(current))) return { payBefore: null, cardRenews: false, events };
        const until = graceEndsAt(current, ConfigManager.getInstance().getConfig().PLANS) ?? new Date(current.current_period_end);
        return { payBefore: until > new Date() ? until.toISOString() : null, cardRenews: Boolean(provider) && this.canChargeRecurring(provider as string), events };
    }

    /** The provider does not renew [subscription] any more (its id there was [providerSubscriptionId]). */
    private providerEndedEvent(subscription: Subscription, providerSubscriptionId: string, context: EventContext) {
        return { ...subscriptionEvent(subscription, context), provider: subscription.provider as string, action: "ended" as const, providerSubscriptionId, nextBillingAt: null };
    }

    private async logProviderChange(subscription: Subscription, what: string, error: unknown): Promise<void> {
        await insertLogBackend("changeAtProvider", "SubscriptionService",
            `The provider ${subscription.provider} did not take the ${what} of subscription ${subscription.id}: ${error instanceof Error ? error.message : String(error)}`,
            502, "ERROR", null, null).catch(() => undefined);
    }

    /**
     * Before the cancel at the end of the period of [subscription] is undone, whoever undoes it: the provider that was told to end it (Stripe) is
     * told to renew it again. Tenshi never believes alive one that its provider ends:
     *   - no clear answer (it is down): it throws, nothing changes in Tenshi and it is tried again. It may have undone it: if nobody insists, the job
     *     tells it again to end it (ProviderEndings.askAgain);
     *   - it says it cannot (it ended it, or it does not resume): it is left, and Tenshi renews from now on. The owner is told to pay the next
     *     period (subscription.resumed says paidByHand, and the notice of each period), or to save a card.
     * PayPal ended its side at the cancel (no id here any more): nothing to ask, Tenshi renews too.
     */
    private async resumeAtProvider(subscription: Subscription | null, context: EventContext): Promise<PendingEvents> {
        if (!subscription || !isCurrent(subscription) || !subscription.cancel_at_period_end || !subscription.provider || !subscription.provider_subscription_id) return new PendingEvents();
        try {
            const provider = PaymentProviderFactory.forName(subscription.provider);
            if (provider.resumeSubscription) {
                await provider.resumeSubscription(subscription.provider_subscription_id);
                return new PendingEvents();
            }
        } catch (error) {
            if (isAmbiguousProviderError(error)) {
                await this.endings.askAgain(subscription.provider, subscription.provider_subscription_id, subscription.id);
                throw error;
            }
            await this.logProviderChange(subscription, "resume", error);
        }
        return this.endProviderRenewal(subscription, context);
    }

    /** The provider part of resumeOwner, for a caller that resumes inside a transaction of its own: it goes before it (never an HTTP call inside one). */
    async resumeOwnerAtProvider(ownerId: string, context: EventContext = systemContext(), onlyId: number | null = null, now: Date = new Date()): Promise<PendingEvents> {
        const current = await this.repository.currentOf(ownerId);
        const resumable = current !== null && (onlyId === null || current.id === onlyId) && new Date(current.current_period_end) > now;
        return this.resumeAtProvider(resumable ? current : null, context);
    }

    /** Whether nobody charges the next period of [subscription] by itself: its owner has to pay it (or save a card). Not when there is nothing to pay. */
    private async paidByHand(subscription: Subscription): Promise<boolean> {
        return !subscription.complimentary && (await getPrice(subscription.price_id))?.type === "recurring" && !renewsAutomatically(subscription, this.canChargeRecurring)
            && !renewsForFree(subscription, await nextChargeOf(subscription));
    }

    /**
     * B7 (closing an organization): the current subscription of [ownerId] ends at the end of its period (the charges stop now).
     * No current subscription, or one that already ends there: nothing changes ([changed] false).
     */
    async cancelOwnerAtPeriodEnd(ownerId: string, context: EventContext = systemContext()): Promise<{ subscription: Subscription | null; changed: boolean; events: PendingEvents }> {
        const events = new PendingEvents();
        const result = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(ownerId, manager);
            if (!current) return { subscription: null, changed: false };
            if (current.cancel_at_period_end) return { subscription: current, changed: false };
            Object.assign(current, { cancel_at_period_end: true, canceled_at: new Date(), cancel_reason: "organization_closed", cancel_comment: null });
            return { subscription: await this.repository.saveSubscription(current, manager), changed: true };
        });
        if (result.subscription && result.changed) {
            // Closing a company cancels inside a transaction of its own
            await this.cancelAtProvider(result.subscription);
            events.add("subscription.canceled", { ...subscriptionEvent(result.subscription, context), atPeriodEnd: true });
        }
        return { ...result, events };
    }

    /**
     * B2 and B7: undoes the cancel at the end of the period of the current subscription of [ownerId] while its period has not ended.
     * [onlyId] limits it to one subscription (undoing a closing only resumes the subscription that closing stopped).
     * Without a current subscription, or one whose period already ended, [resumable] is false (nothing to resume);
     * one that does not end at the period is already running: [resumed] false (idempotent, no error). No payment is made.
     * [atProvider]: what resumeOwnerAtProvider answered, when the caller already called it.
     */
    async resumeOwner(ownerId: string, context: EventContext = systemContext(), onlyId: number | null = null, now: Date = new Date(), atProvider: PendingEvents | null = null):
        Promise<{ subscription: Subscription | null; resumable: boolean; resumed: boolean; events: PendingEvents }> {
        const events = atProvider ?? await this.resumeOwnerAtProvider(ownerId, context, onlyId, now);
        const result = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(ownerId, manager);
            if (!current || (onlyId !== null && current.id !== onlyId) || new Date(current.current_period_end) <= now) {
                return { subscription: current, resumable: false, resumed: false };
            }
            if (!current.cancel_at_period_end) return { subscription: current, resumable: true, resumed: false };
            // The reason and the comment go too: a subscription that is not set to end has no reason to end (the event and the audit keep it)
            Object.assign(current, { cancel_at_period_end: false, canceled_at: null, cancel_reason: null, cancel_comment: null });
            return { subscription: await this.repository.saveSubscription(current, manager), resumable: true, resumed: true };
        });
        if (result.subscription && result.resumed) {
            events.add("subscription.resumed", { ...subscriptionEvent(result.subscription, context), paidByHand: await this.paidByHand(result.subscription),
                                                 ...(onlyId !== null ? { closingCanceled: true } : {}) });
        }
        return { ...result, events };
    }

    /**
     * The platform console: the company [ownerId] was suspended, so its billing stops. The current subscription is marked paused
     * (paused_at): the jobs skip it, so there is no renewal, no retry of a failed charge, no dunning email and no expiry. Nothing
     * else changes (the plan, the credits and the dates stay as they are). Answers whether a running subscription was paused.
     */
    async pauseOwner(ownerId: string, now: Date = new Date()): Promise<{ paused: boolean; subscriptionId: number | null }> {
        return withTransaction(async (manager) => {
            const current = await this.repository.currentOf(ownerId, manager);
            if (!current || current.paused_at) return { paused: false, subscriptionId: current?.id ?? null };
            current.paused_at = now;
            await this.repository.saveSubscription(current, manager);
            return { paused: true, subscriptionId: current.id };
        });
    }

    /**
     * The platform console: the company [ownerId] was reactivated. The paused subscription runs again and the time it was paused is
     * given back: the end of the paid period (and of a prepaid subscription, and the start of the period) move forward by the time
     * spent suspended, so the paid days left at the suspension are still there. The periods recorded and the changes that wait move with
     * them: the period in course is still the same one (its credits of the plan are not given again), and a change that waits for its end
     * still waits for it. A subscription that was past_due stays so, and its dunning goes on from where it stopped (past_due_since moves
     * forward the time spent suspended). Answers the milliseconds given back.
     */
    async resumePausedOwner(ownerId: string, now: Date = new Date()): Promise<{ resumed: boolean; subscriptionId: number | null; shiftedMs: number }> {
        return withTransaction(async (manager) => {
            const current = await this.repository.currentOf(ownerId, manager);
            if (!current || !current.paused_at) return { resumed: false, subscriptionId: current?.id ?? null, shiftedMs: 0 };
            const pausedAt = new Date(current.paused_at);
            // Whole seconds, the ones the columns keep: every date moves exactly the same
            const shiftedMs = Math.max(0, Math.floor((now.getTime() - pausedAt.getTime()) / 1000) * 1000);
            const later = (date: Date | null): Date | null => (date && new Date(date) > pausedAt ? new Date(new Date(date).getTime() + shiftedMs) : date);
            if (current.status === "past_due") {
                // The time suspended does not count as late: the dunning clock starts again from where it stopped
                if (current.past_due_since) current.past_due_since = new Date(new Date(current.past_due_since).getTime() + shiftedMs);
            } else if (new Date(current.current_period_end) > pausedAt) {
                // A period that was still running: it is not lost. One that had already ended (its renewal was in the air) stays ended
                current.current_period_start = new Date(new Date(current.current_period_start).getTime() + shiftedMs);
                current.current_period_end = new Date(new Date(current.current_period_end).getTime() + shiftedMs);
                await this.repository.moveDates(current.id, pausedAt, shiftedMs / 1000, manager);
            }
            current.expires_at = later(current.expires_at);
            current.paused_at = null;
            await this.repository.saveSubscription(current, manager);
            return { resumed: true, subscriptionId: current.id, shiftedMs };
        });
    }

    /**
     * B7: the current subscription of [ownerId] ends now (it is canceled; nothing is refunded). Null when there is none. The provider that
     * renews it by itself ends it too, after the commit (see end): nothing is charged once the company is closed.
     */
    async endOwnerNow(ownerId: string, context: EventContext = systemContext()): Promise<{ subscription: Subscription; events: PendingEvents } | null> {
        const events = new PendingEvents();
        const ended = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(ownerId, manager);
            if (!current) return null;
            events.add("subscription.canceled", { ...subscriptionEvent(current, context), atPeriodEnd: false });
            return this.end(current, "canceled", manager, events, context, null, "organization_closed");
        });
        return ended ? { subscription: ended, events } : null;
    }

    /**
     * An admin assigns [planCode] to the owner of [userId] (no payment): the current subscription ends and a new active one starts now.
     * Phase 2.1p.2: it is COMPLIMENTARY (the comped plans of Chargebee and Recurly): never charged, never past_due, no notice to pay.
     * [periodEnd]: it ends that day; [options.forever]: a free period starts by itself after each one until the platform ends it;
     * neither: it ends at the end of one period of the plan. When it ends the owner is on the default plan.
     * [options.quantity] (2.1r): the seats given with it, which are then its limit of members; without it the limit of the plan applies.
     */
    async assign(userId: string, planCode: string, periodEnd: Date | null, context: EventContext = systemContext(),
                 options: { owner?: BillingOwner; via?: "platform"; forever?: boolean; quantity?: number | null } = {}): Promise<{ subscription: Subscription; events: PendingEvents }> {
        const plan = await getPlan(planCode);
        if (!plan) throw new SubscriptionError("invalid_plan", `Unknown plan "${String(planCode).slice(0, 50)}": use one of GET /plan/get_all`);
        if (options.forever && periodEnd) throw new SubscriptionError("invalid_request", "Send forever or current_period_end, not both");
        assertGiftedSeats(options.quantity);
        const price = purchasePrice(plan);
        // The platform super admin gives the plan to the organization it chose, never to the one it is in
        const owner = options.owner ?? billingOwnerOf(userId);
        const via = options.via ? { via: options.via } : {};
        const events = new PendingEvents();
        const subscription = await withTransaction(async (manager) => {
            const current = await this.repository.currentOf(owner.ownerId, manager);
            if (current) await this.end(current, "canceled", manager, events, context, options.via ?? null, "admin");
            // Whole seconds: the columns keep no milliseconds, and the end of a period is compared with expires_at
            const now = new Date(Math.floor(Date.now() / 1000) * 1000);
            // expires_at is the end of the gift (null: forever); a period never goes past it
            const expiresAt = options.forever ? null : new Date(Math.floor((periodEnd ?? periodEndOf(price, now)).getTime() / 1000) * 1000);
            const fresh = this.newSubscription(owner, planCode, price, null, "active", now, complimentaryPeriodEnd(price, now, expiresAt), null);
            Object.assign(fresh, { complimentary: true, expires_at: expiresAt, quantity: options.quantity ?? null });
            // The credit goes with the owner: it waits there for the day it pays for a plan again
            await this.credit.gather(fresh, owner, manager);
            const saved = await this.repository.saveSubscription(fresh, manager);
            await this.startPeriod(saved, manager, events, context);
            return saved;
        });
        events.add("subscription.activated", { ...subscriptionEvent(subscription, context), ...via });
        return { subscription, events };
    }

    /**
     * An admin changes a subscription: the plan (its price goes with it) and the seats of a complimentary one, its end, cancel at the end, or
     * ends it now (status canceled / expired). The plan and the seats of a PAID one are refused ("paid_subscription"): they go with what is charged.
     * Cancel at the end, and its undo, tell the provider like the ones of the owner (cancelAtProvider, resumeAtProvider).
     * [via] "platform": the platform super admin changed the subscription of another company (the events and the audit say so).
     */
    async adminUpdate(id: number, changes: Record<string, unknown>, context: EventContext = systemContext(),
                      via: "platform" | null = null): Promise<{ subscription: Subscription; events: PendingEvents }> {
        const viaPart = via ? { via } : {};
        const undoes = changes.cancel_at_period_end === false && changes.status === undefined;
        const before = undoes ? await this.repository.findSubscription(id) : null;
        const ending = before && before.cancel_at_period_end && isCurrent(before) ? before : null;
        const events = await this.resumeAtProvider(ending, context);
        const update = () => withTransaction(async (manager) => {
            const found = await this.repository.findSubscription(id, manager, true);
            if (!found) throw new SubscriptionError("not_found", "The subscription does not exist");
            const touched = ["plan_code", "current_period_end", "quantity", "cancel_at_period_end"].filter(field => changes[field] !== undefined);
            if (changes.plan_code !== undefined) {
                const plan = typeof changes.plan_code === "string" ? await getPlan(changes.plan_code) : null;
                if (!plan) {
                    throw new SubscriptionError("invalid_plan", "plan_code must be the code of a plan (GET /plan/get_all)");
                }
                if (plan.code !== found.plan_code) {
                    // The price goes with the plan. A paid one changes both through the route that charges them: by hand, its renewal would charge the old price
                    if (!found.complimentary) {
                        throw new SubscriptionError("paid_subscription", "This subscription is paid: its plan is not changed here. Its owner changes it (POST /me/subscription/change), " +
                            "or the platform gives a complimentary plan instead, which ends this one (POST /subscriptions)").withFields(fieldError("plan_code", "invalid"));
                    }
                    const price = purchasePrice(plan);
                    const owner = ownerOfSubscription(found);
                    await this.credit.leave(found, owner, price?.currency ?? null, manager);
                    Object.assign(found, { plan_code: plan.code, price_id: price?.id ?? null });
                    if (isCurrent(found)) await this.credit.gather(found, owner, manager);
                }
            }
            if (changes.current_period_end !== undefined) {
                const end = new Date(String(changes.current_period_end));
                if (Number.isNaN(end.getTime())) throw new SubscriptionError("invalid_request", "current_period_end must be an ISO 8601 date");
                found.current_period_end = end;
                // A complimentary plan with an end date now ends there (one with no end keeps none: this is only when its next free period starts)
                if (found.complimentary && found.expires_at) found.expires_at = end;
            }
            if (changes.quantity !== undefined) {
                // 2.1r: the seats of a paid plan are bought (their money goes with them): only a gift changes them by hand
                if (!found.complimentary) {
                    throw new SubscriptionError("paid_subscription", "This subscription is paid: its owner buys its seats (POST /me/subscription/seats). Only the ones of a complimentary plan are changed here")
                        .withFields(fieldError("quantity", "invalid"));
                }
                assertGiftedSeats(changes.quantity);
                found.quantity = changes.quantity as number | null;
            }
            if (changes.cancel_at_period_end !== undefined) {
                if (typeof changes.cancel_at_period_end !== "boolean") throw new SubscriptionError("invalid_request", "cancel_at_period_end must be true or false");
                found.cancel_at_period_end = changes.cancel_at_period_end;
                // An admin who sets it to end is the reason; one who undoes it clears what the owner said (the event and the audit keep it)
                if (changes.cancel_at_period_end) Object.assign(found, { cancel_reason: found.cancel_reason ?? "admin", canceled_at: found.canceled_at ?? new Date() });
                else Object.assign(found, { cancel_reason: null, cancel_comment: null, canceled_at: isCurrent(found) ? null : found.canceled_at });
            }
            if (changes.status !== undefined) {
                if (changes.status !== "canceled" && changes.status !== "expired") {
                    throw new SubscriptionError("invalid_request", 'status can only be set to "canceled" or "expired" (it ends now)');
                }
                if (!isCurrent(found)) throw new SubscriptionError("invalid_request", "The subscription already ended");
                if (changes.status === "canceled") events.add("subscription.canceled", { ...subscriptionEvent(found, context), atPeriodEnd: false, ...viaPart });
                return this.end(found, changes.status, manager, events, context, via, "admin");
            }
            const saved = await this.repository.saveSubscription(found, manager);
            // What an admin changed by hand is written to the audit (the names of the fields, never more)
            if (touched.length > 0) events.add("subscription.updated", { ...subscriptionEvent(saved, context), fields: touched, ...viaPart });
            return saved;
        });
        const subscription = await update().catch(async (error) => {
            // Nothing changed in Tenshi: the subscription still ends, at its provider too
            if (ending) await this.cancelAtProvider(ending);
            throw error;
        });
        if (changes.cancel_at_period_end === true && isCurrent(subscription)) await this.cancelAtProvider(subscription);
        // Its owner hears that the plan goes on, and whether the next period is paid by hand
        if (ending) events.add("subscription.resumed", { ...subscriptionEvent(subscription, context), paidByHand: await this.paidByHand(subscription), ...viaPart });
        return { subscription, events };
    }

    /**
     * The scheduled work (job tenshi:subscriptions; it runs inside withoutTenant, and each
     * subscription inside runWithTenant of its organization). Periods that ended are renewed,
     * rolled (prepaid, lifetime), canceled or set past_due; past_due ones past PLANS.GRACE_DAYS
     * expire; prepaid ones that end within PLANS.EXPIRY_NOTICE_DAYS get their notice.
     */
    async runMaintenance(now: Date = new Date()): Promise<{ result: MaintenanceResult; events: PendingEvents }> {
        const events = new PendingEvents();
        const result: MaintenanceResult = { canceled: 0, pastDue: 0, expired: 0, renewalsQueued: 0, periodsStarted: 0, expiringNotices: 0, retriesQueued: 0, trialNotices: 0, renewalNotices: 0, providerSynced: 0, scheduledChangesApplied: 0,
                                            providerEnded: 0, changesReleased: 0 };
        const plans = ConfigManager.getInstance().getConfig().PLANS;

        // The subscriptions a provider did not confirm as ended are asked again, before this run ends others (those are asked at their own commit)
        result.providerEnded = await this.endings.retry();
        for (const id of await this.repository.changesOfClosedPayments()) {
            await this.repository.setChangeStatus(id, "failed", "pending_payment");
            result.changesReleased++;
        }

        for (const due of await this.repository.periodEndedBefore(["trialing", "active"], now)) {
            await runWithTenant(due.tenant_id ?? null, () => this.periodEnded(due, now, result, events));
        }
        // Phase 2.1n.2: the downgrade whose next period was paid before the end starts when that period does (nothing is charged)
        for (const paid of await this.repository.paidScheduledChangesDue(now)) {
            await runWithTenant(paid.tenant_id ?? null, async () => {
                if (await this.applyPaidScheduledChange(paid.id, now, events)) result.scheduledChangesApplied++;
            });
        }
        // A period paid before the end of the previous one starts when its date comes: its row, billing.period_started (the credits of the plan)
        for (const waiting of await this.repository.periodsToStart(now)) {
            await runWithTenant(waiting.tenant_id ?? null, async () => {
                if (await this.startDuePeriod(waiting.id, now, events)) result.periodsStarted++;
            });
        }
        const graceOver = addDays(now, -plans.GRACE_DAYS);
        for (const late of await this.repository.pastDueSince(now)) {
            await runWithTenant(late.tenant_id ?? null, async () => {
                const did = await withTransaction(async (manager) => {
                    const own = new PendingEvents();
                    // Paid at this same moment: it is not late any more
                    const locked = await this.repository.findSubscription(late.id, manager, true);
                    if (!locked || locked.status !== "past_due" || locked.paused_at) return null;
                    // A credit or a coupon that came since covers it: there is nothing to wait for
                    if (await this.renewFree(locked, own)) return { what: "renewed" as const, own };
                    if (!locked.past_due_since || new Date(locked.past_due_since) > graceOver) return null;
                    await this.end(locked, "expired", manager, own);
                    return { what: "expired" as const, own };
                });
                if (!did) return;
                events.addAll(did.own);
                if (did.what === "renewed") result.periodsStarted++;
                else result.expired++;
            });
        }
        // B9: retry number i is due when the subscription has been past_due for RETRY_DAYS[i] days (by date, claimed once)
        const retryDays = retryDaysOf(plans);
        for (let attempt = 0; attempt < retryDays.length; attempt++) {
            for (const late of await this.repository.retriesDue(attempt, addDays(now, -retryDays[attempt]))) {
                await runWithTenant(late.tenant_id ?? null, async () => {
                    if (!(await this.repository.claimRetry(late.id, attempt))) return;
                    await this.enqueueRenewal({ ...late, renewal_attempts: attempt + 1 } as Subscription);
                    result.retriesQueued++;
                });
            }
        }
        // Phase 2.1n: the pause (or the resume) of a subscription the provider renews that a failure left half done is finished here
        for (const waiting of await this.repository.providerPauseDue()) {
            await runWithTenant(waiting.tenant_id ?? null, async () => {
                const done = await this.syncProviderPauseOf(waiting, events);
                if (done !== "none" && done !== "failed") result.providerSynced++;
            });
        }
        // ADR 0033: a provider that renews by itself never uses the credit of the owner. What could not be told at its moment is told here
        for (const credited of await this.repository.creditedAtProvider()) {
            await runWithTenant(credited.tenant_id ?? null, async () => {
                const released = await this.releaseProviderForDiscount(credited);
                if (released.names().length === 0) return;
                events.addAll(released);
                result.providerSynced++;
            });
        }
        if (plans.TRIAL_NOTICE_DAYS > 0) {
            for (const trial of await this.repository.trialsEndingBefore(addDays(now, plans.TRIAL_NOTICE_DAYS), now)) {
                // A trial the owner canceled ends with no charge: it gets no notice (it gets one if it is resumed in time)
                if (trial.cancel_at_period_end) continue;
                if (!(await this.repository.claimTrialNotice(trial.id, now))) continue;
                events.add("subscription.trial_ending", { ...subscriptionEvent(trial), trialEndsAt: new Date(trial.current_period_end).toISOString(), ...(await this.trialChargeOf(trial)) });
                result.trialNotices++;
            }
        }
        if (plans.RENEWAL_NOTICE_DAYS > 0) {
            result.renewalNotices += await this.noticesToPay(now, plans.RENEWAL_NOTICE_DAYS, events);
        }
        if (plans.AUTO_RENEWAL_NOTICE_DAYS > 0) {
            result.renewalNotices += await this.noticesOfRenewal(now, plans.AUTO_RENEWAL_NOTICE_DAYS, events);
        }
        if (plans.EXPIRY_NOTICE_DAYS > 0) {
            for (const ending of await this.repository.expiringBefore(addDays(now, plans.EXPIRY_NOTICE_DAYS))) {
                await withTransaction(manager => manager.query("UPDATE subscriptions SET expiry_notified_at = ? WHERE id = ?", [now, ending.id]));
                events.add("subscription.expiring", { ...subscriptionEvent(ending), expiresAt: new Date(ending.expires_at as Date).toISOString() });
                result.expiringNotices++;
            }
        }
        return { result, events };
    }

    /**
     * The notice to pay the next period, for an owner that pays each period by hand (a recurring price, active, not set to end at the
     * period end, and no provider subscription nor a saved method Tenshi can charge). It goes once [noticeDays] before the end and
     * once more on the last day (the final 24 hours); each is claimed once per period end, so a renewal (a new end) starts again. A job
     * that runs late (the last day already) sends only the reminder. Answers how many were published.
     */
    private async noticesToPay(now: Date, noticeDays: number, events: PendingEvents): Promise<number> {
        let sent = 0;
        for (const candidate of await this.repository.renewalNoticeCandidates(addDays(now, noticeDays), now)) {
            if (renewsAutomatically(candidate, this.canChargeRecurring)) continue;
            // The next price (a scheduled downgrade replaces it at the end) minus the coupon of the owner and the credit it has: what
            // POST /me/subscription/renew charges (see NextCharge.ts)
            const next = await nextChargeOf(candidate);
            if (!next || next.price.type !== "recurring" || next.amount <= 0) continue;
            const lastDay = new Date(candidate.current_period_end).getTime() - now.getTime() <= 86_400_000;
            if (!(await this.repository.claimRenewalNotice(candidate.id, lastDay))) continue;
            events.add("subscription.renewal_due", { ...subscriptionEvent(candidate), dueAt: new Date(candidate.current_period_end).toISOString(),
                amount: next.total, currency: next.currency, reminder: lastDay });
            sent++;
        }
        return sent;
    }

    /**
     * 3.1.27: the notice of a long period (6 months or more) that is charged by itself, [noticeDays] before it ends: nobody remembers the
     * card they left a year ago, and that charge is the one people dispute. Once per period, and none when there is nothing to charge.
     * Answers how many were published.
     */
    private async noticesOfRenewal(now: Date, noticeDays: number, events: PendingEvents): Promise<number> {
        let sent = 0;
        for (const candidate of await this.repository.longRenewalsBefore(addDays(now, noticeDays), now)) {
            if (!renewsAutomatically(candidate, this.canChargeRecurring)) continue;
            const next = await nextChargeOf(candidate);
            if (!next || next.price.type !== "recurring" || next.total <= 0) continue;
            if (!(await this.repository.claimAutoRenewalNotice(candidate.id))) continue;
            events.add("subscription.renewing_soon", { ...subscriptionEvent(candidate), renewsAt: new Date(candidate.current_period_end).toISOString(),
                amount: next.total, currency: next.currency, card: await this.repository.paymentMethodSummaryOf(candidate.id) });
            sent++;
        }
        return sent;
    }

    /**
     * What the notice of the end of a trial says: the mode the trial started with and, in the mode "start" or when there is nothing to pay, what will be charged
     * (nextChargeOf: the price minus the coupon and the credit of the owner that apply) and the card that will pay it (when the provider told its brand and last 4 digits).
     */
    private async trialChargeOf(trial: Subscription): Promise<{ cardMode: "end" | "start"; chargeAmount: number | null; currency: string | null; card: PaymentMethodSummary | null }> {
        // "start" with no method held any more (a PayPal trial canceled and resumed) asks for one, like "end"
        const held = Boolean(trial.payment_method_ref || trial.provider_subscription_id);
        const cardMode = held ? await this.repository.trialCardModeOf(trial.id) : "end";
        // The same next charge every screen shows, and the one that is made when the trial ends
        const next = await nextChargeOf(trial);
        if (next && renewsForFree(trial, next)) return { cardMode, chargeAmount: 0, currency: next.currency, card: null };
        if (!next || cardMode === "end") return { cardMode, chargeAmount: null, currency: null, card: null };
        return { cardMode, chargeAmount: next.total, currency: next.currency, card: await this.repository.paymentMethodSummaryOf(trial.id) };
    }

    /** What happens to [due] when its period ended (see runMaintenance). */
    private async periodEnded(due: Subscription, now: Date, result: MaintenanceResult, events: PendingEvents): Promise<void> {
        const price = await getPrice(due.price_id);
        if (due.complimentary && !due.cancel_at_period_end) {
            // Phase 2.1p.2: a gift of the platform is never charged nor set past_due. Before its end (or forever) the next free period
            // starts by itself, with the credits of the plan; at its end it expires and the owner is on the default plan
            const outcome = await this.complimentaryPeriodEnded(due.id, now, events);
            if (outcome === "expired") result.expired++;
            else result.periodsStarted += outcome;
            return;
        }
        if (!due.cancel_at_period_end && due.status === "active" && this.paidInAdvance(due, price)) {
            // Paid in advance: the next periods start by themselves (until expires_at for a prepaid one)
            result.periodsStarted += await withTransaction(async (manager) => {
                const locked = (await this.repository.findSubscription(due.id, manager, true)) as Subscription;
                let started = 0;
                while (new Date(locked.current_period_end) <= now && started < 60) {
                    if (locked.expires_at && new Date(locked.current_period_end) >= new Date(locked.expires_at)) break;
                    const start = new Date(locked.current_period_end);
                    locked.current_period_start = start;
                    locked.current_period_end = price?.type === "prepaid" ? this.cappedPeriodEnd(locked, price, start) : periodEndOf(price, start);
                    await this.repository.saveSubscription(locked, manager);
                    if (await this.startPeriod(locked, manager, events)) started++;
                }
                return started;
            });
            return;
        }
        // [due] was read without a lock: everything below is decided on the row read again with its lock, so a payment, more seats or a
        // cancel made at this same moment is never lost nor written over
        const step = await withTransaction(async (manager) => {
            const own = new PendingEvents();
            const locked = await this.repository.findSubscription(due.id, manager, true);
            if (!locked || (locked.status !== "trialing" && locked.status !== "active") || locked.paused_at || new Date(locked.current_period_end) > now) return null;
            if (locked.cancel_at_period_end) return { did: "canceled" as const, subscription: await this.end(locked, "canceled", manager, own), own };
            const lockedPrice = await getPrice(locked.price_id);
            if (lockedPrice?.type === "prepaid" || lockedPrice?.type === "lifetime") {
                // More periods were paid at this moment: the next run starts them
                if (locked.status === "active" && this.paidInAdvance(locked, lockedPrice)) return null;
                // A prepaid one whose paid periods are over: it ends (it never renews by itself)
                return { did: "expired" as const, subscription: await this.end(locked, "expired", manager, own), own };
            }
            // A downgrade waits for this moment: the renewal is of the new price
            if (locked.scheduled_price_id) await this.applyScheduledChange(locked, manager, own);
            // Nothing to charge: nobody has to pay it, by hand nor with a saved card
            if (await this.renewFree(locked, own)) return { did: "renewed" as const, subscription: locked, own };
            // The renewal is charged by a job; the subscription stays active while it runs
            if (!locked.provider_subscription_id && locked.provider && locked.payment_method_ref && this.canChargeRecurring(locked.provider)) return { did: "charge" as const, subscription: locked, own };
            // The provider that renews it by itself charges the period (or the first one after a trial) and tells us how it went: the
            // subscription stays as it is while it waits for that notice. A silent provider is asked (PaymentMaintenance.askSilentProviders), and
            // only the grace days with no answer at all count as late
            if (locked.provider_subscription_id &&
                now.getTime() < new Date(locked.current_period_end).getTime() + ConfigManager.getInstance().getConfig().PLANS.GRACE_DAYS * 86_400_000) {
                return { did: "wait" as const, subscription: locked, own };
            }
            // No charge failed here: the notice asks to pay, it never says that a charge was refused
            return { did: "late" as const, subscription: await this.markPastDue(locked, manager, own, systemContext(), false), own };
        });
        if (!step) return;
        events.addAll(step.own);
        if (step.did === "canceled") {
            result.canceled++;
        } else if (step.did === "expired") {
            result.expired++;
        } else if (step.did === "charge") {
            await this.enqueueRenewal(step.subscription);
            result.renewalsQueued++;
        } else if (step.did === "late") {
            result.pastDue++;
        } else if (step.did === "renewed") {
            result.periodsStarted++;
        }
    }

    /**
     * Renews [subscription], whose period ended, when its next one has nothing to charge (see renewsForFree): the same charge of 0 its owner makes by
     * hand. Its key is the end it renews, so two runs renew it once. [subscription] itself is not changed here: its row is. False when somebody has to pay it, or when the charge of 0 can no longer be
     * made (the credit paid something else at this moment).
     */
    async renewFree(subscription: Subscription, events: PendingEvents): Promise<boolean> {
        const next = await nextChargeOf(subscription);
        if (!next || !renewsForFree(subscription, next)) return false;
        const periodEnd = new Date(subscription.current_period_end).toISOString();
        try {
            const free = await this.applyFreeCharge(ownerOfSubscription(subscription), next.planCode, next.price, next.quantity, "renewal", next.discount, next.redemptionId, undefined, subscription.id,
                { key: `renewal:${subscription.id}:${periodEnd}`, hash: null, userId: null });
            events.addAll(free.events);
            return !free.again;
        } catch (error) {
            if (error instanceof SubscriptionError) return false;
            throw error;
        }
    }

    /** Whether the next period of [subscription] is already paid by its price: a lifetime one, or a prepaid one with periods left. */
    private paidInAdvance(subscription: Subscription, price: CatalogPrice | null): boolean {
        return price?.type === "lifetime" || (price?.type === "prepaid" && subscription.expires_at !== null && new Date(subscription.expires_at) > new Date(subscription.current_period_end));
    }

    /**
     * Phase 2.1p.2: the period of the complimentary subscription [id] ended (its row is locked). Before expires_at (or with no end) the
     * next free periods start, each with billing.period_started (the credits of the plan): answers how many. At expires_at it expires
     * (subscription.expired: the plan fit of 2.1p runs and the owner is on the default plan): answers "expired".
     */
    private async complimentaryPeriodEnded(id: number, now: Date, events: PendingEvents): Promise<number | "expired"> {
        return withTransaction(async (manager) => {
            const locked = await this.repository.findSubscription(id, manager, true);
            if (!locked || !isCurrent(locked) || new Date(locked.current_period_end) > now) return 0;
            const price = await getPrice(locked.price_id);
            let started = 0;
            while (new Date(locked.current_period_end) <= now && started < 60) {
                if (locked.expires_at && new Date(locked.current_period_end) >= new Date(locked.expires_at)) {
                    await this.end(locked, "expired", manager, events);
                    return "expired";
                }
                const start = new Date(locked.current_period_end);
                Object.assign(locked, { current_period_start: start, current_period_end: complimentaryPeriodEnd(price, start, locked.expires_at) });
                await this.repository.saveSubscription(locked, manager);
                if (await this.startPeriod(locked, manager, events)) started++;
            }
            return started;
        });
    }

    /** The scheduled downgrade of [subscription] (its row read with the lock in [manager], see periodEnded) takes the place of its price (its plan and its seats too). */
    private async applyScheduledChange(subscription: Subscription, manager: EntityManager, events: PendingEvents): Promise<void> {
        const price = await getPrice(subscription.scheduled_price_id);
        const target = price ? (await planCatalog()).byId.get(price.planId) : undefined;
        if (price && target) {
            Object.assign(subscription, { price_id: price.id, plan_code: target.code, quantity: chargedSeats(price, subscription.scheduled_quantity) });
        }
        Object.assign(subscription, { scheduled_price_id: null, scheduled_quantity: null });
        await this.repository.saveSubscription(subscription, manager);
        await this.repository.cancelScheduledChanges(subscription.id, manager, "applied");
        if (price) events.add("subscription.renewed", subscriptionEvent(subscription));
    }

    /**
     * The downgrade of subscription [id] whose next period was paid before the end (see PaidAhead.ts), when its date came: the plan and the
     * price change, the period that was paid starts (billing.period_started: the credits of the new plan) and nothing is charged. The row
     * of the subscription is locked and its change is claimed, so two runs (or two processes) apply it once. False when there was nothing to apply.
     */
    private async applyPaidScheduledChange(id: number, now: Date, events: PendingEvents): Promise<boolean> {
        return withTransaction(async (manager) => {
            const locked = await this.repository.findSubscription(id, manager, true);
            if (!locked || locked.status !== "active" || locked.paused_at || !locked.scheduled_price_id || new Date(locked.current_period_end) <= now) return false;
            const change = await this.repository.scheduledChangeOf(locked.id, manager, true);
            if (!change || new Date(change.effective_at) > now || !scheduledChangePaid(locked, change)) return false;
            return this.applyPaidChange(locked, change, manager, events, systemContext());
        });
    }

    /**
     * The period of subscription [id] that was paid before its date (POST /me/subscription/renew, or a free renewal), when its date came:
     * it is recorded and billing.period_started is published (the credits of the plan). The row of the subscription is locked and the
     * period is unique per (subscription, start), so two runs (or two processes) start it once. A paid downgrade waiting for this same
     * moment is never started here with the old plan: applyPaidChange does it with the new one. False when there was nothing to start.
     */
    private async startDuePeriod(id: number, now: Date, events: PendingEvents): Promise<boolean> {
        return withTransaction(async (manager) => {
            const locked = await this.repository.findSubscription(id, manager, true);
            if (!locked || locked.status !== "active" || locked.paused_at || new Date(locked.current_period_start) > now || new Date(locked.current_period_end) <= now) return false;
            if (locked.scheduled_price_id && scheduledChangePaid(locked, await this.repository.scheduledChangeOf(locked.id, manager, true))) return false;
            return this.startPeriod(locked, manager, events);
        });
    }

    /** Applies the paid downgrade [change] to [subscription] (locked by the caller) and starts the period that was paid. False when another run took it. */
    private async applyPaidChange(subscription: Subscription, change: SubscriptionChange, manager: EntityManager, events: PendingEvents, context: EventContext): Promise<boolean> {
        if (!(await this.repository.claimScheduledChange(change.id, manager))) return false;
        const price = await getPrice(subscription.scheduled_price_id);
        const target = price ? (await planCatalog()).byId.get(price.planId) : undefined;
        if (price && target) Object.assign(subscription, { price_id: price.id, plan_code: target.code, quantity: chargedSeats(price, subscription.scheduled_quantity) });
        Object.assign(subscription, { scheduled_price_id: null, scheduled_quantity: null });
        const saved = await this.repository.saveSubscription(subscription, manager);
        // Another change that waited is replaced by this one
        await this.repository.cancelScheduledChanges(saved.id, manager);
        await this.startPeriod(saved, manager, events, context);
        events.add("subscription.changed", { ...subscriptionEvent(saved, context), changeId: change.id, fromPriceId: change.from_price_id, toPriceId: change.to_price_id,
            ...changedSeats(change), kind: change.kind, status: "applied", credit: Number(change.credit), charge: Number(change.charge),
            effectiveAt: new Date(change.effective_at).toISOString(), fromSchedule: true });
        return true;
    }

    /**
     * 2.1r: the next period of [subscription] is paid for [quantity] seats (or at another price) while the one in course has others (seats were
     * added while their payment waited, or a paid downgrade took its place): what it has now stays, and a change that waits for [start] (already
     * paid, see PaidAhead.ts) gives it what was paid then.
     */
    private async deferPaidSeats(subscription: Subscription, payment: Pick<Payment, "id" | "user_id">, price: CatalogPrice | null, quantity: number | null, start: Date, manager: EntityManager): Promise<void> {
        if (!price) return;
        const from = await getPrice(subscription.price_id);
        const length = (priced: CatalogPrice) => periodEndOf(priced, start).getTime() - start.getTime();
        const more = from !== null && isUpgrade(periodTotal(from, subscription.quantity), length(from), periodTotal(price, quantity), length(price));
        await this.repository.cancelScheduledChanges(subscription.id, manager);
        Object.assign(subscription, { scheduled_price_id: price.id, scheduled_quantity: quantity });
        await this.repository.saveChange({
            subscription_id: subscription.id, tenant_id: subscription.tenant_id ?? null, owner_id: ownerOfSubscription(subscription).ownerId, user_id: payment.user_id,
            from_price_id: subscription.price_id, to_price_id: price.id, from_quantity: subscription.quantity, to_quantity: quantity, kind: more ? "upgrade" : "downgrade",
            status: "scheduled", effective_at: start, credit: 0, charge: 0, payment_id: payment.id || null, idempotency_key: `renewal:${payment.id || randomUUID()}`,
        }, manager);
    }

    /**
     * The subscription that [providerSubscriptionId] of [provider] renews, or renewed before it ended or another one took its place (a charge
     * that still arrives is of its owner). Its row is locked. Null: nothing of Tenshi.
     */
    async byProvider(provider: string, providerSubscriptionId: string, manager: EntityManager): Promise<Subscription | null> {
        const found = await this.repository.findByProvider(provider, providerSubscriptionId, manager);
        if (found) return found;
        const ended = await this.repository.endedByProvider(provider, providerSubscriptionId, manager);
        return ended === null ? null : this.repository.findSubscription(ended, manager, true);
    }

    /**
     * Whether a charge that arrives at [now] is the one that opened the subscription of the provider, already paid by [opening] (the payment
     * of its checkout, null when it is not known): PayPal "automatic" tells it right when it is activated, and it renews nothing. A real
     * renewal arrives a period later (and the first charge after a free trial, which opened with nothing charged, at its end).
     */
    isOpeningCharge(subscription: Subscription, opening: Pick<Payment, "purpose" | "amount" | "succeeded_at"> | null, now: Date = new Date()): boolean {
        const start = new Date(subscription.current_period_start).getTime();
        const half = (new Date(subscription.current_period_end).getTime() - start) / 2;
        if (opening?.succeeded_at) return opening.purpose !== "trial_setup" && Number(opening.amount) > 0 && now.getTime() < new Date(opening.succeeded_at).getTime() + half;
        return subscription.status !== "trialing" && now.getTime() < start + half;
    }

    /**
     * A provider that renews subscriptions by itself says how a renewal went, or that it ended there (inside the transaction [manager]). The
     * provider rules: its dates are the ones of the period ([options.periodStart], [options.periodEnd], when its notice has them), so a month
     * that starts on the 31st does not move. [ignored] says why nothing changed.
     *   renewed   [options.payment] (the charge, already saved) pays the next period. It is a credit of the owner when that subscription is
     *             not the one that runs, its company is suspended or the period was already paid.
     *   failed    past_due; never for a period that is already paid (a late notice).
     *   canceled  the subscription ends, unless the owner had canceled it at the end of the period.
     */
    async applyProviderSubscriptionEvent(provider: string, providerSubscriptionId: string, kind: "renewed" | "failed" | "canceled", manager: EntityManager,
                                         options: { payment?: Payment | null; periodStart?: Date | null; periodEnd?: Date | null; now?: Date } = {}):
        Promise<{ subscription: Subscription | null; events: PendingEvents; ignored: string | null }> {
        const now = options.now ?? new Date();
        const events = new PendingEvents();
        const found = await this.byProvider(provider, providerSubscriptionId, manager);
        if (!found) return { subscription: null, events, ignored: "no subscription matches the event" };
        const ignored = (why: string) => ({ subscription: found, events, ignored: why });
        const runs = isCurrent(found) && found.provider === provider && found.provider_subscription_id === providerSubscriptionId;
        const paidUntil = new Date(found.current_period_end).getTime();
        const half = (paidUntil - new Date(found.current_period_start).getTime()) / 2;
        const same = Math.min(SAME_PERIOD_MS, half);
        const alreadyPaid = options.periodEnd ? options.periodEnd.getTime() < paidUntil + same : false;

        if (kind === "renewed") {
            const why = !runs ? "the subscription it renews ended, or is renewed in another way" : found.paused_at ? "its company is suspended" : alreadyPaid ? "the period it pays was already paid" : null;
            if (why === null) {
                const renewed = await this.renewedByProvider(found, options, now, manager, events);
                // It was set to end and its provider did not know (an older version did not tell it what the platform canceled): told now
                if (renewed.cancel_at_period_end) await this.cancelAtProvider(renewed);
                return { subscription: renewed, events, ignored: null };
            }
            if (!options.payment) return ignored(why);
            const kept = await this.keepAsCredit(options.payment, ownerOfSubscription(found), why, manager, systemContext(), runs ? {} : { providerSubscriptionId, subscriptionId: found.id });
            return { subscription: found, events: kept.events, ignored: null };
        }
        if (kind === "failed") {
            if (!runs) return ignored("the subscription ended, or is renewed in another way");
            if (found.paused_at) return ignored("the company is suspended");
            // With no dates the failure is of the period that ends: a notice that arrives with more than a day of it left is an old one
            if (options.periodEnd ? alreadyPaid : paidUntil - now.getTime() > same) return ignored("a late notice: the period is already paid");
            return { subscription: await this.markPastDue(found, manager, events), events, ignored: null };
        }
        await this.endings.confirm(provider, providerSubscriptionId, found.id, manager);
        if (!runs) return ignored("the subscription ended, or is renewed in another way");
        if (found.provider_paused_at) {
            // Tenshi paused this subscription at the provider and the provider says it ended (PayPal after the cancel that frees it, or the
            // customer ended it from PayPal): it is not the end of the plan, the provider just holds nothing now; Tenshi renews by hand
            found.provider_subscription_id = null;
            found.provider_paused_at = null;
            return { subscription: await this.repository.saveSubscription(found, manager), events, ignored: null };
        }
        if (found.cancel_at_period_end && paidUntil > now.getTime()) {
            // The owner canceled at the end of the period and the provider ended its side sooner (PayPal cancels at once): nothing more
            // is charged, and the access stays until the period ends (the job ends it then)
            found.provider_subscription_id = null;
            return { subscription: await this.repository.saveSubscription(found, manager), events, ignored: null };
        }
        return { subscription: await this.end(found, "canceled", manager, events, systemContext(), null, "provider_canceled"), events, ignored: null };
    }

    /** The provider charged the next period of [subscription] (locked) with [paid.payment]: it starts at [paid.periodStart], or where the one before it ended. */
    private async renewedByProvider(subscription: Subscription, paid: { payment?: Payment | null; periodStart?: Date | null; periodEnd?: Date | null }, now: Date, manager: EntityManager,
                                    events: PendingEvents): Promise<Subscription> {
        const fromTrial = subscription.status === "trialing";
        // The provider charged what a scheduled downgrade told it (fewer seats, a lower price): the period that starts is the one of that
        // downgrade. Reported before the old end, the job applies it then (applyPaidScheduledChange), as for a payment made before the end
        const scheduled = await getPrice(subscription.scheduled_price_id);
        const scheduledPlan = scheduled ? (await planCatalog()).byId.get(scheduled.planId) : undefined;
        const price = scheduled && scheduledPlan ? scheduled : await getPrice(subscription.price_id);
        const quantity = chargedSeats(price, scheduled && scheduledPlan ? subscription.scheduled_quantity : subscription.quantity);
        // Its notice arrives minutes or hours after the end: without its dates, the period still starts where the last one ended
        const last = new Date(subscription.current_period_end);
        const start = paid.periodStart ?? (periodEndOf(price, last) > now ? last : now);
        const end = paid.periodEnd && paid.periodEnd > start ? paid.periodEnd : periodEndOf(price, start);
        const starts = start.getTime() <= now.getTime();
        if (scheduled && scheduledPlan && starts) {
            Object.assign(subscription, { price_id: scheduled.id, plan_code: scheduledPlan.code, quantity, scheduled_price_id: null, scheduled_quantity: null });
            await this.repository.cancelScheduledChanges(subscription.id, manager, "applied");
        }
        Object.assign(subscription, { status: "active", current_period_start: start, past_due_since: null, current_period_end: end });
        const saved = await this.repository.saveSubscription(subscription, manager);
        if (price) {
            const total = periodTotal(price, quantity);
            await this.writePaid(saved, { total, paid: paid.payment ? Number(paid.payment.amount) : total, paymentId: paid.payment?.id ?? null, start, end }, now, manager);
        }
        // A renewal the provider reports before the end starts its period when its date comes (startDuePeriod), like a payment made before the end
        if (starts) await this.startPeriod(saved, manager, events);
        events.add("subscription.renewed", { ...subscriptionEvent(saved, systemContext()), ...(fromTrial ? { fromTrial: true } : {}) });
        return saved;
    }

    async list(filters: SubscriptionFilters, page: number, size: number) {
        return this.repository.list(filters, page, size);
    }

    async find(id: number): Promise<Subscription | null> {
        return this.repository.findSubscription(id);
    }

    //*************************************** */
    //   Steps shared by the operations above
    //*************************************** */

    /** A new current subscription of [owner] ([quantity]: the seats of a per-seat price; the price says whether it has any). */
    private newSubscription(owner: BillingOwner, planCode: string, price: CatalogPrice | null, quantity: number | null | undefined, status: SubscriptionStatus, start: Date, end: Date,
                            provider: string | null): Subscription {
        return Object.assign(new Subscription(), {
            user_id: owner.userId, plan_code: planCode, price_id: price?.id ?? null, quantity: chargedSeats(price, quantity), expires_at: null, expiry_notified_at: null,
            scheduled_price_id: null, scheduled_quantity: null, credit_balance: 0, status, current_owner: owner.ownerId, tenant_id: owner.tenantId,
            current_period_start: start, current_period_end: end, cancel_at_period_end: false, complimentary: false, canceled_at: null, cancel_reason: null, cancel_comment: null, replaces_subscription_id: null, past_due_since: null,
            ended_at: null, provider, provider_subscription_id: null, payment_method_ref: null, created_date: start, updated_date: start,
        });
    }

    /** [chargeFailed] false: nothing was charged (the customer pays by hand, or the provider never answered), so the notice asks to pay. */
    private async markPastDue(subscription: Subscription, manager: EntityManager, events: PendingEvents, context: EventContext = systemContext(), chargeFailed: boolean = true): Promise<Subscription> {
        if (subscription.status === "past_due") return subscription;
        // Whole seconds: the column keeps no milliseconds, and the dates computed from it (next retry, end of grace) must match what is stored
        Object.assign(subscription, { status: "past_due", past_due_since: new Date(Math.floor(Date.now() / 1000) * 1000), renewal_attempts: 0 });
        events.add("subscription.past_due", subscriptionEvent(subscription, context));
        const saved = await this.repository.saveSubscription(subscription, manager);
        this.addRenewalFailed(saved, events, context, chargeFailed);
        return saved;
    }

    /** B9: tells that a renewal charge failed, with the date of the next retry (null when none is left) and when it expires. */
    private addRenewalFailed(subscription: Subscription, events: PendingEvents, context: EventContext, chargeFailed: boolean = true): void {
        const plans = ConfigManager.getInstance().getConfig().PLANS;
        const retry = nextRetryAt(subscription, plans);
        events.add("subscription.renewal_failed", {
            ...subscriptionEvent(subscription, context), attempt: Number(subscription.renewal_attempts ?? 0),
            nextRetryAt: retry ? retry.toISOString() : null, graceEndsAt: (graceEndsAt(subscription, plans) as Date).toISOString(),
            canRetry: retry !== null,
            // false: no charge failed (the customer pays each period): the notice says "your period ended, pay to keep the plan"
            chargedByItself: chargeFailed && renewsAutomatically(subscription, this.canChargeRecurring),
        });
    }

    /**
     * It stops being current: canceled (by the owner / an admin) or expired (not renewed). [reason] is why the PLATFORM ended it (see
     * SYSTEM_CANCEL_REASONS); what the owner said when it canceled at the end of the period stays (cancel_reason is only filled when it is empty).
     * Every ending goes through here: the provider that renews it by itself is told to end it too, after the commit (ProviderEndings). Its id stays
     * on the row, so a charge that was already on its way finds its owner.
     */
    private async end(subscription: Subscription, status: "canceled" | "expired", manager: EntityManager, events: PendingEvents,
                      context: EventContext = systemContext(), via: "platform" | null = null, reason: SystemCancelReason | null = null): Promise<Subscription> {
        const now = new Date();
        Object.assign(subscription, { status, current_owner: null, scheduled_price_id: null, scheduled_quantity: null, ended_at: now,
                                      canceled_at: subscription.canceled_at ?? (status === "canceled" ? now : null),
                                      cancel_reason: status === "canceled" ? (subscription.cancel_reason ?? reason) : subscription.cancel_reason });
        const saved = await this.repository.saveSubscription(subscription, manager);
        await this.repository.cancelScheduledChanges(subscription.id, manager);
        if (saved.provider && saved.provider_subscription_id && reason !== "provider_canceled") {
            await this.endings.require(saved.provider, saved.provider_subscription_id, saved.id, manager);
        }
        events.add("subscription.expired", { ...subscriptionEvent(saved, context), ...(via ? { via } : {}) });
        return saved;
    }
}

/** The seats before and after a change, for its event (nothing for a change between prices that are not per seat). */
export function changedSeats(change: { from_quantity?: number | null; to_quantity?: number | null } | undefined): { fromQuantity?: number | null; toQuantity?: number | null } {
    const from = change?.from_quantity ?? null;
    const to = change?.to_quantity ?? null;
    return from === null && to === null ? {} : { fromQuantity: from === null ? null : Number(from), toQuantity: to === null ? null : Number(to) };
}

/** The seats the platform gives with a complimentary plan: a whole number from 1, or nothing (the limit of the plan applies). */
function assertGiftedSeats(quantity: unknown): void {
    if (quantity === undefined || quantity === null || isSeatQuantity(quantity)) return;
    throw new SubscriptionError("invalid_request", `quantity must be a whole number from 1 to ${MAX_SEATS}, or null`).withFields(fieldError("quantity", "out_of_range", { min: 1, max: MAX_SEATS }));
}

function isCurrent(subscription: Subscription): boolean {
    return CURRENT_SUBSCRIPTION_STATUSES.includes(subscription.status);
}

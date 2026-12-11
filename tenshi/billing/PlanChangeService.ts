import ConfigManager from "tenshi/config/ConfigManager";
import { Subscription } from "tenshi/entity/Subscription";
import { SubscriptionChange } from "tenshi/entity/BillingRecords";
import { EventContext } from "tenshi/events/TenshiEvents";
import { withTransaction } from "tenshi/persistance/Transaction";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { getPrice, isPriceOnSale, planCatalog } from "tenshi/billing/Plans";
import { CatalogPlan, CatalogPrice } from "tenshi/billing/PlanCatalog";
import { ChangeDecision, assertChangeAllowed, decideChange, minProratedCharge } from "tenshi/billing/ChangeDecision";
import { BillingOwner, billingOwnerOf } from "tenshi/billing/BillingOwner";
import { PendingEvents, subscriptionEvent } from "tenshi/billing/BillingEvents";
import { SubscriptionError, SubscriptionService, changedSeats, periodEndOf } from "tenshi/billing/SubscriptionService";
import { PaidAhead, paidTimeOf } from "tenshi/billing/PaidAhead";
import { FitOver, assertPlanFits, badQuantity, planFitOf, seatsToBuy } from "tenshi/billing/PlanFit";
import { chargedSeats, isSeatQuantity, periodTotal } from "tenshi/billing/SeatPricing";

/*
    A change of plan (POST /me/subscription/change). The money rule is in Proration.ts:

      - upgrade (costs more per unit of time): NOW. The unused part of the current period is a credit;
        the new period starts now and its price minus the credit is charged at once (a payment of
        purpose "change": the change applies when it succeeds, see applySucceededPayment). When the credit covers it, it applies
        with no payment and what is left stays as a credit of the owner (credit_balance). The credit is what was really paid (ADR 0033).
      - downgrade: at the END of the period (scheduled_price_id; the renewal charges the new price),
        or now like an upgrade when PLANS.DOWNGRADE_AT_PERIOD_END is false.
      - the next period already paid (before the end): a change now credits the unused part of the period in course plus the paid period;
        when that cannot be known exactly, or a downgrade whose period is paid waits, it is a 409 next_period_paid (see PaidAhead.ts).
      - during a free trial: now, without credit nor charge (the trial keeps its end).
      - only between recurring prices of the same currency.
      - 2.1r, the seats (POST /me/subscription/seats): the same change to the SAME price with another number of seats. More seats apply now
        and the billing date stays: only the added seats are charged, for the time left (no new period starts). Fewer seats are a
        downgrade: they wait for the end of the period (and must fit what is in use).
      - a prorated charge too small for a payment provider (PLANS.MIN_PRORATED_CHARGE) is not made: the change applies at once, and the next
        raise of seats of the same period pays it.

    Exactly one change per request: the change row is unique per Idempotency-Key (10 identical
    requests give 1 change and at most 1 payment) and the current subscription is locked while it is
    decided (a second change waits and finds the first one).
*/

/**
 * A downgrade that waits for the end of the period cannot be scheduled while the next period is already paid with the price of another
 * downgrade (it would replace it, and the period that was paid would have no plan): 409 next_period_paid until that period starts.
 */
function assertNotOverPaidChange(decision: ChangeDecision, paidAhead: PaidAhead | null): void {
    if (decision.when === "period_end" && paidAhead?.scheduledPaid) {
        throw new SubscriptionError("next_period_paid", "The next period is already paid with the new plan: change the plan when it starts");
    }
}

/** What a change asks to start a payment (the payments module gives it; null = payments are off). */
export type ChangePayment = (change: SubscriptionChange, subscription: Subscription) => Promise<{ payment: any; nextAction: any } | null>;

export interface ChangeRequest {
    userId: string;
    /** The new price; null = the price it has, with another number of seats (POST /me/subscription/seats) */
    toPriceId: number | null;
    /** 2.1r: the seats asked for (required when toPriceId is null; null = the client said nothing) */
    quantity?: number | null;
    /** "<owner>:<Idempotency-Key>" is the key of the change */
    idempotencyKey: string;
    requestHash: string;
    context: EventContext;
    /** How the prorated charge is paid (the route gives it: provider, flow, token); null = it cannot be charged */
    startPayment?: ChangePayment | null;
    /** 2.1r.2: where the owner comes back when the provider asks for its approval (see StartPaymentInput.returnDomain); null = the main domain */
    returnDomain?: string | null;
}

export interface ChangeResult {
    change: SubscriptionChange;
    subscription: Subscription;
    /** The payment of the prorated charge (null when nothing is charged now) */
    payment: any | null;
    nextAction: any;
    created: boolean;
}

/** What a quote knows (see PlanChangeService.quote). */
export interface ChangeQuote {
    decision: ChangeDecision;
    fromPrice: CatalogPrice;
    toPrice: CatalogPrice;
    toPlanCode: string;
    /** 2.1r: the seats after the change (null: the new price is not per seat) */
    toQuantity: number | null;
    subscription: Subscription;
    /** 2.1p: what the company has active over the limits of the new plan (empty: it fits) */
    over: FitOver[];
}

export class PlanChangeService {
    constructor(private readonly subscriptions: SubscriptionService) {}

    async change(request: ChangeRequest): Promise<ChangeResult> {
        const owner = billingOwnerOf(request.userId);
        const key = `${owner.ownerId}:${request.idempotencyKey}`.slice(0, 150);
        const repository = this.subscriptions.records;
        const previous = await repository.findChangeByKey(key);
        if (previous) return this.answerAgain(previous, request.requestHash);

        const { price: target, plan: targetPlan, quantity } = await this.targetOf(owner, request.toPriceId, request.quantity ?? null);
        // 2.1p: what the company has active must fit the new plan (a downgrade scheduled for the end of the period too, checked now; what
        // grows after it is scheduled is paused when it applies). 2.1r: with seats, they are the limit of members it is measured with
        await assertPlanFits(owner.tenantId, targetPlan.code, quantity);

        const events = new PendingEvents();
        let decided: { change: SubscriptionChange; subscription: Subscription; again?: boolean };
        try {
            decided = await withTransaction(async (manager) => {
                const current = await repository.currentOf(owner.ownerId, manager);
                if (!current) throw new SubscriptionError("not_found", "There is no current subscription to change: subscribe first (POST /me/subscription)");
                // The same request that waited for the lock of the subscription: it answers the change of the first one
                const same = await repository.findChangeByKey(key, manager);
                if (same) return { change: same, subscription: current, again: true };
                const from = await getPrice(current.price_id);
                // A change of seats is of the plan it has: when that plan changed while this request waited for the lock, it is asked again
                if (request.toPriceId === null && from?.id !== target.id) throw new SubscriptionError("invalid_request", "The plan changed at the same moment: ask for the seats again");
                assertChangeAllowed(current, from, target, quantity);
                const pending = await manager.query("SELECT id FROM subscription_changes WHERE subscription_id = ? AND status = 'pending_payment' LIMIT 1", [current.id]);
                if (pending.length > 0) throw new SubscriptionError("invalid_request", "Another change of plan is waiting for its payment: finish it or wait");

                const now = new Date();
                const fromPrice = from as CatalogPrice;
                const paid = await paidTimeOf(current, now, repository, manager);
                const decision = decideChange(current, fromPrice, target, quantity, now, ConfigManager.getInstance().getConfig().PLANS.DOWNGRADE_AT_PERIOD_END, paid,
                    minProratedCharge(target.currency));
                assertNotOverPaidChange(decision, paid.ahead);
                const upgrade = decision.kind === "upgrade";
                const atPeriodEnd = decision.when === "period_end";
                const base = { subscription_id: current.id, tenant_id: owner.tenantId, owner_id: owner.ownerId, user_id: request.userId,
                               from_price_id: fromPrice.id, to_price_id: target.id, from_quantity: chargedSeats(fromPrice, current.quantity), to_quantity: quantity,
                               added_seats_until: decision.addedSeatsUntil, kind: upgrade ? "upgrade" : "downgrade",
                               paid_up_to: paid.upTo, idempotency_key: key, request_hash: request.requestHash };

                if (atPeriodEnd) {
                    await repository.cancelScheduledChanges(current.id, manager);
                    Object.assign(current, { scheduled_price_id: target.id, scheduled_quantity: quantity });
                    await repository.saveSubscription(current, manager);
                    const change = await repository.saveChange({ ...base, status: "scheduled", effective_at: new Date(current.current_period_end), credit: 0, charge: 0 }, manager);
                    return { change, subscription: current };
                }

                // Now: a trial changes without money; otherwise the prorated credit and charge
                const { trial } = decision;
                const money = decision;
                if (money.charge > 0) {
                    const change = await repository.saveChange({ ...base, status: "pending_payment", effective_at: now, credit: money.credit, charge: money.charge }, manager);
                    return { change, subscription: current };
                }
                if (decision.addedSeatsUntil) {
                    // More seats on the same price with nothing to charge: they apply now and the period goes on with its dates
                    const raised = await this.subscriptions.addSeats(current, base, manager, { paymentId: null, owed: decision.owed });
                    return { change: await repository.saveChange({ ...base, status: "applied", effective_at: now, credit: 0, charge: 0 }, manager), subscription: raised };
                }
                // The credit covers it: refunding what paid it takes back what is left of it (a trial has none)
                await this.subscriptions.creditOfChange(current, { credit: money.credit, left: money.leftover, asked: now, since: now, upTo: paid.upTo }, manager);
                Object.assign(current, { plan_code: targetPlan.code, price_id: target.id, quantity, scheduled_price_id: null, scheduled_quantity: null,
                                         credit_balance: Number(current.credit_balance) + money.leftover });
                if (!trial) Object.assign(current, { current_period_start: now, current_period_end: periodEndOf(target, now), status: "active" });
                await repository.cancelScheduledChanges(current.id, manager);
                const saved = await repository.saveSubscription(current, manager);
                // The credit paid for this period (all of it, but a part too small to be charged)
                if (!trial) await this.subscriptions.periodPaid(saved, null, periodTotal(target, quantity) - decision.owed, manager, decision.owed);
                const change = await repository.saveChange({ ...base, status: "applied", effective_at: now, credit: money.credit, charge: 0 }, manager);
                if (!trial) await this.subscriptions.startPeriod(saved, manager, events, request.context);
                return { change, subscription: saved };
            });
        } catch (error) {
            // The same request at the same moment: the second one answers the change of the first
            if (!isDuplicateKeyError(error)) throw error;
            const raced = await repository.findChangeByKey(key);
            if (!raced) throw error;
            return this.answerAgain(raced, request.requestHash);
        }

        if (decided.again) return this.answerAgain(decided.change, request.requestHash);
        const { change, subscription } = decided;
        if (change.status !== "pending_payment") {
            events.add("subscription.changed", this.changedEvent(subscription, change, request.context));
            // A subscription the provider renews by itself: its next charge must be the price chosen, never the old one (Stripe re-prices,
            // PayPal ends it and Tenshi renews by hand). A downgrade waits for the end of the period; a change with no charge applies now.
            // Added seats do not move its date
            const back = request.returnDomain ?? null;
            const atProvider = change.added_seats_until ? await this.subscriptions.seatsAddedAtProvider(subscription, request.context, back)
                : await this.subscriptions.changeAtProvider(subscription, { price: target, quantity }, change.status === "scheduled" ? "next_cycle" : "now", request.context, back);
            events.addAll(atProvider.events);
            const approval = atProvider.approvalUrl;
            await events.publish();
            return { change, subscription, payment: null, nextAction: approval ? { type: "redirect", url: approval } : { type: "none" }, created: true };
        }
        // The prorated charge: the change applies when its payment succeeds (applySucceededPayment)
        const started = request.startPayment ? await request.startPayment(change, subscription).catch(async (error) => {
            await repository.setChangeStatus(change.id, "failed", "pending_payment");
            throw error;
        }) : null;
        if (!started) {
            await repository.setChangeStatus(change.id, "failed", "pending_payment");
            throw new SubscriptionError("invalid_request", "Payments are turned off: an upgrade with a charge needs MODULES.payments");
        }
        const fresh = (await repository.findChangeByKey(key)) as SubscriptionChange;
        return { change: fresh, subscription: (await repository.currentOf(owner.ownerId)) ?? subscription, payment: started.payment,
                 nextAction: started.nextAction, created: true };
    }

    /**
     * B1: what changing the plan of the owner of [userId] to [toPriceId] would do, with NO side effect (nothing is written, nothing
     * is charged). It uses decideChange, the same code as change(), so the charge it shows is the charge the change makes. [toPriceId] null
     * and [asked] seats: a change of seats (2.1r).
     */
    async quote(userId: string, toPriceId: number | null, asked: number | null = null, now: Date = new Date()): Promise<ChangeQuote> {
        const owner = billingOwnerOf(userId);
        const { price: target, plan: targetPlan, quantity } = await this.targetOf(owner, toPriceId, asked);
        const current = await this.subscriptions.records.currentOf(owner.ownerId);
        const from = current ? await getPrice(current.price_id) : null;
        assertChangeAllowed(current, from, target, quantity);
        const fromPrice = from as CatalogPrice;
        const paid = await paidTimeOf(current, now, this.subscriptions.records);
        const decision = decideChange(current, fromPrice, target, quantity, now, ConfigManager.getInstance().getConfig().PLANS.DOWNGRADE_AT_PERIOD_END, paid,
            minProratedCharge(target.currency));
        assertNotOverPaidChange(decision, paid.ahead);
        // 2.1p: the same fit the change checks (empty: it fits; otherwise the change answers 409 plan_over_limit)
        const { over } = await planFitOf(owner.tenantId, targetPlan.code, quantity);
        return { decision, fromPrice, toPrice: target, toPlanCode: targetPlan.code, toQuantity: quantity, subscription: current, over };
    }

    /**
     * The price, its plan and the seats a change goes to. [toPriceId] null is a change of seats (2.1r): the price is the one the subscription
     * has, also when it is not sold any more (whoever has it keeps it), and [asked] is required. To another price the seats are [asked], or
     * the ones the subscription has, or the ones in use (see seatsToBuy).
     */
    private async targetOf(owner: BillingOwner, toPriceId: number | null, asked: number | null): Promise<{ price: CatalogPrice; plan: CatalogPlan; quantity: number | null }> {
        const current = await this.subscriptions.records.currentOf(owner.ownerId);
        if (toPriceId === null) {
            if (!current) throw new SubscriptionError("not_found", "There is no current subscription to change: subscribe first (POST /me/subscription)");
            const price = await getPrice(current.price_id);
            const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
            if (current.complimentary) throw new SubscriptionError("complimentary", "This plan is complimentary: its seats are given by the platform. To pay for a plan, buy one (POST /me/subscription)");
            if (!price || !plan || !price.perSeat) throw new SubscriptionError("invalid_request", "The plan is not sold per seat: to have more members, change the plan (POST /me/subscription/change)");
            if (!isSeatQuantity(asked)) throw badQuantity(asked === null);
            return { price, plan, quantity: asked };
        }
        const price = await getPrice(toPriceId);
        const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
        if (!price || !plan || !isPriceOnSale(price) || plan.status !== "active" || price.type !== "recurring") {
            throw new SubscriptionError("invalid_plan", "price_id must be an active recurring price of an active plan (GET /plans)");
        }
        const kept = current && !current.complimentary && current.quantity !== null && current.quantity !== undefined ? Number(current.quantity) : null;
        return { price, plan, quantity: await seatsToBuy(owner.tenantId, price, asked, kept) };
    }

    /** The same Idempotency-Key again: the same change (another body with it: 422). */
    private async answerAgain(change: SubscriptionChange, hash: string): Promise<ChangeResult> {
        if (change.request_hash && change.request_hash !== hash) {
            throw new SubscriptionError("idempotency_key_reused", "This Idempotency-Key was already used with a different change");
        }
        const subscription = (await this.subscriptions.records.findSubscription(change.subscription_id)) as Subscription;
        return { change, subscription, payment: null, nextAction: { type: "none" }, created: false };
    }

    private changedEvent(subscription: Subscription, change: SubscriptionChange, context: EventContext) {
        return { ...subscriptionEvent(subscription, context), changeId: change.id, fromPriceId: change.from_price_id, toPriceId: change.to_price_id,
                 ...changedSeats(change), kind: change.kind, status: change.status, credit: Number(change.credit), charge: Number(change.charge),
                 effectiveAt: new Date(change.effective_at).toISOString() };
    }
}

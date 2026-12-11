import { EntityManager } from "typeorm";
import { Payment } from "tenshi/entity/Payment";
import { Subscription } from "tenshi/entity/Subscription";
import { BillingOwner, ownerOfPaid } from "tenshi/billing/BillingOwner";
import { CreditSource, creditOf } from "tenshi/billing/PaidPeriods";
import { getPrice } from "tenshi/billing/Plans";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";

/*
    ADR 0033: the credit (credit_balance) is of the OWNER, not of one of its subscriptions. It is written in the rows of subscriptions, and
    this file is the only one that moves it between them:

      - the balance of a row is in the currency of the price of that row, so two currencies are never added up;
      - the current subscription has the whole credit of its currency: a new one (a purchase, a complimentary plan) takes what the other rows
        of the owner have in that currency (gather);
      - credit in another currency stays on the last subscription the owner had in it, and comes back when the owner buys in that currency;
      - how much of each payment became credit is written down (table payment_credits): refunding that payment takes it back, so the same money is
        never given twice.
*/

export class OwnerCredit {
    constructor(private readonly repository: SubscriptionRepository) {}

    /** What [owner] has in [currency], in minor units. */
    async of(owner: BillingOwner, currency: string): Promise<number> {
        return (await this.repository.creditRowsOf(owner, currency)).reduce((sum, row) => sum + row.credit, 0);
    }

    /** What [owner] has in each currency (only the ones with something). */
    async all(owner: BillingOwner): Promise<Array<{ currency: string; amount: number }>> {
        return this.repository.creditsOf(owner);
    }

    /**
     * Takes into [subscription] (current; the caller locked it and saves it) what the other subscriptions of [owner] have in the currency of
     * its price. Without a price nothing moves: the credit stays where it was.
     */
    async gather(subscription: Subscription, owner: BillingOwner, manager: EntityManager): Promise<void> {
        const price = await getPrice(subscription.price_id);
        if (!price) return;
        const others = (await this.repository.creditRowsOf(owner, price.currency, manager)).filter(row => row.id !== Number(subscription.id ?? 0));
        if (others.length === 0) return;
        await this.repository.clearCredit(others.map(row => row.id), manager);
        subscription.credit_balance = Number(subscription.credit_balance ?? 0) + others.reduce((sum, row) => sum + row.credit, 0);
    }

    /**
     * [subscription] (current; the caller locked it and saves it) goes to a price in [currency] (null: to none), and its balance does not go with
     * it when it is in another one: it stays with the owner, on another of its subscriptions.
     */
    async leave(subscription: Subscription, owner: BillingOwner, currency: string | null, manager: EntityManager): Promise<void> {
        const from = await getPrice(subscription.price_id);
        const amount = Number(subscription.credit_balance ?? 0);
        if (!from || amount <= 0 || from.currency === currency) return;
        if (await this.give(owner, from.currency, amount, subscription, manager, subscription.id)) subscription.credit_balance = 0;
    }

    /**
     * Gives [amount] in [currency] to [owner]: on its current subscription when it is in that currency, else on the last one it had in it.
     * Without any, the one that [bought] paid and never started keeps it (it is written as ended). Null: not even its price exists any more,
     * so the credit has no place and the caller tells the platform. [notIn]: never on that one (it leaves the currency, see leave).
     */
    async give(owner: BillingOwner, currency: string, amount: number, bought: { plan_code: string | null; price_id?: number | null }, manager: EntityManager, notIn: number = 0): Promise<Subscription | null> {
        const place = await this.repository.creditPlaceOf(owner, currency, manager, notIn);
        if (place !== null) {
            await this.repository.addCredit(place, amount, manager);
            return this.repository.findSubscription(place, manager);
        }
        const price = await getPrice(bought.price_id ?? null);
        if (!price || price.currency !== currency || !bought.plan_code) return null;
        const now = new Date();
        return this.repository.saveSubscription({
            user_id: owner.userId, tenant_id: owner.tenantId, current_owner: null, plan_code: bought.plan_code, price_id: price.id, quantity: null, credit_balance: amount,
            status: "canceled", current_period_start: now, current_period_end: now, canceled_at: now, ended_at: now, cancel_reason: "plan_replaced", cancel_at_period_end: false,
            complimentary: false, provider: null, provider_subscription_id: null, payment_method_ref: null,
        }, manager);
    }

    /**
     * The money of [sources] is a credit now: [kept] of it (all of it) is in the balance of the owner, and the rest paid a change of plan at once. It is
     * written for each payment, so a refund of that payment takes back what is in the balance and knows what was already used.
     */
    async cameFrom(sources: CreditSource[], manager: EntityManager, kept: number = creditOf(sources)): Promise<void> {
        let left = kept;
        for (const { paymentId, amount } of sources) {
            const inBalance = Math.min(amount, left);
            left -= inBalance;
            if (paymentId !== null && amount > 0) await this.repository.addPaymentCredit(paymentId, inBalance, amount - inBalance, manager);
        }
    }

    /**
     * [refunded] of [payment] (locked by the caller) went back to who paid: what it had become a credit of the owner is taken back, in the
     * transaction of the refund. Never more than the refund, than what became credit, or than what the owner still has. Answers what was taken,
     * and what was not because the owner had already used it.
     */
    async takeBack(payment: Payment, refunded: number, manager: EntityManager): Promise<{ taken: number; used: number }> {
        const owner = ownerOfPaid(payment);
        // The current subscription first, locked: a purchase or a change in course, which turns what was not used into credit, ends before this
        await this.repository.currentOf(owner.ownerId, manager);
        const rows = await this.repository.creditRowsOf(owner, payment.currency, manager);
        const { rest, spent } = await this.repository.paymentCreditOf(payment.id, manager);
        const credited = Math.min(refunded, rest);
        let left = credited;
        for (const row of rows) {
            const amount = Math.min(left, row.credit);
            if (amount <= 0) continue;
            await this.repository.takeCredit(row.id, amount, manager);
            left -= amount;
        }
        const taken = credited - left;
        if (taken > 0) await this.repository.takePaymentCredit(payment.id, taken, manager);
        return { taken, used: Math.min(refunded - taken, rest - taken + spent) };
    }
}

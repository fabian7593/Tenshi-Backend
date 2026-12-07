import { EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { Subscription, SubscriptionStatus } from "tenshi/entity/Subscription";
import { BillingTrial, SubscriptionChange, SubscriptionPeriod } from "tenshi/entity/BillingRecords";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";

/** Filters of the admin listing (GET /subscriptions). */
export interface SubscriptionFilters {
    userId?: string | null;
    status?: string | null;
    planCode?: string | null;
}

/** A subscription row of a query written by hand, with its numbers as numbers. */
export function subscriptionOf(row: any): Subscription {
    return Object.assign(new Subscription(), row, { credit_balance: Number(row.credit_balance ?? 0) });
}

/**
 * The SQL of subscriptions. Methods with [manager] work inside a transaction of the caller.
 *
 * Multi-tenant: Subscription is a tenant entity. The owner of a current subscription is the
 * organization (current_owner), so currentOf(<organization>) only reaches it; the reads by id and
 * the admin list add the condition of the organization of the request (tenantClause), so the
 * organization A never reads nor changes a subscription of B. Inside withoutTenant() (the jobs)
 * there is no condition.
 */
export class SubscriptionRepository extends GenericRepository {

    constructor() {
        super(Subscription);
    }

    private async target(manager?: EntityManager): Promise<EntityManager> {
        return manager ?? this.getEntityManager();
    }

    /** The organization of the request in multi-tenant mode ([] in single mode or inside withoutTenant). */
    private tenantClause(): { params: string[] } {
        const tenant = this.tenantWhere() as Record<string, string> | null;
        return { params: tenant ? [Object.values(tenant)[0]] : [] };
    }

    /** The current subscription of an owner (trialing, active or past_due), or null. FOR UPDATE inside a transaction. */
    async currentOf(ownerId: string, manager?: EntityManager): Promise<Subscription | null> {
        const target = await this.target(manager);
        const rows = await target.query(
            `SELECT * FROM subscriptions WHERE current_owner = ? LIMIT 1${manager ? " FOR UPDATE" : ""}`, [ownerId]);
        return rows.length > 0 ? subscriptionOf(rows[0]) : null;
    }

    /** The subscription [id] (of the organization of the request, in multi-tenant mode); FOR UPDATE with [lock]. */
    async findSubscription(id: number, manager?: EntityManager, lock: boolean = false): Promise<Subscription | null> {
        const target = await this.target(manager);
        const tenant = this.tenantClause();
        const locked = lock && manager !== undefined;
        const sql = tenant.params.length > 0
            ? (locked ? "SELECT * FROM subscriptions WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE" : "SELECT * FROM subscriptions WHERE id = ? AND tenant_id = ? LIMIT 1")
            : (locked ? "SELECT * FROM subscriptions WHERE id = ? LIMIT 1 FOR UPDATE" : "SELECT * FROM subscriptions WHERE id = ? LIMIT 1");
        const rows = await target.query(sql, [id, ...tenant.params]);
        return rows.length > 0 ? subscriptionOf(rows[0]) : null;
    }

    async findByProvider(provider: string, providerSubscriptionId: string, manager?: EntityManager): Promise<Subscription | null> {
        const target = await this.target(manager);
        return target.findOne(Subscription, { where: { provider, provider_subscription_id: providerSubscriptionId }, order: { id: "DESC" } });
    }

    async saveSubscription(subscription: Partial<Subscription>, manager?: EntityManager): Promise<Subscription> {
        const target = await this.target(manager);
        return target.save(Subscription, Object.assign(new Subscription(), subscription));
    }

    /**
     * The ones of [statuses] whose period ended before [now] (every organization: called by the jobs). The jobs never see a paused
     * subscription (paused_at: the company is suspended): no renewal, no retry, no dunning, no expiry while it is.
     */
    async periodEndedBefore(statuses: SubscriptionStatus[], now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status IN (?) AND current_period_end <= ? AND paused_at IS NULL ORDER BY id LIMIT ?", [statuses, now, limit]);
        return rows.map(subscriptionOf);
    }

    /** The past_due ones whose renewal is missing since before [before]. */
    async pastDueSince(before: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'past_due' AND past_due_since <= ? AND paused_at IS NULL ORDER BY id LIMIT ?", [before, limit]);
        return rows.map(subscriptionOf);
    }

    /**
     * B9: the past_due ones whose retry number [attempt] (0 = the first retry) is due: past_due_since is on or before [before]
     * (= now minus RETRY_DAYS[attempt]). They are charged by Tenshi with a saved method.
     */
    async retriesDue(attempt: number, before: Date, limit: number = 200): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'past_due' AND renewal_attempts = ? AND past_due_since <= ? AND provider IS NOT NULL " +
            "AND payment_method_ref IS NOT NULL AND provider_subscription_id IS NULL AND paused_at IS NULL ORDER BY id LIMIT ?", [attempt, before, limit]);
        return rows.map(subscriptionOf);
    }

    /** Takes retry number [attempt] of [id] (true for exactly one caller: the UPDATE moves renewal_attempts from attempt to attempt + 1). */
    async claimRetry(id: number, attempt: number): Promise<boolean> {
        const target = await this.target();
        const result: any = await target.query("UPDATE subscriptions SET renewal_attempts = ? WHERE id = ? AND status = 'past_due' AND renewal_attempts = ?", [attempt + 1, id, attempt]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /** B9: the free trials that end on or before [before] (and after [now]) and were not told yet. */
    async trialsEndingBefore(before: Date, now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'trialing' AND current_owner IS NOT NULL AND trial_notified_at IS NULL AND current_period_end <= ? " +
            "AND current_period_end > ? AND cancel_at_period_end = 0 AND paused_at IS NULL ORDER BY id LIMIT ?", [before, now, limit]);
        return rows.map(subscriptionOf);
    }

    /** Marks the notice of the trial of [id] as sent; true for exactly one caller. */
    async claimTrialNotice(id: number, now: Date): Promise<boolean> {
        const target = await this.target();
        const result: any = await target.query("UPDATE subscriptions SET trial_notified_at = ? WHERE id = ? AND trial_notified_at IS NULL AND status = 'trialing'", [now, id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /**
     * The active subscriptions whose period ends on or before [before] (and after [now]), that the owner pays by hand as far as the
     * database can tell (no provider subscription), that do not end at the period end, and whose notice (or last-day reminder) for this
     * period end was not sent yet. The caller drops the ones whose saved method Tenshi can charge.
     */
    async renewalNoticeCandidates(before: Date, now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'active' AND current_owner IS NOT NULL AND provider_subscription_id IS NULL AND cancel_at_period_end = 0 " +
            "AND current_period_end <= ? AND current_period_end > ? AND paused_at IS NULL " +
            "AND (renewal_reminded_for IS NULL OR renewal_reminded_for <> current_period_end) ORDER BY id LIMIT ?", [before, now, limit]);
        return rows.map(subscriptionOf);
    }

    /**
     * Takes the notice of the current period end of [id] (true for exactly one caller). [lastDay] is the reminder of the final day,
     * which also takes the first notice (nothing is sent twice for one period); the first notice is only taken when it was not yet.
     */
    async claimRenewalNotice(id: number, lastDay: boolean): Promise<boolean> {
        const target = await this.target();
        const result: any = lastDay
            ? await target.query("UPDATE subscriptions SET renewal_reminded_for = current_period_end, renewal_notified_for = current_period_end " +
                "WHERE id = ? AND status = 'active' AND (renewal_reminded_for IS NULL OR renewal_reminded_for <> current_period_end)", [id])
            : await target.query("UPDATE subscriptions SET renewal_notified_for = current_period_end " +
                "WHERE id = ? AND status = 'active' AND (renewal_notified_for IS NULL OR renewal_notified_for <> current_period_end)", [id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /** The prepaid subscriptions that end before [before] and were not told yet (the notice before the end). */
    async expiringBefore(before: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE current_owner IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= ? AND expiry_notified_at IS NULL " +
            "AND paused_at IS NULL ORDER BY id LIMIT ?",
            [before, limit]);
        return rows.map(subscriptionOf);
    }

    async list(filters: SubscriptionFilters, page: number, size: number): Promise<{ rows: Subscription[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("s");
        if (filters.userId) query.andWhere("s.user_id = :userId", { userId: filters.userId });
        if (filters.status) query.andWhere("s.status = :status", { status: filters.status });
        if (filters.planCode) query.andWhere("s.plan_code = :planCode", { planCode: filters.planCode });
        // Multi-tenant: only the subscriptions of the organization of the request
        const tenant = this.tenantWhere() as Record<string, string> | null;
        if (tenant) query.andWhere("s.tenant_id = :tenantId", { tenantId: Object.values(tenant)[0] });
        const [rows, total] = await query.orderBy("s.id", "DESC").skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    //*************************************** */
    //   Trials, periods and changes
    //*************************************** */

    /** Whether [ownerId] ever had a free trial (one per owner, whatever the plan). */
    async hasHadTrial(ownerId: string, manager?: EntityManager, accountId: string | null = null): Promise<boolean> {
        const target = await this.target(manager);
        if (accountId !== null) {
            return (await target.query("SELECT id FROM billing_trials WHERE owner_id = ? OR owner_account_id = ? LIMIT 1", [ownerId, accountId])).length > 0;
        }
        return (await target.query("SELECT id FROM billing_trials WHERE owner_id = ? LIMIT 1", [ownerId])).length > 0;
    }

    /** The mode the trial of subscription [subscriptionId] started with ("end" when it has no trial row). */
    async trialCardModeOf(subscriptionId: number, manager?: EntityManager): Promise<"end" | "start"> {
        const target = await this.target(manager);
        const rows = await target.query("SELECT card_mode FROM billing_trials WHERE subscription_id = ? LIMIT 1", [subscriptionId]);
        return rows?.[0]?.card_mode === "start" ? "start" : "end";
    }

    /** The provider ended its subscription [providerSubscriptionId]: subscription [subscriptionId] no longer points at it. */
    async clearProviderSubscription(subscriptionId: number, providerSubscriptionId: string, manager?: EntityManager): Promise<void> {
        const target = await this.target(manager);
        await target.query("UPDATE subscriptions SET provider_subscription_id = NULL WHERE id = ? AND provider_subscription_id = ?", [subscriptionId, providerSubscriptionId]);
    }

    /** The brand and last 4 digits of the card a trial saved (what the provider told), or null. */
    async paymentMethodSummaryOf(subscriptionId: number, manager?: EntityManager): Promise<{ brand: string; last4: string } | null> {
        const target = await this.target(manager);
        const rows = await target.query("SELECT metadata FROM payments WHERE subscription_id = ? AND purpose = 'trial_setup' AND status = 'succeeded' ORDER BY id DESC LIMIT 1", [subscriptionId]);
        const raw = rows?.[0]?.metadata;
        try {
            const method = (typeof raw === "string" ? JSON.parse(raw) : raw)?.payment_method;
            return method?.last4 ? { brand: String(method.brand ?? "card"), last4: String(method.last4) } : null;
        } catch {
            return null;
        }
    }

    /** The account behind an owner: the creator of the organization (multi mode) or the user itself (single). */
    async accountOf(owner: { ownerId: string; tenantId: string | null; userId: string }, manager?: EntityManager): Promise<string> {
        if (owner.tenantId === null) return owner.userId;
        const target = await this.target(manager);
        const rows = await target.query("SELECT created_by FROM organizations WHERE id = ? LIMIT 1", [owner.tenantId]);
        return String(rows?.[0]?.created_by ?? owner.userId);
    }

    /**
     * Records the trial of an owner; false when it already had one (the unique owner_id decides,
     * also for two requests at the same moment).
     */
    async insertTrial(trial: Partial<BillingTrial>, manager: EntityManager): Promise<boolean> {
        try {
            // A duplicate key only undoes this statement (InnoDB): the transaction goes on
            await manager.query("INSERT INTO billing_trials (owner_id, owner_account_id, tenant_id, user_id, plan_code, price_id, subscription_id, ends_at, card_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [trial.owner_id, trial.owner_account_id ?? null, trial.tenant_id ?? null, trial.user_id, trial.plan_code, trial.price_id ?? null, trial.subscription_id ?? null, trial.ends_at,
                 trial.card_mode === "start" ? "start" : "end"]);
            return true;
        } catch (error) {
            if (!isDuplicateKeyError(error)) throw error;
            return false;
        }
    }

    /**
     * Records the period of [subscription] that starts at its current_period_start; false when it
     * was already recorded (then nobody publishes billing.period_started again). The subscription row
     * is locked by the caller, so two processes never record the same period.
     */
    async recordPeriod(subscription: Subscription, manager: EntityManager): Promise<SubscriptionPeriod | null> {
        // DATETIME keeps whole seconds: the start is compared and stored without its milliseconds
        const start = new Date(Math.floor(new Date(subscription.current_period_start).getTime() / 1000) * 1000);
        const found = await manager.query("SELECT id FROM subscription_periods WHERE subscription_id = ? AND period_start = ? LIMIT 1", [subscription.id, start]);
        if (found.length > 0) return null;
        try {
            return await manager.save(SubscriptionPeriod, Object.assign(new SubscriptionPeriod(), {
                subscription_id: subscription.id, tenant_id: subscription.tenant_id ?? null,
                owner_id: subscription.current_owner ?? subscription.tenant_id ?? subscription.user_id,
                plan_code: subscription.plan_code, price_id: subscription.price_id ?? null,
                period_start: start, period_end: new Date(subscription.current_period_end),
            }));
        } catch (error) {
            // The same period recorded already (the unique index is the last word): nothing new started
            if (isDuplicateKeyError(error)) return null;
            throw error;
        }
    }

    async findChangeByKey(key: string, manager?: EntityManager): Promise<SubscriptionChange | null> {
        const target = await this.target(manager);
        return target.findOne(SubscriptionChange, { where: { idempotency_key: key } });
    }

    /**
     * The change a payment of purpose "change" pays: by its payment_id, or (the payment succeeded
     * while it was being created, before the change knew its id) the one change of its subscription
     * waiting for a payment of that price (only one can wait at a time).
     */
    async findChangeOfPayment(payment: { id: number; subscription_id: number | null; price_id: number | null }, manager: EntityManager): Promise<SubscriptionChange | null> {
        const linked = payment.id ? await manager.findOne(SubscriptionChange, { where: { payment_id: payment.id } }) : null;
        if (linked || !payment.subscription_id || !payment.price_id) return linked;
        return manager.findOne(SubscriptionChange, { where: { subscription_id: payment.subscription_id, to_price_id: payment.price_id, status: "pending_payment" } });
    }

    /** The status of change [id], only while it is [from] (a change already applied is never moved back). */
    async setChangeStatus(id: number, status: string, from: string, manager?: EntityManager): Promise<void> {
        const target = await this.target(manager);
        await target.query("UPDATE subscription_changes SET status = ? WHERE id = ? AND status = ?", [status, id, from]);
    }

    /** The payment of change [id] (written after the payment started). */
    async linkChangePayment(id: number, paymentId: number): Promise<void> {
        await (await this.target()).query("UPDATE subscription_changes SET payment_id = ? WHERE id = ?", [paymentId, id]);
    }

    async saveChange(change: Partial<SubscriptionChange>, manager?: EntityManager): Promise<SubscriptionChange> {
        const target = await this.target(manager);
        return target.save(SubscriptionChange, Object.assign(new SubscriptionChange(), change));
    }

    /** The scheduled changes of a subscription are canceled (another change replaces them). */
    async cancelScheduledChanges(subscriptionId: number, manager: EntityManager, status: "canceled" | "applied" = "canceled"): Promise<void> {
        await manager.query("UPDATE subscription_changes SET status = ? WHERE subscription_id = ? AND status = 'scheduled'", [status, subscriptionId]);
    }
}

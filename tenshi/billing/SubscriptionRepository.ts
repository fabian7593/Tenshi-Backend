import { EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { Payment } from "tenshi/entity/Payment";
import { Subscription, SubscriptionStatus } from "tenshi/entity/Subscription";
import { BillingTrial, ProviderSubscriptionEnding, SubscriptionChange, SubscriptionFreeCharge, SubscriptionPeriod } from "tenshi/entity/BillingRecords";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { likePattern } from "tenshi/generics/ListQuery";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { ownerRoleCode } from "tenshi/rbac/RoleGuard";
import { BillingOwner } from "tenshi/billing/BillingOwner";
import { PaidPeriod, PaidRow, paidPeriodsOf } from "tenshi/billing/PaidPeriods";
import type { DecidedSince } from "tenshi/billing/PaymentEffect";

/** The days a period of 6 months or more has at least (the shortest six months have 181). */
const LONG_PERIOD_DAYS = 175;

/** Filters of the admin listing (GET /subscriptions). */
export interface SubscriptionFilters {
    userId?: string | null;
    status?: string | null;
    planCode?: string | null;
    /** Multi-tenant: only this organization (the platform super admin) */
    organizationId?: string | null;
    /** A text searched in the name of the organization and the name and email of its owner */
    q?: string | null;
}

/** The person that owns a subscription (the owner of its organization, or the user in single mode). */
export interface SubscriptionPerson {
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
}

/** Whose subscription a row of the admin listing is. */
export interface SubscriptionContext {
    organization_id: string | null;
    organization_name: string | null;
    owner: SubscriptionPerson;
}

/** A subscription row of a query written by hand, with its numbers as numbers. */
export function subscriptionOf(row: any): Subscription {
    return Object.assign(new Subscription(), row, { credit_balance: Number(row.credit_balance ?? 0), complimentary: Number(row.complimentary ?? 0) === 1 });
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

    /** The subscription a provider knows as [providerSubscriptionId], or null. With [manager] its row is read with the lock, so a change made at the same moment is never written over. */
    async findByProvider(provider: string, providerSubscriptionId: string, manager?: EntityManager): Promise<Subscription | null> {
        const target = await this.target(manager);
        const found = await target.findOne(Subscription, { where: { provider, provider_subscription_id: providerSubscriptionId }, order: { id: "DESC" } });
        if (!found || !manager) return found;
        return subscriptionOf((await manager.query("SELECT * FROM subscriptions WHERE id = ? LIMIT 1 FOR UPDATE", [found.id]))[0]);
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

    /** The past_due ones whose renewal is missing since before [before], the oldest first. */
    async pastDueSince(before: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'past_due' AND past_due_since <= ? AND paused_at IS NULL ORDER BY past_due_since, id LIMIT ?", [before, limit]);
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
     * period end was not sent yet. The caller drops the ones whose saved method Tenshi can charge. A complimentary one is never here (2.1p.2).
     */
    async renewalNoticeCandidates(before: Date, now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'active' AND current_owner IS NOT NULL AND provider_subscription_id IS NULL AND cancel_at_period_end = 0 AND complimentary = 0 " +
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

    /**
     * 3.1.27: the active subscriptions with a long period (LONG_PERIOD_DAYS or more) that ends on or before [before] (and after [now]), do not
     * end there, and whose notice for this period end was not sent yet. The caller keeps the ones that are charged by themselves.
     */
    async longRenewalsBefore(before: Date, now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status = 'active' AND current_owner IS NOT NULL AND cancel_at_period_end = 0 AND complimentary = 0 AND paused_at IS NULL " +
            "AND current_period_end <= ? AND current_period_end > ? AND DATEDIFF(current_period_end, current_period_start) >= ? " +
            "AND (auto_renewal_notified_for IS NULL OR auto_renewal_notified_for <> current_period_end) ORDER BY id LIMIT ?", [before, now, LONG_PERIOD_DAYS, limit]);
        return rows.map(subscriptionOf);
    }

    /** Takes that notice for the period end of [id] (true for exactly one caller). */
    async claimAutoRenewalNotice(id: number): Promise<boolean> {
        const target = await this.target();
        const result: any = await target.query("UPDATE subscriptions SET auto_renewal_notified_for = current_period_end " +
            "WHERE id = ? AND status = 'active' AND (auto_renewal_notified_for IS NULL OR auto_renewal_notified_for <> current_period_end)", [id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /** The prepaid subscriptions that end before [before] and were not told yet (the notice before the end). Never a complimentary one: nothing to pay. */
    async expiringBefore(before: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE current_owner IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= ? AND expiry_notified_at IS NULL " +
            "AND paused_at IS NULL AND complimentary = 0 ORDER BY id LIMIT ?",
            [before, limit]);
        return rows.map(subscriptionOf);
    }

    /**
     * One page of subscriptions. Multi-tenant: the ones of the organization of the request; inside withoutTenant (the platform
     * super admin, see BillingController) the ones of every organization, narrowed by [filters.organizationId]. [filters.q] searches
     * the name of the organization and the name and email of its owner (in single mode: of the user), like the members' search.
     */
    async list(filters: SubscriptionFilters, page: number, size: number): Promise<{ rows: Subscription[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("s");
        if (filters.userId) query.andWhere("s.user_id = :userId", { userId: filters.userId });
        if (filters.status) query.andWhere("s.status = :status", { status: filters.status });
        if (filters.planCode) query.andWhere("s.plan_code = :planCode", { planCode: filters.planCode });
        // Multi-tenant: only the subscriptions of the organization of the request
        const tenant = this.tenantWhere() as Record<string, string> | null;
        if (tenant) query.andWhere("s.tenant_id = :tenantId", { tenantId: Object.values(tenant)[0] });
        if (filters.organizationId && isMultiTenant()) query.andWhere("s.tenant_id = :organizationId", { organizationId: filters.organizationId });
        if (filters.q) {
            // The text goes as the parameter :like; the SQL is written whole (no pasted pieces, see SqlInjectionGuard)
            query.setParameter("like", likePattern(filters.q));
            if (isMultiTenant()) {
                query.setParameter("ownerRole", ownerRoleCode());
                query.andWhere("(s.tenant_id IN (SELECT o.id FROM organizations o WHERE o.name LIKE :like) OR EXISTS (" +
                    "SELECT 1 FROM organization_members m INNER JOIN users u ON u.id = m.user_id WHERE m.organization_id = s.tenant_id " +
                    "AND m.role_code = :ownerRole AND m.status = 'active' AND m.is_deleted = 0 " +
                    "AND (u.first_name LIKE :like OR u.last_name LIKE :like OR u.email LIKE :like)))");
            } else {
                query.andWhere("EXISTS (SELECT 1 FROM users u WHERE u.id = s.user_id " +
                    "AND (u.first_name LIKE :like OR u.last_name LIKE :like OR u.email LIKE :like))");
            }
        }
        const [rows, total] = await query.orderBy("s.id", "DESC").skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    /** The organization [id] (any state) with its state, or null when it does not exist. Organizations are shared by the tenants: no filter. */
    async organizationOf(id: string): Promise<{ id: string; name: string; status: string; created_by: string | null } | null> {
        const rows = await (await this.target()).query("SELECT id, name, status, created_by FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [id]);
        return rows.length > 0 ? { id: String(rows[0].id), name: String(rows[0].name), status: String(rows[0].status), created_by: rows[0].created_by ? String(rows[0].created_by) : null } : null;
    }

    /** The user recorded as the payer of what the platform gives to organization [organizationId]: its owner (active member with the owner role), else its creator. */
    async payerOfOrganization(organizationId: string): Promise<string | null> {
        const manager = await this.target();
        const owners = await manager.query(
            "SELECT user_id FROM organization_members WHERE organization_id = ? AND role_code = ? AND status = 'active' AND is_deleted = 0 ORDER BY id LIMIT 1",
            [organizationId, ownerRoleCode()]);
        if (owners.length > 0) return String(owners[0].user_id);
        const created = await manager.query("SELECT created_by FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
        return created[0]?.created_by ? String(created[0].created_by) : null;
    }

    /**
     * Who each subscription of a page belongs to, in grouped queries (never one per row): the organization with its name and its owner
     * (multi-tenant: the active member with the owner role, else the creator of the organization), or the user itself (single mode).
     * Keyed by the id of the subscription.
     */
    async contextOf(subscriptions: Subscription[]): Promise<Map<number, SubscriptionContext>> {
        const result = new Map<number, SubscriptionContext>();
        if (subscriptions.length === 0) return result;
        const manager = await this.target();
        const multi = isMultiTenant();
        const organizationIds = multi ? [...new Set(subscriptions.map(item => item.tenant_id).filter((id): id is string => typeof id === "string" && id !== ""))] : [];
        const names = new Map<string, { name: string; createdBy: string | null }>();
        const ownerOf = new Map<string, string>();
        if (organizationIds.length > 0) {
            for (const row of await manager.query("SELECT id, name, created_by FROM organizations WHERE id IN (?)", [organizationIds])) {
                names.set(String(row.id), { name: String(row.name), createdBy: row.created_by ? String(row.created_by) : null });
            }
            const owners = await manager.query(
                "SELECT organization_id, user_id FROM organization_members WHERE organization_id IN (?) AND role_code = ? AND status = 'active' AND is_deleted = 0 ORDER BY id",
                [organizationIds, ownerRoleCode()]);
            for (const row of owners) if (!ownerOf.has(String(row.organization_id))) ownerOf.set(String(row.organization_id), String(row.user_id));
        }
        const ownerFor = (item: Subscription): string => (multi && item.tenant_id
            ? (ownerOf.get(item.tenant_id) ?? names.get(item.tenant_id)?.createdBy ?? item.user_id) : item.user_id);
        const userIds = [...new Set(subscriptions.map(ownerFor))];
        const people = new Map<string, SubscriptionPerson>();
        for (const row of await manager.query("SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", [userIds])) {
            people.set(String(row.id), { id: String(row.id), first_name: row.first_name ?? null, last_name: row.last_name ?? null, email: row.email ?? null });
        }
        for (const item of subscriptions) {
            const ownerId = ownerFor(item);
            result.set(item.id, {
                organization_id: multi ? (item.tenant_id ?? null) : null,
                organization_name: multi && item.tenant_id ? (names.get(item.tenant_id)?.name ?? null) : null,
                owner: people.get(ownerId) ?? { id: ownerId, first_name: null, last_name: null, email: null },
            });
        }
        return result;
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

    /**
     * Phase 2.1n: the subscriptions whose pause (or resume) at the provider is half done: paused in Tenshi but not at the provider, or
     * running in Tenshi but still paused at the provider. The job tenshi:subscriptions finishes them.
     */
    async providerPauseDue(limit: number = 200): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT * FROM subscriptions WHERE status IN ('trialing', 'active', 'past_due') AND provider IS NOT NULL AND provider_subscription_id IS NOT NULL " +
            "AND ((paused_at IS NOT NULL AND provider_paused_at IS NULL) OR (paused_at IS NULL AND provider_paused_at IS NOT NULL)) ORDER BY id LIMIT ?", [limit]);
        return rows.map(subscriptionOf);
    }

    /** The subscriptions a provider renews by itself while their owner has credit: the provider would charge the full price (ADR 0033). */
    async creditedAtProvider(limit: number = 200): Promise<Subscription[]> {
        const rows = await (await this.target()).query(
            "SELECT * FROM subscriptions WHERE status IN ('trialing', 'active') AND provider_subscription_id IS NOT NULL AND credit_balance > 0 " +
            "AND cancel_at_period_end = 0 AND paused_at IS NULL ORDER BY id LIMIT ?", [limit]);
        return rows.map(subscriptionOf);
    }

    /**
     * Phase 2.1n: writes whether the provider holds the pause: [pausedAt] a date (it is paused there) or null (it is not). With
     * [forgetReference] the subscription also stops pointing at the provider's subscription (it was ended there). The reference is checked
     * in the WHERE ([providerSubscriptionId]) so a subscription that changed meanwhile is never touched.
     */
    async setProviderPaused(subscriptionId: number, pausedAt: Date | null, providerSubscriptionId: string | null, forgetReference: boolean = false): Promise<void> {
        const target = await this.target();
        if (providerSubscriptionId === null) {
            await target.query("UPDATE subscriptions SET provider_paused_at = ? WHERE id = ?", [pausedAt, subscriptionId]);
        } else if (forgetReference) {
            await target.query("UPDATE subscriptions SET provider_paused_at = NULL, provider_subscription_id = NULL WHERE id = ? AND provider_subscription_id = ?", [subscriptionId, providerSubscriptionId]);
        } else {
            await target.query("UPDATE subscriptions SET provider_paused_at = ? WHERE id = ? AND provider_subscription_id = ?", [pausedAt, subscriptionId, providerSubscriptionId]);
        }
    }

    /** The provider ended its subscription [providerSubscriptionId]: subscription [subscriptionId] no longer points at it. */
    async clearProviderSubscription(subscriptionId: number, providerSubscriptionId: string, manager?: EntityManager): Promise<void> {
        const target = await this.target(manager);
        await target.query("UPDATE subscriptions SET provider_subscription_id = NULL WHERE id = ? AND provider_subscription_id = ?", [subscriptionId, providerSubscriptionId]);
    }

    /**
     * The brand and last 4 digits of the method that paid the subscription last (the card a trial saved, a plan, a renewal or an
     * upgrade): only what the provider told, never more; null when the provider told nothing (a bank transfer, a provider that does not say).
     */
    async paymentMethodSummaryOf(subscriptionId: number, manager?: EntityManager): Promise<{ brand: string; last4: string | null; type: "card" | "wallet" } | null> {
        const target = await this.target(manager);
        const rows = await target.query("SELECT metadata FROM payments WHERE subscription_id = ? AND purpose IN ('trial_setup', 'subscription', 'renewal', 'change') " +
            "AND status = 'succeeded' ORDER BY id DESC LIMIT 1", [subscriptionId]);
        const raw = rows?.[0]?.metadata;
        try {
            const method = (typeof raw === "string" ? JSON.parse(raw) : raw)?.payment_method;
            if (method?.last4) return { brand: String(method.brand ?? "card"), last4: String(method.last4), type: "card" };
            // The PayPal wallet: no card, so no digits (the brand says "paypal")
            return method?.type === "wallet" ? { brand: String(method.brand ?? "paypal"), last4: null, type: "wallet" } : null;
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
                plan_code: subscription.plan_code, price_id: subscription.price_id ?? null, quantity: subscription.quantity ?? null,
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
     * while it was being created, before the change knew its id) by the key it was started with ("...change:<id>"), or the one change of
     * its subscription waiting for a payment of that price (only one can wait at a time).
     */
    async findChangeOfPayment(payment: { id: number; subscription_id: number | null; price_id: number | null; idempotency_key?: string | null }, manager: EntityManager): Promise<SubscriptionChange | null> {
        const keyed = /:change:(\d+)$/.exec(payment.idempotency_key ?? "")?.[1];
        const linked = (payment.id ? await manager.findOne(SubscriptionChange, { where: { payment_id: payment.id } }) : null)
            ?? (keyed && payment.subscription_id ? await manager.findOne(SubscriptionChange, { where: { id: Number(keyed), subscription_id: payment.subscription_id } }) : null);
        if (linked || !payment.subscription_id || !payment.price_id) return linked;
        return manager.findOne(SubscriptionChange, { where: { subscription_id: payment.subscription_id, to_price_id: payment.price_id, status: "pending_payment" } });
    }

    /** The change that payment [paymentId] paid, or null. */
    async changeOfPaymentId(paymentId: number, manager?: EntityManager): Promise<SubscriptionChange | null> {
        return (await this.target(manager)).findOne(SubscriptionChange, { where: { payment_id: paymentId } });
    }

    /** The status of change [id], only while it is [from] (a change already applied is never moved back). */
    async setChangeStatus(id: number, status: string, from: string, manager?: EntityManager): Promise<void> {
        const target = await this.target(manager);
        await target.query("UPDATE subscription_changes SET status = ? WHERE id = ? AND status = ?", [status, id, from]);
    }

    /**
     * The changes that wait for a payment that will not come: it failed or was canceled (by its id, or by the key it was started with when the
     * change never knew its id), or an hour later there is none. The maintenance releases them, so they block nobody. Never one whose payment
     * waits or is being verified.
     */
    async changesOfClosedPayments(limit: number = 200): Promise<number[]> {
        // The third part: its payment was never made (the process stopped between the two)
        const rows = await (await this.target()).query(
            "SELECT c.id FROM subscription_changes c JOIN payments p ON p.id = c.payment_id WHERE c.status = 'pending_payment' AND p.status IN ('failed', 'canceled') " +
            "UNION SELECT c.id FROM subscription_changes c JOIN payments p ON p.idempotency_key = CONCAT(c.user_id, ':change:', c.id) " +
            "WHERE c.status = 'pending_payment' AND c.payment_id IS NULL AND p.status IN ('failed', 'canceled') " +
            "UNION SELECT c.id FROM subscription_changes c WHERE c.status = 'pending_payment' AND c.payment_id IS NULL AND c.created_date < ? " +
            "AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.idempotency_key = CONCAT(c.user_id, ':change:', c.id)) LIMIT ?", [new Date(Date.now() - 3_600_000), limit]);
        return rows.map((row: any) => Number(row.id));
    }

    /** Whether another change of [subscriptionId] was applied after the change [changeId]. */
    async changedAfter(subscriptionId: number, changeId: number, manager: EntityManager): Promise<boolean> {
        return (await manager.query("SELECT id FROM subscription_changes WHERE subscription_id = ? AND id > ? AND status = 'applied' LIMIT 1", [subscriptionId, changeId])).length > 0;
    }

    /**
     * What the owner of [current] asked after [payment], and it has: a purchase (paid, or covered by a coupon or a credit), or a change. The day
     * each one was ASKED counts, never the day it was paid or applied, so the last one asked stays in whatever order their money comes in. A free
     * trial that started since is neither (nothing was bought).
     */
    async decidedSince(current: Subscription, payment: Pick<Payment, "id" | "created_date">, manager: EntityManager): Promise<DecidedSince> {
        const asked = new Date(payment.created_date);
        const rows: Array<{ what: string }> = await manager.query(
            "SELECT IF(purpose = 'change', 'change', 'purchase') AS what FROM payments WHERE subscription_id = ? AND id > ? AND purpose IN ('subscription', 'change') " +
            "AND status IN ('succeeded', 'partially_refunded', 'refunded') " +
            "UNION SELECT 'purchase' FROM subscription_free_charges WHERE subscription_id = ? AND purpose = 'subscription' AND created_date > ? " +
            "UNION SELECT 'change' FROM subscription_changes WHERE subscription_id = ? AND status = 'applied' AND created_date > ?",
            [current.id, payment.id, current.id, asked, current.id, asked]);
        return rows.some(row => row.what === "purchase") ? "purchase" : rows.length > 0 ? "change" : null;
    }

    /** Whether [subscriptionId] ever changed to or from the price [priceId] (or was going to, at the end of a period). */
    async hadPrice(subscriptionId: number, priceId: number, manager: EntityManager): Promise<boolean> {
        return (await manager.query("SELECT id FROM subscription_changes WHERE subscription_id = ? AND ? IN (from_price_id, to_price_id) LIMIT 1", [subscriptionId, priceId])).length > 0;
    }

    /** The payment of change [id] (written after the payment started). */
    async linkChangePayment(id: number, paymentId: number): Promise<void> {
        await (await this.target()).query("UPDATE subscription_changes SET payment_id = ? WHERE id = ?", [paymentId, id]);
    }

    async saveChange(change: Partial<SubscriptionChange>, manager?: EntityManager): Promise<SubscriptionChange> {
        const target = await this.target(manager);
        return target.save(SubscriptionChange, Object.assign(new SubscriptionChange(), change));
    }

    /** The change of [subscriptionId] that waits for its date (status "scheduled"), or null. FOR UPDATE with [lock] inside a transaction. */
    async scheduledChangeOf(subscriptionId: number, manager?: EntityManager, lock: boolean = false): Promise<SubscriptionChange | null> {
        const target = await this.target(manager);
        const rows = lock && manager
            ? await target.query("SELECT * FROM subscription_changes WHERE subscription_id = ? AND status = 'scheduled' ORDER BY id DESC LIMIT 1 FOR UPDATE", [subscriptionId])
            : await target.query("SELECT * FROM subscription_changes WHERE subscription_id = ? AND status = 'scheduled' ORDER BY id DESC LIMIT 1", [subscriptionId]);
        return rows.length > 0 ? Object.assign(new SubscriptionChange(), rows[0]) : null;
    }

    /** Takes the scheduled change [id] as applied; true for exactly one caller (two jobs never apply it twice). */
    async claimScheduledChange(id: number, manager: EntityManager): Promise<boolean> {
        const result: any = await manager.query("UPDATE subscription_changes SET status = 'applied' WHERE id = ? AND status = 'scheduled'", [id]);
        return Number(result?.affectedRows ?? result?.changedRows ?? 0) === 1;
    }

    /**
     * Takes the Idempotency-Key of a charge of 0 by writing its row (the period dates are filled by completeFreeCharge once the charge is
     * applied). True for exactly one caller: the unique index decides, also for two requests at the same moment (the other one gets false).
     * Inside the transaction that applies the charge, so a charge that fails leaves no row.
     */
    async claimFreeCharge(row: Partial<SubscriptionFreeCharge>, manager: EntityManager): Promise<number | null> {
        try {
            // A duplicate key only undoes this statement (InnoDB): the transaction goes on
            const result: any = await manager.query(
                "INSERT INTO subscription_free_charges (subscription_id, tenant_id, owner_id, user_id, purpose, plan_code, price_id, amount, discount, credit, idempotency_key, request_hash, period_start, period_end) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [row.subscription_id ?? null, row.tenant_id ?? null, row.owner_id, row.user_id ?? null, row.purpose, row.plan_code, row.price_id ?? null, row.amount ?? 0,
                 row.discount ?? 0, row.credit ?? 0, row.idempotency_key, row.request_hash ?? null, row.period_start, row.period_end]);
            return Number(result.insertId);
        } catch (error) {
            if (!isDuplicateKeyError(error)) throw error;
            return null;
        }
    }

    /** The subscription and the period that the charge of 0 [id] paid (known once it was applied). */
    async completeFreeCharge(id: number, subscriptionId: number, start: Date, end: Date, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscription_free_charges SET subscription_id = ?, period_start = ?, period_end = ? WHERE id = ?", [subscriptionId, start, end, id]);
    }

    /** The charge of 0 that answered [key], or null. */
    async findFreeCharge(key: string, manager?: EntityManager): Promise<SubscriptionFreeCharge | null> {
        const target = await this.target(manager);
        const rows = await target.query("SELECT * FROM subscription_free_charges WHERE idempotency_key = ? LIMIT 1", [key]);
        return rows.length > 0 ? Object.assign(new SubscriptionFreeCharge(), rows[0]) : null;
    }

    /**
     * The active subscriptions whose current period already began but has no row in subscription_periods (so its billing.period_started and
     * its credits were never given): a period paid before the end of the previous one starts here, when its date comes. A running
     * subscription is never late for this more than one run. [limit] bounds one run.
     */
    async periodsToStart(now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT s.* FROM subscriptions s WHERE s.status = 'active' AND s.current_owner IS NOT NULL AND s.paused_at IS NULL " +
            "AND s.current_period_start <= ? AND s.current_period_end > ? " +
            "AND NOT EXISTS (SELECT 1 FROM subscription_periods p WHERE p.subscription_id = s.id AND p.period_start = s.current_period_start) ORDER BY s.id LIMIT ?",
            [now, now, limit]);
        return rows.map(subscriptionOf);
    }

    /**
     * The active subscriptions whose scheduled downgrade is already paid and whose date came: the change row waits ("scheduled") for a date
     * that passed, while the period that starts then (current_period_start is on or after that date) has not ended. The downgrade is applied
     * with no charge (SubscriptionService.applyPaidScheduledChanges). A downgrade that waits for the end of an unpaid period never matches:
     * its period starts before its date.
     */
    async paidScheduledChangesDue(now: Date, limit: number = 500): Promise<Subscription[]> {
        const target = await this.target();
        const rows = await target.query(
            "SELECT s.* FROM subscriptions s INNER JOIN subscription_changes c ON c.subscription_id = s.id AND c.status = 'scheduled' " +
            "WHERE s.status = 'active' AND s.current_owner IS NOT NULL AND s.scheduled_price_id IS NOT NULL AND s.paused_at IS NULL " +
            "AND c.effective_at <= ? AND s.current_period_start >= c.effective_at AND s.current_period_end > ? ORDER BY s.id LIMIT ?", [now, now, limit]);
        return rows.map(subscriptionOf);
    }

    /** The recorded period of [subscriptionId] that is running at [now] (started on or before it, ends after it), or null. */
    async periodInCourse(subscriptionId: number, now: Date, manager?: EntityManager): Promise<SubscriptionPeriod | null> {
        const target = await this.target(manager);
        const rows = await target.query(
            "SELECT * FROM subscription_periods WHERE subscription_id = ? AND period_start <= ? AND period_end > ? ORDER BY period_start DESC LIMIT 1", [subscriptionId, now, now]);
        return rows.length > 0 ? Object.assign(new SubscriptionPeriod(), rows[0]) : null;
    }

    /** 2.1r: the recorded period of [subscriptionId] that is running at [now] has [quantity] seats from now on (seats added in the middle of it: its dates stay). */
    async setSeatsInCourse(subscriptionId: number, now: Date, quantity: number | null, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscription_periods SET quantity = ? WHERE subscription_id = ? AND period_start <= ? AND period_end > ?", [quantity, subscriptionId, now, now]);
    }

    /** The change that waits for the end of the period now waits for [effectiveAt]: the owner paid one more period of the plan it has. */
    async moveScheduledChanges(subscriptionId: number, effectiveAt: Date, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscription_changes SET effective_at = ? WHERE subscription_id = ? AND status = 'scheduled'", [effectiveAt, subscriptionId]);
    }

    /**
     * [subscriptionId] was paused at [pausedAt] and runs again: what had not ended then moves forward [seconds], like the dates of the subscription.
     * The recorded periods (the last one first: two periods never start at the same time) and the changes that wait, for a date or for their payment.
     */
    async moveDates(subscriptionId: number, pausedAt: Date, seconds: number, manager: EntityManager): Promise<void> {
        if (seconds <= 0) return;
        await manager.query("UPDATE subscription_periods SET period_start = period_start + INTERVAL ? SECOND, period_end = period_end + INTERVAL ? SECOND " +
            "WHERE subscription_id = ? AND period_end > ? ORDER BY period_start DESC", [seconds, seconds, subscriptionId, pausedAt]);
        await manager.query("UPDATE subscription_changes SET effective_at = effective_at + INTERVAL ? SECOND, added_seats_until = added_seats_until + INTERVAL ? SECOND " +
            "WHERE subscription_id = ? AND (status = 'pending_payment' OR (status IN ('scheduled', 'failed', 'canceled') AND COALESCE(added_seats_until, effective_at) > ?))",
            [seconds, seconds, subscriptionId, pausedAt]);
    }

    /** The scheduled changes of a subscription are canceled (another change replaces them). */
    async cancelScheduledChanges(subscriptionId: number, manager: EntityManager, status: "canceled" | "applied" = "canceled"): Promise<void> {
        await manager.query("UPDATE subscription_changes SET status = ? WHERE subscription_id = ? AND status = 'scheduled'", [status, subscriptionId]);
    }

    //*************************************** */
    //   What was paid, the credit of the owner and the provider (ADR 0033)
    //*************************************** */

    /**
     * What was paid for each period of [subscriptionId], less what was refunded (see PaidPeriods.ts). The last one is the period of its dates. What a
     * refund took back from the credit of the owner was not money of a period any more. With [manager] its payments are locked: a refund waits.
     */
    async paidPeriods(subscriptionId: number, manager?: EntityManager): Promise<PaidPeriod[]> {
        const rows = await (await this.target(manager)).query(
            `SELECT x.id, x.period_payment_id, x.payment_id, x.amount, x.paid, x.period_start, x.period_end, COALESCE(p.amount_refunded, 0) - COALESCE(c.taken_back, 0) AS refunded
            FROM period_payments x LEFT JOIN payments p ON p.id = x.payment_id LEFT JOIN payment_credits c ON c.payment_id = x.payment_id
            WHERE x.subscription_id = ? ORDER BY x.id${manager ? " FOR UPDATE" : ""}`, [subscriptionId]);
        return paidPeriodsOf(rows.map((row: any): PaidRow => ({
            id: Number(row.id), period_payment_id: row.period_payment_id === null ? null : Number(row.period_payment_id), payment_id: row.payment_id === null ? null : Number(row.payment_id),
            amount: Number(row.amount), paid: Number(row.paid), period_start: row.period_start, period_end: row.period_end, refunded: Number(row.refunded),
        })));
    }

    /** Writes what was paid for a period ([periodPaymentId] null) or for seats added to the period of that row. Answers its id. */
    async addPeriodPayment(row: { subscriptionId: number; periodPaymentId?: number | null; paymentId: number | null; amount: number; paid: number; start: Date; end: Date }, manager: EntityManager): Promise<number> {
        const result: any = await manager.query(
            "INSERT INTO period_payments (subscription_id, period_payment_id, payment_id, amount, paid, period_start, period_end) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [row.subscriptionId, row.periodPaymentId ?? null, row.paymentId, row.amount, Math.max(0, Math.min(row.paid, row.amount)), row.start, row.end]);
        return Number(result.insertId);
    }

    /** The raises [ids], which were too small to be charged alone, were charged by payment [paymentId]. */
    async payWaived(ids: number[], paymentId: number, manager: EntityManager): Promise<void> {
        if (ids.length > 0) await manager.query("UPDATE period_payments SET payment_id = ?, paid = amount WHERE id IN (?) AND payment_id IS NULL", [paymentId, ids]);
    }

    /** The subscriptions of [owner] with credit in [currency] (the one of their price). Locked with [manager]. */
    async creditRowsOf(owner: BillingOwner, currency: string, manager?: EntityManager): Promise<Array<{ id: number; credit: number }>> {
        const target = await this.target(manager);
        // The prices are read in a subquery: a FOR UPDATE does not lock them
        const rows = owner.tenantId !== null
            ? await target.query(`SELECT id, credit_balance FROM subscriptions WHERE tenant_id = ? AND credit_balance > 0
                AND price_id IN (SELECT id FROM plan_prices WHERE currency = ?) ORDER BY id${manager ? " FOR UPDATE" : ""}`, [owner.ownerId, currency])
            : await target.query(`SELECT id, credit_balance FROM subscriptions WHERE user_id = ? AND tenant_id IS NULL AND credit_balance > 0
                AND price_id IN (SELECT id FROM plan_prices WHERE currency = ?) ORDER BY id${manager ? " FOR UPDATE" : ""}`, [owner.ownerId, currency]);
        return rows.map((row: any) => ({ id: Number(row.id), credit: Number(row.credit_balance) }));
    }

    /** The credit of [owner] in each currency, added up. */
    async creditsOf(owner: BillingOwner): Promise<Array<{ currency: string; amount: number }>> {
        const target = await this.target();
        const rows = owner.tenantId !== null
            ? await target.query("SELECT p.currency AS currency, SUM(s.credit_balance) AS amount FROM subscriptions s JOIN plan_prices p ON p.id = s.price_id " +
                "WHERE s.tenant_id = ? AND s.credit_balance > 0 GROUP BY p.currency ORDER BY p.currency", [owner.ownerId])
            : await target.query("SELECT p.currency AS currency, SUM(s.credit_balance) AS amount FROM subscriptions s JOIN plan_prices p ON p.id = s.price_id " +
                "WHERE s.user_id = ? AND s.tenant_id IS NULL AND s.credit_balance > 0 GROUP BY p.currency ORDER BY p.currency", [owner.ownerId]);
        return rows.map((row: any) => ({ currency: String(row.currency), amount: Number(row.amount) }));
    }

    /** The subscription of [owner] that keeps its credit in [currency]: the current one when it is in it, else the last one that was. Never [notIn]. Null: none. */
    async creditPlaceOf(owner: BillingOwner, currency: string, manager: EntityManager, notIn: number = 0): Promise<number | null> {
        const rows = owner.tenantId !== null
            ? await manager.query("SELECT id FROM subscriptions WHERE tenant_id = ? AND id <> ? AND price_id IN (SELECT id FROM plan_prices WHERE currency = ?) " +
                "ORDER BY (current_owner IS NOT NULL) DESC, id DESC LIMIT 1 FOR UPDATE", [owner.ownerId, notIn, currency])
            : await manager.query("SELECT id FROM subscriptions WHERE user_id = ? AND tenant_id IS NULL AND id <> ? AND price_id IN (SELECT id FROM plan_prices WHERE currency = ?) " +
                "ORDER BY (current_owner IS NOT NULL) DESC, id DESC LIMIT 1 FOR UPDATE", [owner.ownerId, notIn, currency]);
        return rows.length > 0 ? Number(rows[0].id) : null;
    }

    async addCredit(id: number, amount: number, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscriptions SET credit_balance = credit_balance + ? WHERE id = ?", [amount, id]);
    }

    async takeCredit(id: number, amount: number, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscriptions SET credit_balance = credit_balance - ? WHERE id = ? AND credit_balance >= ?", [amount, id, amount]);
    }

    /** [amount] more of the payment [paymentId] is in the balance of its owner, and [spent] more of it paid a change of plan. */
    async addPaymentCredit(paymentId: number, amount: number, spent: number, manager: EntityManager): Promise<void> {
        await manager.query("INSERT INTO payment_credits (payment_id, amount, spent) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount), spent = spent + VALUES(spent)",
            [paymentId, amount, spent]);
    }

    /** How much of the payment [paymentId] went to the balance of its owner and was not taken back by a refund yet ([rest]), and how much paid a change. Its row is locked. */
    async paymentCreditOf(paymentId: number, manager: EntityManager): Promise<{ rest: number; spent: number }> {
        const rows = await manager.query("SELECT amount - taken_back AS rest, spent FROM payment_credits WHERE payment_id = ? FOR UPDATE", [paymentId]);
        return { rest: Number(rows[0]?.rest ?? 0), spent: Number(rows[0]?.spent ?? 0) };
    }

    /** Whether one of the payments [ids] was refunded, in part or whole, from [since] on. */
    async refundedSince(ids: number[], since: Date, manager: EntityManager): Promise<boolean> {
        return ids.length > 0 && (await manager.query("SELECT id FROM refunds WHERE payment_id IN (?) AND status = 'succeeded' AND updated_date >= ? LIMIT 1", [ids, since])).length > 0;
    }

    async takePaymentCredit(paymentId: number, amount: number, manager: EntityManager): Promise<void> {
        await manager.query("UPDATE payment_credits SET taken_back = taken_back + ? WHERE payment_id = ?", [amount, paymentId]);
    }

    async clearCredit(ids: number[], manager: EntityManager): Promise<void> {
        await manager.query("UPDATE subscriptions SET credit_balance = 0 WHERE id IN (?)", [ids]);
    }

    /** See ProviderEndings.require. */
    async requireEnding(provider: string, providerSubscriptionId: string, subscriptionId: number | null, manager?: EntityManager): Promise<void> {
        await (await this.target(manager)).query(
            "INSERT INTO provider_subscription_endings (provider, provider_subscription_id, subscription_id) VALUES (?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE ended_at = NULL, subscription_id = COALESCE(subscription_id, VALUES(subscription_id))", [provider, providerSubscriptionId, subscriptionId]);
    }

    /** The current subscription that [provider] renews as [providerSubscriptionId]: whether it is set to end at the end of its period. null: none. */
    async renewedBy(provider: string, providerSubscriptionId: string): Promise<{ ends: boolean } | null> {
        const rows = await (await this.target()).query(
            "SELECT cancel_at_period_end AS ends FROM subscriptions WHERE provider = ? AND provider_subscription_id = ? AND current_owner IS NOT NULL LIMIT 1", [provider, providerSubscriptionId]);
        return rows.length > 0 ? { ends: Boolean(Number(rows[0].ends)) } : null;
    }

    /** See ProviderEndings.confirm. With [subscriptionId] the row is written when there was none. */
    async confirmEnding(provider: string, providerSubscriptionId: string, subscriptionId: number | null, manager?: EntityManager): Promise<void> {
        const target = await this.target(manager);
        if (subscriptionId !== null) {
            await target.query("INSERT INTO provider_subscription_endings (provider, provider_subscription_id, subscription_id) VALUES (?, ?, ?) " +
                "ON DUPLICATE KEY UPDATE subscription_id = COALESCE(subscription_id, VALUES(subscription_id))", [provider, providerSubscriptionId, subscriptionId]);
        }
        await target.query(
            "UPDATE provider_subscription_endings SET ended_at = ?, last_error = NULL WHERE provider = ? AND provider_subscription_id = ? AND ended_at IS NULL", [new Date(), provider, providerSubscriptionId]);
    }

    async endingFailed(provider: string, providerSubscriptionId: string, why: string): Promise<void> {
        await (await this.target()).query(
            "UPDATE provider_subscription_endings SET attempts = attempts + 1, last_error = ? WHERE provider = ? AND provider_subscription_id = ? AND ended_at IS NULL",
            [why.slice(0, 500), provider, providerSubscriptionId]);
    }

    /** The ones the provider did not confirm yet, the least tried first (one that always fails never hides the others). */
    async openEndings(limit: number = 200): Promise<ProviderSubscriptionEnding[]> {
        return (await this.target()).query("SELECT * FROM provider_subscription_endings WHERE ended_at IS NULL ORDER BY attempts, id LIMIT ?", [limit]);
    }

    /** The subscription of Tenshi that [providerSubscriptionId] renewed before it was ended or replaced, or null. */
    async endedByProvider(provider: string, providerSubscriptionId: string, manager: EntityManager): Promise<number | null> {
        const rows = await manager.query("SELECT subscription_id FROM provider_subscription_endings WHERE provider = ? AND provider_subscription_id = ? LIMIT 1", [provider, providerSubscriptionId]);
        return rows[0]?.subscription_id ? Number(rows[0].subscription_id) : null;
    }

    /**
     * The subscriptions a provider renews whose period ended between [from] and [before] and whose renewal nobody told yet (the late ones too: their
     * charge may have gone well at a retry of the provider): the provider is asked (PaymentMaintenance.askSilentProviders).
     */
    async silentAtProvider(from: Date, before: Date, limit: number = 200): Promise<Subscription[]> {
        const rows = await (await this.target()).query(
            "SELECT * FROM subscriptions WHERE status IN ('trialing', 'active', 'past_due') AND current_period_end > ? AND current_period_end <= ? AND provider IS NOT NULL AND provider_subscription_id IS NOT NULL " +
            "AND paused_at IS NULL AND provider_paused_at IS NULL AND cancel_at_period_end = 0 ORDER BY current_period_end LIMIT ?", [from, before, limit]);
        return rows.map(subscriptionOf);
    }
}

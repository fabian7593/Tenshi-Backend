import { QuotaRepository } from "tenshi/billing/QuotaRepository";
import { getPlan, hasBetterPlan, limitOf } from "tenshi/billing/Plans";
import { metricPeriod, periodKey, periodResetsAt, QuotaPeriod } from "tenshi/billing/Periods";
import { planCodeOf } from "tenshi/features/FeatureFlags";
import { billingOwnerOf } from "tenshi/billing/BillingOwner";
import { liveCounterOf } from "tenshi/billing/LiveUsage";
import { limitsWithSeats } from "tenshi/billing/SeatPricing";

/*
    How much a user may do of something per period, from the limits of its plan:

        const result = await quotas.consumeQuota(userId, "exports_per_month");     // 1 by default
        if (!result.allowed) ... // 402 (a better plan exists) or 429 (wait for result.resetsAt)

    Or in a route, before the handler (see tenshi/billing/QuotaMiddleware.ts):

        router.post("/exports", requireQuota("exports_per_month", 1), handler);

    The plan is the one of the current subscription (or the default plan), and its limit is read from
    plan_limits of the database (B1; through the cache of tenshi/billing/PlanCatalog.ts, so a change of
    an admin applies at once). A metric the plan does not list has no limit.
*/

export interface QuotaResult {
    allowed: boolean;
    metric: string;
    plan: string;
    period: QuotaPeriod;
    /** null = no limit */
    limit: number | null;
    used: number;
    /** null = no limit */
    remaining: number | null;
    /** When the count starts again from 0 (null: never) */
    resetsAt: Date | null;
    /** true when another plan allows more (a 402 then says "upgrade") */
    upgradeAvailable: boolean;
}

export class QuotaService {
    constructor(private readonly repository: QuotaRepository = new QuotaRepository(),
                private readonly planOf: (userId: string) => Promise<string | null> = (userId) => planCodeOf({ id: userId }),
                /** 2.1r: the seats of the owner, which take the place of the limit "members" of its plan (null: the plan as it is) */
                private readonly seatsOf: (userId: string) => Promise<number | null> = async () => null) {}

    /** Consumes [amount] of [metric] for [userId] when the plan allows it. */
    async consumeQuota(userId: string, metric: string, amount: number = 1, now: Date = new Date()): Promise<QuotaResult> {
        if (!Number.isInteger(amount) || amount < 1) {
            throw new Error(`The amount of a quota must be a whole number of 1 or more (got ${amount})`);
        }
        const plan = (await this.planOf(userId)) ?? "";
        const period = metricPeriod(metric);
        const key = periodKey(period, now);
        const limit = await limitOf(plan, metric);
        const resetsAt = periodResetsAt(period, now);
        if (limit === null) {
            return { allowed: true, metric, plan, period, limit: null, used: 0, remaining: null, resetsAt, upgradeAvailable: false };
        }
        // The counter of the owner (the user, or in multi-tenant mode its organization)
        const owner = billingOwnerOf(userId);
        const allowed = await this.repository.consume(owner.ownerId, metric, key, amount, limit, owner.tenantId);
        const used = await this.repository.countOf(owner.ownerId, metric, key);
        return {
            allowed, metric, plan, period, limit, used, remaining: Math.max(0, limit - used), resetsAt,
            upgradeAvailable: !allowed && await hasBetterPlan(plan, metric),
        };
    }

    /** Gives back [amount] of [metric] in the current period (call it when the work failed). */
    async releaseQuota(userId: string, metric: string, amount: number = 1, now: Date = new Date()): Promise<void> {
        await this.repository.release(billingOwnerOf(userId).ownerId, metric, periodKey(metricPeriod(metric), now), amount);
    }

    /**
     * The use of every limited metric of the user's plan (GET /me/usage). A stock of an organization (its seats, the client
     * workspaces of an agency) is counted as it is now, by the counter its module registered (tenshi/billing/LiveUsage.ts),
     * the same count its limit checks; everything else comes from the consumption counters.
     */
    async usageOf(userId: string, now: Date = new Date()): Promise<{ plan: string; metrics: Array<Omit<QuotaResult, "allowed" | "upgradeAvailable" | "plan">> }> {
        const plan = (await this.planOf(userId)) ?? "";
        const limits = Object.entries(limitsWithSeats((await getPlan(plan))?.limits ?? {}, await this.seatsOf(userId)));
        if (limits.length === 0) return { plan, metrics: [] };
        const owner = billingOwnerOf(userId);
        const metrics = [];
        for (const [metric, limit] of limits) {
            const period = metricPeriod(metric);
            // A stock belongs to an organization: in single mode (no tenant) only the ones a person has too (3.1.9) count live
            const live = liveCounterOf(metric, owner.tenantId === null);
            const used = live !== undefined
                ? await live(owner.tenantId ?? owner.ownerId)
                : await this.repository.countOf(owner.ownerId, metric, periodKey(period, now));
            metrics.push({ metric, period, limit, used, remaining: Math.max(0, limit - used), resetsAt: periodResetsAt(period, now) });
        }
        return { plan, metrics };
    }
}

let applicationQuotaService: QuotaService | null = null;

/**
 * The quota service of the application, created on first use. It is not created when this file is
 * imported: its repository opens the database connection, and importing a file must never do that
 * (a unit test that only imports it would leave a connection attempt running after it ends).
 */
export function getQuotaService(): QuotaService {
    if (applicationQuotaService === null) {
        applicationQuotaService = new QuotaService();
    }
    return applicationQuotaService;
}

/** Tests: another service (counters in memory), or null for the one of the application. */
export function setQuotaServiceForTests(service: QuotaService | null): void {
    applicationQuotaService = service;
}

/** Consumes [amount] of [metric] for [userId] (see QuotaService.consumeQuota). */
export function consumeQuota(userId: string, metric: string, amount: number = 1): Promise<QuotaResult> {
    return getQuotaService().consumeQuota(userId, metric, amount);
}

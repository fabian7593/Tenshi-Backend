import { Database } from "tenshi/persistance/TypeORMConnection";
import ConfigManager from "tenshi/config/ConfigManager";
import { Subscription } from "tenshi/entity/Subscription";
import { CANCEL_REASONS } from "tenshi/events/TenshiEvents";
import { runWithTenant } from "tenshi/tenancy/TenantContext";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { nextChargeOf } from "tenshi/billing/NextCharge";
import { CouponService } from "tenshi/billing/CouponService";
import { getPlan } from "tenshi/billing/Plans";
import { cacheNamespace } from "tenshi/cache/CacheFactory";

/*
    The business metrics of the platform (GET /subscriptions/metrics): what a SaaS owner reads in the dashboard of Stripe Billing,
    Baremetrics or ChartMogul. See "Business metrics" in docs/en/modules/billing.md for every definition. In short:

      mrr         what the next renewal of every active subscription (and of a past_due one still in its grace days) charges, per month,
                  per currency: the CURRENT price of the subscription (a scheduled downgrade counts when it applies), times its seats when it
                  is per seat, minus the recurring discount of its coupon, never minus the credit (credit_balance is a balance used once,
                  not income that repeats)
      arr         mrr x 12
      paid_seats  the seats the subscriptions of `plans` pay for (2.1r): a plan that is not per seat adds none
      churn       subscriptions that ended (canceled or expired) in the range, over the paying ones when the range started
      revenue     what was charged with success in the range minus what was refunded in it (a charge of 0 has no payment: it adds 0)

    Everything is counted in the database (GROUP BY and SUM): no query loads the table. The only rows read one by one are the
    subscriptions whose owner holds a coupon, because the discount of a coupon is the rule of CouponService.discountFor (one function,
    no copy of it here). Amounts of different currencies are NEVER added: every amount is an object { "USD": 12000, "CRC": 450000 }.
*/

/** The longest range one request may ask for, in days. */
export const METRICS_MAX_RANGE_DAYS = 366;
/** The range of a request without from and to, in days. */
export const METRICS_DEFAULT_RANGE_DAYS = 30;
/** How many seconds the answer is kept when the module cache is on. */
export const METRICS_CACHE_SECONDS = 60;
/** The months of the monthly series, the current one included. */
export const METRICS_SERIES_MONTHS = 12;

/** Money by currency in minor units: { "USD": 12000, "CRC": 450000 }. */
export type MoneyByCurrency = Record<string, number>;

/** Whether a past_due subscription (the renewal failed, still inside the grace days) counts in the mrr. */
export type MrrPastDue = "include" | "exclude";

export interface MetricsRange {
    /** Inclusive */
    from: Date;
    /** Exclusive */
    to: Date;
}

/** Every key of churned_by_reason (a count of 0 is shown): what the owner chose, what the platform did, and the ones that expired. */
export const CHURN_REASON_KEYS = [...CANCEL_REASONS, "organization_closed", "admin", "provider_canceled", "unknown", "expired_unpaid", "expired"] as const;
export type ChurnReasonKey = typeof CHURN_REASON_KEYS[number];

export interface PlanMetrics {
    plan_code: string;
    plan_name: string | null;
    /** Subscriptions of the plan that are active or past_due (not in a trial, not paused) */
    subscribers: number;
    /** 2.1r: the seats those subscriptions pay for (0 when the plan is not per seat) */
    paid_seats: number;
    mrr: MoneyByCurrency;
}

export interface MonthMetrics {
    /** "2026-12": the calendar month of the clock of the server */
    month: string;
    new: number;
    churned: number;
    revenue: MoneyByCurrency;
}

export interface BusinessMetrics {
    generated_at: string;
    tenancy: "single" | "multi";
    /** What a count counts: a company in multi-tenant mode, an account in single mode (one current subscription per owner) */
    counted_by: "organization" | "user";
    range: { from: string; to: string };
    mrr_past_due: MrrPastDue;
    mrr: MoneyByCurrency;
    arr: MoneyByCurrency;
    counts: { active: number; trialing: number; past_due: number; cancel_scheduled: number; paused: number };
    /** 2.1p.2: the current complimentary subscriptions (given by the platform), not paused: they are in no other count, mrr nor churn */
    complimentary_active: number;
    /** 2.1r: the seats paid in every plan sold per seat (the sum of plans[].paid_seats) */
    paid_seats: number;
    plans: PlanMetrics[];
    new_subscriptions: number;
    trials_started: number;
    trials_converted: number;
    /** trials_converted / trials_started of the range; null when no trial started */
    conversion_rate: number | null;
    churned: number;
    churned_by_reason: Record<ChurnReasonKey, number>;
    /** The paying subscriptions on the first day of the range (the base of churn_rate) */
    active_at_start: number;
    /** churned / active_at_start; null when there were none at the start */
    churn_rate: number | null;
    revenue: MoneyByCurrency;
    series: MonthMetrics[];
}

//*************************************** */
//   Pure rules (unit tests)
//*************************************** */

type Interval = "day" | "week" | "month" | "year" | null;

/**
 * What a price of [amount] that renews every [intervalCount] [interval] is worth per month (not rounded: the caller rounds the sum).
 * month: amount / count; year: amount / (12 x count); week: amount x 52 / (12 x count); day: amount x 365 / (12 x count).
 * A price with no interval (lifetime) is not recurring: 0.
 */
export function monthlyEquivalent(amount: number, interval: Interval, intervalCount: number): number {
    const count = Number.isFinite(intervalCount) && intervalCount > 0 ? intervalCount : 1;
    switch (interval) {
        case "month": return amount / count;
        case "year": return amount / (12 * count);
        case "week": return (amount * 52) / (12 * count);
        case "day": return (amount * 365) / (12 * count);
        default: return 0;
    }
}

/** a / b with 4 decimals, null when b is 0 (a rate of nothing is not 0 %). */
export function rateOf(a: number, b: number): number | null {
    return b > 0 ? Math.round((a / b) * 10_000) / 10_000 : null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The range of a request: from and to are ISO 8601 dates ("2026-12-01") or moments. A date alone means the whole day in UTC, so
 * to=2026-12-31 includes the 31st. Without them: the last METRICS_DEFAULT_RANGE_DAYS days up to now. Answers the field that is wrong
 * when the range cannot be used (not a date, from not before to, longer than METRICS_MAX_RANGE_DAYS).
 */
export function metricsRangeOf(fromText: string | null, toText: string | null, now: Date = new Date()): MetricsRange | { invalid: "from" | "to"; why: string } {
    const read = (text: string): Date | null => {
        const date = new Date(text);
        return Number.isNaN(date.getTime()) ? null : date;
    };
    let to = now;
    if (toText !== null) {
        const parsed = read(toText);
        if (!parsed) return { invalid: "to", why: "to must be an ISO 8601 date" };
        to = DATE_ONLY.test(toText) ? new Date(parsed.getTime() + 86_400_000) : parsed;
    }
    let from = new Date(to.getTime() - METRICS_DEFAULT_RANGE_DAYS * 86_400_000);
    if (fromText !== null) {
        const parsed = read(fromText);
        if (!parsed) return { invalid: "from", why: "from must be an ISO 8601 date" };
        from = parsed;
    }
    if (from.getTime() >= to.getTime()) return { invalid: "from", why: "from must be before to" };
    if (to.getTime() - from.getTime() > METRICS_MAX_RANGE_DAYS * 86_400_000) {
        return { invalid: "from", why: `The range is at most ${METRICS_MAX_RANGE_DAYS} days` };
    }
    return { from, to };
}

/** "2026-12" of [date] on the clock of the server (what DATE_FORMAT(column, '%Y-%m') gives for a date stored on that clock). */
export function monthKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** The [count] calendar months that end with the month of [now], oldest first, and the first moment of the first one. */
export function seriesMonths(now: Date, count: number = METRICS_SERIES_MONTHS): { keys: string[]; start: Date } {
    const keys: string[] = [];
    for (let back = count - 1; back >= 0; back--) keys.push(monthKey(new Date(now.getFullYear(), now.getMonth() - back, 1)));
    return { keys, start: new Date(now.getFullYear(), now.getMonth() - (count - 1), 1) };
}

/** The most that adds up per (currency, plan) is rounded once: the total of a currency is the sum of its rounded plans, so the numbers always add up. */
export function roundedByCurrency(parts: Map<string, Map<string, number>>): { total: MoneyByCurrency; byPlan: Map<string, MoneyByCurrency> } {
    const total: MoneyByCurrency = {};
    const byPlan = new Map<string, MoneyByCurrency>();
    for (const [currency, plans] of [...parts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        for (const [plan, value] of plans) {
            const rounded = Math.round(value);
            total[currency] = (total[currency] ?? 0) + rounded;
            byPlan.set(plan, { ...(byPlan.get(plan) ?? {}), [currency]: rounded });
        }
    }
    return { total, byPlan };
}

//*************************************** */
//   The queries
//*************************************** */

/** The conversion of a trial: the start of the first period after the trial one (null: it never became a paid period). */
const TRIAL_INFO =
    "(SELECT t.subscription_id, (SELECT MIN(p.period_start) FROM subscription_periods p WHERE p.subscription_id = t.subscription_id " +
    "AND p.period_start > (SELECT MIN(p0.period_start) FROM subscription_periods p0 WHERE p0.subscription_id = t.subscription_id)) AS converted_at " +
    "FROM billing_trials t WHERE t.subscription_id IS NOT NULL)";

/** A subscription replaced by another one the owner bought (plan_replaced) is not a customer that left, and the one that replaces it is not a new customer. */
const NOT_REPLACED = "(s.cancel_reason IS NULL OR s.cancel_reason <> 'plan_replaced')";

/**
 * A new paid subscription: it is not complimentary, it did not start as a free trial (those are trials_started / trials_converted) and it
 * does not replace another one, unless the one it replaces was complimentary (2.1p.2: a gift that becomes a purchase is a new paying customer).
 */
const NEW_PAID = "(s.complimentary = 0 AND (s.replaces_subscription_id IS NULL OR EXISTS (SELECT 1 FROM subscriptions rs WHERE rs.id = s.replaces_subscription_id AND rs.complimentary = 1)) " +
    "AND NOT EXISTS (SELECT 1 FROM billing_trials bt WHERE bt.subscription_id = s.id))";

/** 2.1p.2: a plan the platform gave (complimentary) is never revenue, never a paying customer and never churn. */
const PAID_ONLY = "s.complimentary = 0";

/** A subscription that ended during its trial, never paid: it is a trial that was lost, not a customer that left. */
const NEVER_PAID = "(tr.subscription_id IS NOT NULL AND tr.converted_at IS NULL)";

/** The reason a subscription that ended counts under (the key of churned_by_reason). */
const CHURN_REASON_SQL =
    "CASE WHEN s.status = 'expired' THEN IF(s.past_due_since IS NOT NULL, 'expired_unpaid', 'expired') ELSE COALESCE(s.cancel_reason, 'unknown') END";

/** Subscriptions whose owner holds a coupon that may discount the next charge (the rule is CouponService.discountFor, which reads them one by one). */
const HAS_COUPON =
    "EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.owner_id = s.current_owner AND r.status = 'active' AND r.is_deleted = 0)";

const COUPON_PAGE = 500;

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

export class BusinessMetricsService {
    constructor(private readonly coupons: CouponService = new CouponService(),
                private readonly run: () => Promise<Query> = async () => {
                    const dataSource = await Database.getInstance();
                    return (sql, params) => dataSource.query(sql, params);
                }) {}

    /** The metrics of [range] (the last 30 days by default). Cached METRICS_CACHE_SECONDS when the module cache is on. */
    async compute(range: MetricsRange, mrrPastDue: MrrPastDue = "include", now: Date = new Date()): Promise<BusinessMetrics> {
        const load = () => this.load(range, mrrPastDue, now);
        if (!isModuleActive("cache")) return load();
        return cacheNamespace("subscription_metrics").wrap(`${range.from.toISOString()}|${range.to.toISOString()}|${mrrPastDue}`, METRICS_CACHE_SECONDS, load);
    }

    private async load(range: MetricsRange, mrrPastDue: MrrPastDue, now: Date): Promise<BusinessMetrics> {
        const query = await this.run();
        const [current, mrr, plans, period, series] = await Promise.all([
            this.counts(query), this.mrr(query, mrrPastDue, now), this.subscribersByPlan(query), this.period(query, range), this.series(query, now),
        ]);
        const counts = current.counts;
        const arr: MoneyByCurrency = Object.fromEntries(Object.entries(mrr.total).map(([currency, value]) => [currency, value * 12]));
        const planRows: PlanMetrics[] = [];
        for (const [code, { subscribers, seats }] of plans) {
            planRows.push({ plan_code: code, plan_name: (await getPlan(code))?.name ?? null, subscribers, paid_seats: seats, mrr: mrr.byPlan.get(code) ?? {} });
        }
        return {
            generated_at: now.toISOString(),
            tenancy: isMultiTenant() ? "multi" : "single",
            counted_by: isMultiTenant() ? "organization" : "user",
            range: { from: range.from.toISOString(), to: range.to.toISOString() },
            mrr_past_due: mrrPastDue,
            mrr: mrr.total, arr, counts, complimentary_active: current.complimentary,
            paid_seats: planRows.reduce((sum, row) => sum + row.paid_seats, 0), plans: planRows,
            ...period,
            series,
        };
    }

    /**
     * The current subscriptions by state. A paused one (the company is suspended) is only counted as paused. 2.1p.2: the complimentary
     * ones are in none of them: they are complimentary_active (not paused).
     */
    private async counts(query: Query): Promise<{ counts: BusinessMetrics["counts"]; complimentary: number }> {
        const [row] = await query(
            "SELECT COALESCE(SUM(status = 'active' AND paused_at IS NULL AND complimentary = 0), 0) AS active, COALESCE(SUM(status = 'trialing' AND paused_at IS NULL AND complimentary = 0), 0) AS trialing, " +
            "COALESCE(SUM(status = 'past_due' AND paused_at IS NULL AND complimentary = 0), 0) AS past_due, " +
            "COALESCE(SUM(cancel_at_period_end = 1 AND paused_at IS NULL AND complimentary = 0), 0) AS cancel_scheduled, " +
            "COALESCE(SUM(paused_at IS NOT NULL AND complimentary = 0), 0) AS paused, COALESCE(SUM(paused_at IS NULL AND complimentary = 1), 0) AS complimentary " +
            "FROM subscriptions WHERE current_owner IS NOT NULL");
        return {
            counts: { active: Number(row.active), trialing: Number(row.trialing), past_due: Number(row.past_due), cancel_scheduled: Number(row.cancel_scheduled), paused: Number(row.paused) },
            complimentary: Number(row.complimentary),
        };
    }

    /** The paying subscriptions of each plan and the seats they pay for (quantity is null when the price is not per seat). */
    private async subscribersByPlan(query: Query): Promise<Map<string, { subscribers: number; seats: number }>> {
        const rows = await query(
            "SELECT plan_code, COUNT(*) AS n, COALESCE(SUM(quantity), 0) AS seats FROM subscriptions WHERE current_owner IS NOT NULL AND paused_at IS NULL AND status IN ('active', 'past_due') AND complimentary = 0 " +
            "GROUP BY plan_code ORDER BY plan_code");
        return new Map(rows.map(row => [String(row.plan_code), { subscribers: Number(row.n), seats: Number(row.seats) }]));
    }

    /**
     * The mrr. The subscriptions with no coupon are grouped in the database by (plan, price, seats): one call of nextChargeOf per group, times
     * the number of subscriptions. The ones whose owner holds a coupon are read in pages and each goes through nextChargeOf with the real
     * CouponService, so the discount is the one the renewal charges. The scheduled downgrade is ignored (the current price counts until it
     * applies) and the credit is never subtracted: only amount - discount.
     */
    private async mrr(query: Query, mrrPastDue: MrrPastDue, now: Date): Promise<{ total: MoneyByCurrency; byPlan: Map<string, MoneyByCurrency> }> {
        const graceStart = new Date(now.getTime() - ConfigManager.getInstance().getConfig().PLANS.GRACE_DAYS * 86_400_000);
        const states = mrrPastDue === "include" ? "(s.status = 'active' OR (s.status = 'past_due' AND (s.past_due_since IS NULL OR s.past_due_since > ?)))" : "s.status = 'active'";
        const stateParams = mrrPastDue === "include" ? [graceStart] : [];
        const base = `FROM subscriptions s WHERE s.current_owner IS NOT NULL AND s.paused_at IS NULL AND ${PAID_ONLY} AND ${states}`;
        const parts = new Map<string, Map<string, number>>();
        const add = (currency: string, plan: string, value: number) => {
            const plans = parts.get(currency) ?? new Map<string, number>();
            plans.set(plan, (plans.get(plan) ?? 0) + value);
            parts.set(currency, plans);
        };
        const noCoupons = { discountFor: async () => null };

        const groups = await query(`SELECT s.plan_code, s.price_id, s.quantity, COUNT(*) AS n ${base} AND NOT ${HAS_COUPON} GROUP BY s.plan_code, s.price_id, s.quantity`, stateParams);
        for (const group of groups) {
            const charge = await nextChargeOf(this.stand(group, "metrics", null), noCoupons);
            if (charge && charge.price.type === "recurring") {
                add(charge.currency, String(group.plan_code), Number(group.n) * monthlyEquivalent(charge.amount, charge.price.interval, charge.price.intervalCount));
            }
        }

        let lastId = 0;
        for (;;) {
            const page = await query(`SELECT s.id, s.plan_code, s.price_id, s.quantity, s.current_owner, s.tenant_id ${base} AND ${HAS_COUPON} AND s.id > ? ORDER BY s.id LIMIT ${COUPON_PAGE}`, [...stateParams, lastId]);
            if (page.length === 0) break;
            const charges: Array<{ row: any; charge: Awaited<ReturnType<typeof nextChargeOf>> }> = [];
            for (const row of page) {
                charges.push({ row, charge: await runWithTenant(row.tenant_id ?? null, () => nextChargeOf(this.stand(row, row.current_owner, row.tenant_id), this.coupons)) });
            }
            // A coupon "once" discounts one charge: it is not part of what repeats, so the mrr keeps the full price
            const redemptionIds = charges.flatMap(item => (item.charge?.redemptionId ? [item.charge.redemptionId] : []));
            const once = new Set<number>();
            if (redemptionIds.length > 0) {
                for (const found of await query("SELECT r.id FROM coupon_redemptions r JOIN coupons c ON c.id = r.coupon_id WHERE r.id IN (?) AND c.duration = 'once'", [redemptionIds])) once.add(Number(found.id));
            }
            for (const { row, charge } of charges) {
                if (!charge || charge.price.type !== "recurring") continue;
                const discount = charge.redemptionId !== null && once.has(charge.redemptionId) ? 0 : charge.discount;
                add(charge.currency, String(row.plan_code), monthlyEquivalent(charge.amount - discount, charge.price.interval, charge.price.intervalCount));
            }
            lastId = Number(page[page.length - 1].id);
            if (page.length < COUPON_PAGE) break;
        }
        return roundedByCurrency(parts);
    }

    /** A subscription that only has what nextChargeOf reads: the plan, the price, the seats and the owner. It never has a scheduled price nor a credit. */
    private stand(row: { plan_code: string; price_id: number | string | null; quantity: number | string | null }, ownerId: string, tenantId: string | null): Subscription {
        return Object.assign(new Subscription(), {
            plan_code: row.plan_code, price_id: row.price_id === null ? null : Number(row.price_id), quantity: row.quantity === null ? null : Number(row.quantity),
            scheduled_price_id: null, scheduled_quantity: null, credit_balance: 0, current_owner: ownerId, tenant_id: tenantId ?? null, user_id: ownerId,
        });
    }

    /** What happened between from and to. */
    private async period(query: Query, range: MetricsRange): Promise<Omit<BusinessMetrics, "generated_at" | "tenancy" | "counted_by" | "range" | "mrr_past_due" | "mrr" | "arr" | "counts" | "complimentary_active" | "paid_seats" | "plans" | "series">> {
        const { from, to } = range;
        const [created] = await query(
            `SELECT COUNT(*) AS n FROM subscriptions s WHERE s.created_date >= ? AND s.created_date < ? AND ${NEW_PAID}`, [from, to]);
        const [started] = await query("SELECT COUNT(*) AS n FROM billing_trials WHERE subscription_id IS NOT NULL AND created_date >= ? AND created_date < ?", [from, to]);
        const [converted] = await query(
            `SELECT COUNT(*) AS n FROM ${TRIAL_INFO} c WHERE c.converted_at >= ? AND c.converted_at < ?`, [from, to]);
        const reasons = await query(
            `SELECT ${CHURN_REASON_SQL} AS reason, COUNT(*) AS n FROM subscriptions s LEFT JOIN ${TRIAL_INFO} tr ON tr.subscription_id = s.id ` +
            `WHERE s.status IN ('canceled', 'expired') AND s.ended_at >= ? AND s.ended_at < ? AND ${PAID_ONLY} AND NOT ${NEVER_PAID} AND ${NOT_REPLACED} GROUP BY reason`, [from, to]);
        const churnedByReason = Object.fromEntries(CHURN_REASON_KEYS.map(key => [key, 0])) as Record<ChurnReasonKey, number>;
        let churned = 0;
        for (const row of reasons) {
            const key = (CHURN_REASON_KEYS as readonly string[]).includes(row.reason) ? (row.reason as ChurnReasonKey) : "unknown";
            churnedByReason[key] += Number(row.n);
            churned += Number(row.n);
        }
        // Paying at the start of the range: it began before, had not ended, and was not in a trial then (the first paid period of a
        // trial starts at its own date, which may be later than the moment it was paid: a period paid ahead is not counted before it starts)
        const [atStart] = await query(
            `SELECT COUNT(*) AS n FROM subscriptions s LEFT JOIN ${TRIAL_INFO} tr ON tr.subscription_id = s.id ` +
            `WHERE s.created_date < ? AND (s.ended_at IS NULL OR s.ended_at >= ?) AND ${PAID_ONLY} AND (tr.subscription_id IS NULL OR (tr.converted_at IS NOT NULL AND tr.converted_at <= ?))`, [from, from, from]);
        return {
            new_subscriptions: Number(created.n),
            trials_started: Number(started.n),
            trials_converted: Number(converted.n),
            conversion_rate: rateOf(Number(converted.n), Number(started.n)),
            churned, churned_by_reason: churnedByReason,
            active_at_start: Number(atStart.n),
            churn_rate: rateOf(churned, Number(atStart.n)),
            revenue: await this.revenue(query, from, to),
        };
    }

    /** What was charged with success minus what was refunded, by currency (the payments of plans and of packs of credits). Only when the module payments is on. */
    private async revenue(query: Query, from: Date, to: Date): Promise<MoneyByCurrency> {
        if (!isModuleActive("payments")) return {};
        const charged = await query(
            "SELECT currency, SUM(amount) AS total FROM payments WHERE status IN ('succeeded', 'partially_refunded', 'refunded') AND succeeded_at >= ? AND succeeded_at < ? GROUP BY currency", [from, to]);
        const refunded = await query(
            "SELECT currency, SUM(amount) AS total FROM refunds WHERE status = 'succeeded' AND created_date >= ? AND created_date < ? GROUP BY currency", [from, to]);
        const net: MoneyByCurrency = {};
        for (const row of charged) net[String(row.currency)] = (net[String(row.currency)] ?? 0) + Number(row.total);
        for (const row of refunded) net[String(row.currency)] = (net[String(row.currency)] ?? 0) - Number(row.total);
        return Object.fromEntries(Object.entries(net).sort(([a], [b]) => a.localeCompare(b)));
    }

    /** New, churned and revenue of each of the last METRICS_SERIES_MONTHS months (the mrr of a past month is not kept: it is not invented). */
    private async series(query: Query, now: Date): Promise<MonthMetrics[]> {
        const { keys, start } = seriesMonths(now);
        const rows: MonthMetrics[] = keys.map(month => ({ month, new: 0, churned: 0, revenue: {} }));
        const at = new Map(rows.map(row => [row.month, row]));
        for (const row of await query(`SELECT DATE_FORMAT(s.created_date, '%Y-%m') AS month, COUNT(*) AS n FROM subscriptions s WHERE s.created_date >= ? AND ${NEW_PAID} GROUP BY month`, [start])) {
            const found = at.get(String(row.month));
            if (found) found.new = Number(row.n);
        }
        for (const row of await query(
            `SELECT DATE_FORMAT(s.ended_at, '%Y-%m') AS month, COUNT(*) AS n FROM subscriptions s LEFT JOIN ${TRIAL_INFO} tr ON tr.subscription_id = s.id ` +
            `WHERE s.status IN ('canceled', 'expired') AND s.ended_at >= ? AND ${PAID_ONLY} AND NOT ${NEVER_PAID} AND ${NOT_REPLACED} GROUP BY month`, [start])) {
            const found = at.get(String(row.month));
            if (found) found.churned = Number(row.n);
        }
        if (isModuleActive("payments")) {
            const add = (month: unknown, currency: unknown, value: number) => {
                const found = at.get(String(month));
                if (found) found.revenue[String(currency)] = (found.revenue[String(currency)] ?? 0) + value;
            };
            for (const row of await query(
                "SELECT DATE_FORMAT(succeeded_at, '%Y-%m') AS month, currency, SUM(amount) AS total FROM payments " +
                "WHERE status IN ('succeeded', 'partially_refunded', 'refunded') AND succeeded_at >= ? GROUP BY month, currency", [start])) add(row.month, row.currency, Number(row.total));
            for (const row of await query(
                "SELECT DATE_FORMAT(created_date, '%Y-%m') AS month, currency, SUM(amount) AS total FROM refunds WHERE status = 'succeeded' AND created_date >= ? GROUP BY month, currency", [start])) {
                add(row.month, row.currency, -Number(row.total));
            }
            for (const row of rows) row.revenue = Object.fromEntries(Object.entries(row.revenue).sort(([a], [b]) => a.localeCompare(b)));
        }
        return rows;
    }
}

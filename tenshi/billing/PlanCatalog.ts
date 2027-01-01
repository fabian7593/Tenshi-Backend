import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { readerInCourse } from "tenshi/persistance/TransactionScope";
import { isolatedNamespace } from "tenshi/cache/CacheFactory";
import { ICacheStore } from "tenshi/cache/ICacheStore";
import { quoteIdentifier } from "tenshi/persistance/MigrationHelpers";
import { Translations, parseTranslations } from "tenshi/i18n/Translations";

/*
    The plans of the database kept in a cache namespace with its own memory in the process
    (tenshi/cache), because the quotas and the feature flags read them on many requests:

        const plan = (await getPlanCatalog().snapshot()).byCode.get("pro");

    The five tables (plans, plan_prices, plan_limits, plan_features, plan_credits) are read in five
    small queries, only when the version stamp "plans" moved (tenshi/cache/VersionStamps.ts): the
    admin routes of the plans move it inside their transaction and empty the cache of their process
    at once; the other processes of a cluster compare the stamp at most every
    PLANS.CACHE_CHECK_SECONDS (1 s by default). The snapshot holds Maps, so it never leaves the
    memory of the process (a Redis driver does not hold it).
*/

/** One price of a plan, as the rest of billing uses it (amounts in minor units). */
export interface CatalogPrice {
    id: number;
    planId: number;
    type: "recurring" | "lifetime" | "prepaid";
    /** What one period costs (of one seat when perSeat is true: the total is periodTotal of SeatPricing.ts, never amount by itself) */
    amount: number;
    /** 2.1r: the amount is per person (the company buys a number of seats) */
    perSeat: boolean;
    currency: string;
    /** day, week, month or year; null for lifetime */
    interval: "day" | "week" | "month" | "year" | null;
    intervalCount: number;
    /** prepaid: the periods one payment covers */
    periodCount: number | null;
    trialDays: number;
    /** The id of this price at each provider ({ STRIPE: "price_..." }) */
    providerPriceIds: Record<string, string>;
    status: "active" | "archived";
    sortOrder: number;
}

/** One plan with its prices, limits, features and credits. */
export interface CatalogPlan {
    id: number;
    code: string;
    /** The original name and description; a person reads them through textIn(plan, language) of tenshi/i18n/Translations.ts */
    name: string;
    description: string | null;
    translations: Translations;
    isPublic: boolean;
    isDefault: boolean;
    sortOrder: number;
    status: "active" | "archived";
    /** Every price that is not deleted (active and archived), in their order */
    prices: CatalogPrice[];
    /** metric -> limit (a metric that is not here has no limit) */
    limits: Record<string, number>;
    features: string[];
    /** credit type -> credits of each period (gives them; every month in a longer period) */
    credits: Record<string, number>;
    /** 3.1.3: credit type -> the most unused credits passed to the next period (only the types that keep some) */
    creditsRollover: Record<string, number>;
    /** 3.1.3: credit type -> the most credits a customer may use and pay later (absent = none) */
    creditsOverage: Record<string, number>;
}

export interface CatalogSnapshot {
    /** The plans that are not deleted, in their order */
    plans: CatalogPlan[];
    byCode: Map<string, CatalogPlan>;
    byId: Map<number, CatalogPlan>;
    pricesById: Map<number, CatalogPrice>;
    /** The plan of the owners without a subscription (null when no plan is marked) */
    defaultPlan: CatalogPlan | null;
}

const EMPTY: CatalogSnapshot = { plans: [], byCode: new Map(), byId: new Map(), pricesById: new Map(), defaultPlan: null };

/** The JSON of provider_price_ids as an object of texts ({} when it is empty or broken). */
export function parseProviderPriceIds(text: string | null | undefined): Record<string, string> {
    try {
        const value = text ? JSON.parse(text) : {};
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        return Object.fromEntries(Object.entries(value).filter(([, id]) => typeof id === "string" && id !== "").map(([key, id]) => [key.toUpperCase(), String(id)]));
    } catch {
        return {};
    }
}

/** Builds the snapshot from the rows of the five tables (also used by the tests, without a database). */
export function buildSnapshot(plans: any[], prices: any[], limits: any[], features: any[], credits: any[]): CatalogSnapshot {
    const byId = new Map<number, CatalogPlan>();
    for (const row of plans) {
        byId.set(Number(row.id), {
            id: Number(row.id), code: String(row.code), name: String(row.name), description: row.description ?? null,
            translations: parseTranslations(row.translations),
            isPublic: Number(row.is_public) === 1 || row.is_public === true, isDefault: Number(row.is_default) === 1 || row.is_default === true,
            sortOrder: Number(row.sort_order) || 0, status: row.status === "archived" ? "archived" : "active",
            prices: [], limits: {}, features: [], credits: {}, creditsRollover: {}, creditsOverage: {},
        });
    }
    const pricesById = new Map<number, CatalogPrice>();
    for (const row of prices) {
        const plan = byId.get(Number(row.plan_id));
        if (!plan) continue;
        const price: CatalogPrice = {
            id: Number(row.id), planId: plan.id, type: row.type === "lifetime" || row.type === "prepaid" ? row.type : "recurring",
            amount: Number(row.amount), perSeat: Number(row.per_seat) === 1 || row.per_seat === true, currency: String(row.currency), interval: row.interval ?? null,
            intervalCount: Math.max(1, Number(row.interval_count) || 1), periodCount: row.period_count === null || row.period_count === undefined ? null : Number(row.period_count),
            trialDays: Number(row.trial_days) || 0, providerPriceIds: parseProviderPriceIds(row.provider_price_ids),
            status: row.status === "archived" ? "archived" : "active", sortOrder: Number(row.sort_order) || 0,
        };
        plan.prices.push(price);
        pricesById.set(price.id, price);
    }
    for (const row of limits) {
        const plan = byId.get(Number(row.plan_id));
        if (plan) plan.limits[String(row.metric)] = Number(row.limit_value);
    }
    for (const row of features) {
        const plan = byId.get(Number(row.plan_id));
        if (plan) plan.features.push(String(row.feature));
    }
    for (const row of credits) {
        const plan = byId.get(Number(row.plan_id));
        if (plan) plan.credits[String(row.credit_type)] = Number(row.credits);
        if (plan && Number(row.rollover_max ?? 0) > 0) plan.creditsRollover[String(row.credit_type)] = Number(row.rollover_max);
        if (plan && Number(row.overage_max ?? 0) > 0) plan.creditsOverage[String(row.credit_type)] = Number(row.overage_max);
    }
    const ordered = [...byId.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    for (const plan of ordered) plan.prices.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    return {
        plans: ordered, byId, pricesById,
        byCode: new Map(ordered.map(plan => [plan.code, plan])),
        defaultPlan: ordered.find(plan => plan.isDefault) ?? null,
    };
}

/** The five tables, without the deleted rows (five small queries). */
async function databaseSnapshot(): Promise<CatalogSnapshot> {
    const reader = readerInCourse(await Database.getInstance());
    const read = (table: string) => reader.query(`SELECT * FROM ${quoteIdentifier(table)} WHERE is_deleted = 0 ORDER BY id`);
    return buildSnapshot(await read("plans"), await read("plan_prices"), await read("plan_limits"), await read("plan_features"), await read("plan_credits"));
}

export class PlanCatalog {
    /** The last snapshot read, for the synchronous readers (null after invalidate()) */
    private last: CatalogSnapshot | null = null;

    /**
     * @param load  reads the five tables (the tests give their own)
     * @param cache where the snapshot lives: by default a namespace with its own memory that follows
     *              the stamp "plans" (a second catalog stands for another process in the tests)
     */
    constructor(private readonly load: () => Promise<CatalogSnapshot> = databaseSnapshot,
                private readonly cache: ICacheStore = isolatedNamespace("plans", {
                    stamp: "plans",
                    checkSeconds: () => ConfigManager.getInstance().getConfig().PLANS.CACHE_CHECK_SECONDS,
                })) {}

    /** The plans in use (read again only when the stamp "plans" moved). Never expires: the stamp decides. */
    snapshot(): Promise<CatalogSnapshot> {
        return this.cache.wrap("snapshot", 0, async () => {
            this.last = await this.load();
            return this.last;
        });
    }

    /** The last snapshot read (for synchronous readers such as the feature flags); empty before the first read. */
    cached(): CatalogSnapshot {
        return this.last ?? EMPTY;
    }

    /** Forgets what was read: the next snapshot() reads the tables again (call it after a change). */
    invalidate(): Promise<void> {
        this.last = null;
        return this.cache.invalidateLocal();
    }
}

let applicationCatalog: PlanCatalog | null = null;

/** The catalog of the application (created on first use: importing this file never opens the database). */
export function getPlanCatalog(): PlanCatalog {
    if (applicationCatalog === null) applicationCatalog = new PlanCatalog();
    return applicationCatalog;
}

/** Tests only: use [catalog] as the one of the application (null = the database one again). */
export function setPlanCatalogForTests(catalog: PlanCatalog | null): void {
    applicationCatalog = catalog;
}

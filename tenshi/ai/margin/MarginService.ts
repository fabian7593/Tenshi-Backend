import { EntityManager } from "typeorm";
import { config } from "tenshi/index";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { advancedOnlyModels, configuredModels, isLocalProvider } from "tenshi/ai/AIConfig";
import { addInterval } from "tenshi/billing/Periods";
import { CreditRate, monthsIn } from "tenshi/credits/CreditMath";
import type { PriceInterval } from "tenshi/entity/PlanPrice";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { CreditSource, CreditValue, ModelPrice, PlanAiCheck, checkPlanAi, creditValueOf, isFree, isStale, marginOf,
         minRateFor, usdOf, worstUsdPerCredit } from "tenshi/ai/margin/MarginMath";
import { WebSearchMargin, webSearchMargin } from "tenshi/ai/margin/WebSearchMargin";

/*
    3.1.2 "never at a loss": the margins of the platform, read from the database and AI.PRICES.

    The report says, with the module credits on:
      - the value of one credit (the cheapest credit sold: a pack or a paid plan);
      - each model of the profiles: its price (with the day it was checked), its rate, its margin
        and whether it is blocked. A model is blocked when it is paid and
          no_price          AI.PRICES has no price for it,
          no_credit_value   nothing sells credits yet, or a pack or plan is in a currency without
                            AI.MARGIN.USD_RATES (the cheapest credit is unknown),
          below_margin      its rate leaves less than AI.MARGIN.MIN_PERCENT (the provider raised its
                            price, a cheaper pack...): it stays blocked until the rate is raised;
      - each plan that gives AI credits: what they cost if all are spent in the most expensive model
        that is not blocked, against AI.MARGIN.PLAN_MAX_PERCENT of the price of one period.

    A local model (a provider that needs no key: Ollama, LM Studio...) costs nothing unless AI.PRICES
    gives it a price. The report is cached a few seconds in each process; the admin services empty
    the cache when they save a rate, a pack or a plan.
*/

/** How long a report is kept in the memory of a process. */
export const MARGIN_CACHE_MS = 30_000;

export type ModelBlockReason = "no_price" | "no_credit_value" | "below_margin";

export interface ModelMargin {
    provider: string;
    model: string;
    local: boolean;
    price: ModelPrice | null;
    /** The price was checked more than AI.MARGIN.PRICE_REVIEW_DAYS ago, or AI.PRICES does not say when */
    stale: boolean;
    rate: CreditRate | null;
    /** Where the rate comes from: the model itself, a default of its provider, or the default of everything */
    rateSource: "model" | "provider" | "default" | null;
    /** The row of ai_credit_rates that gives it (provider and model of the row, "*" for a default) */
    rateRow: { provider: string; model: string } | null;
    /** From 0 to 1 (null when it cannot be known: no rate or no value of a credit) */
    margin: number | null;
    /** The smallest rate that keeps the minimum margin (null when the value of a credit is unknown) */
    minRate: CreditRate | null;
    blocked: boolean;
    reason: ModelBlockReason | null;
}

export interface PlanMargin extends PlanAiCheck {
    planId: number;
    code: string;
    name: string;
    priceId: number | null;
    currency: string | null;
    /** A price paid once ("lifetime") that gives credits every period: the AI is never paid again */
    lifetime: boolean;
    /** 3.1.4: the plan includes the advanced AI (the feature ai_advanced, and it is paid) */
    advanced: boolean;
    /** 3.1.4: the plan is free: its customers only use the models that cost nothing */
    freeOnly: boolean;
}

export interface MarginReport {
    creditValue: CreditValue;
    minPercent: number;
    planMaxPercent: number;
    models: ModelMargin[];
    plans: PlanMargin[];
    /** 3.1.26: the search of the web, when its provider charges it (null: it is free, or there is none) */
    web: WebSearchMargin | null;
    /** The most one credit costs in the models that are not blocked (US dollars) */
    worstUsdPerCredit: number;
    /** 3.1.27: the same for a plan without the advanced level, which never reaches the models that are only in it */
    worstUsdPerCreditStandard: number;
}

interface RateRow { provider: string; model: string; input_per_million: number; output_per_million: number; cached_input_per_million: number | null }
interface PlanRow {
    plan_id: number; code: string; name: string; credits: number; price_id: number | null; amount: number | null; currency: string | null;
    type: string | null; period_count: number | null;
    /** 3.1.27: the length of one period (null for a price paid once); a period longer than a month gives the credits every month */
    interval?: string | null; interval_count?: number | null;
    /** 3.1.4: 1 when the plan has the feature ai_advanced (absent = 0) */
    advanced?: number | string | null;
}

/** The price of [model] in AI.PRICES, or null. */
export function priceOf(model: string): ModelPrice | null {
    const price = config.AI.PRICES?.[model];
    if (price === undefined || price === null) return null;
    return {
        inputPerMillion: Number(price.INPUT_PER_MILLION) || 0,
        outputPerMillion: Number(price.OUTPUT_PER_MILLION) || 0,
        cachedInputPerMillion: price.CACHED_INPUT_PER_MILLION === undefined ? null : Number(price.CACHED_INPUT_PER_MILLION) || 0,
        since: price.SINCE === undefined ? null : String(price.SINCE),
    };
}

/** The rate of [provider]/[model] among [rows], with the order of the database: the model, its provider, any provider, the default. */
export function resolveRate(rows: RateRow[], provider: string, model: string): { rate: CreditRate; source: ModelMargin["rateSource"]; row: { provider: string; model: string } } | null {
    const order: Array<[string, string, ModelMargin["rateSource"]]> = [[provider, model, "model"], [provider, "*", "provider"], ["*", model, "model"], ["*", "*", "default"]];
    for (const [p, m, source] of order) {
        const row = rows.find(r => r.provider === p && r.model === m);
        if (row) {
            return {
                rate: { inputPerMillion: Number(row.input_per_million), outputPerMillion: Number(row.output_per_million),
                        cachedInputPerMillion: row.cached_input_per_million === null ? null : Number(row.cached_input_per_million) },
                source,
                row: { provider: row.provider, model: row.model },
            };
        }
    }
    return null;
}

/** Builds the report from the rows (pure: the tests call it without a database). */
export function buildMarginReport(rates: RateRow[], packs: CreditSource[], planRows: PlanRow[], today: Date = new Date(), webCredits: number = 0): MarginReport {
    const margin = config.AI.MARGIN;
    const minMargin = margin.MIN_PERCENT / 100;
    const planSources: CreditSource[] = [];
    for (const row of planRows) {
        const perPeriod = planPeriodAmount(row);
        if (perPeriod !== null && row.currency !== null) {
            planSources.push({ kind: "plan", id: row.plan_id, name: row.name, credits: Number(row.credits), amount: perPeriod, currency: row.currency });
        }
    }
    const creditValue = creditValueOf([...packs, ...planSources], margin.USD_RATES);
    const value = creditValue.usdPerCredit;

    const models: ModelMargin[] = configuredModels(config.AI).map(({ provider, model }) => {
        const local = isLocalProvider(provider);
        const price = priceOf(model);
        const resolved = resolveRate(rates, provider, model);
        const free = local ? isFree(price) : price !== null && isFree(price);
        let reason: ModelBlockReason | null = null;
        let modelMargin: number | null = null;
        if (free) {
            modelMargin = 1;
        } else if (price === null) {
            reason = "no_price";
        } else if (value === null) {
            reason = "no_credit_value";
        } else {
            modelMargin = marginOf(price, resolved?.rate ?? { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: null }, value);
            if (modelMargin < minMargin - 1e-9) reason = "below_margin";
        }
        return {
            provider, model, local, price,
            stale: price !== null && !isFree(price) && isStale(price.since, margin.PRICE_REVIEW_DAYS, today),
            rate: resolved?.rate ?? null,
            rateSource: resolved?.source ?? null,
            rateRow: resolved?.row ?? null,
            // A part that costs money for 0 credits is shown as -100 %
            margin: modelMargin === null ? null : Number.isFinite(modelMargin) ? modelMargin : -1,
            minRate: value === null || free ? null : minRateFor(price, value, minMargin),
            blocked: reason !== null,
            reason,
        };
    });

    // The credits of a plan can only reach the models that are not blocked (3.1.4: and that its plan may use)
    const costOf = (m: ModelMargin) => worstUsdPerCredit(m.price, m.rate ?? { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: null });
    const worst = models.filter(m => !m.blocked).reduce((max, m) => Math.max(max, costOf(m)), 0);
    const onlyAdvanced = advancedOnlyModels(config.AI);
    const zeroCost = (m: ModelMargin) => m.local ? isFree(m.price) : m.price !== null && isFree(m.price);
    const worstFor = (advanced: boolean, freeOnly: boolean) => models
        .filter(m => !m.blocked && (!freeOnly || zeroCost(m)) && (advanced || !onlyAdvanced.has(`${m.provider}/${m.model}`)))
        .reduce((max, m) => Math.max(max, costOf(m)), 0);
    // A plan is free when none of its active prices costs something (what AITiers.ts decides for its customers)
    const paidPlans = new Set(planRows.filter(row => row.price_id !== null && Number(row.amount) > 0).map(row => row.plan_id));
    const plans: PlanMargin[] = planRows.map(row => {
        const lifetime = row.type === "lifetime";
        const perPeriod = lifetime ? null : planPeriodAmount(row);
        const priceUsd = row.price_id === null ? 0 : perPeriod === null ? (lifetime ? 0 : null) : usdOf(perPeriod, row.currency!, margin.USD_RATES);
        const freeOnly = !paidPlans.has(row.plan_id);
        const advanced = !freeOnly && Number(row.advanced ?? 0) > 0;
        return {
            ...checkPlanAi(priceUsd, Number(row.credits), worstFor(advanced, freeOnly), margin.PLAN_MAX_PERCENT),
            planId: row.plan_id, code: row.code, name: row.name, priceId: row.price_id, currency: row.currency, lifetime, advanced, freeOnly,
        };
    });
    return { creditValue, minPercent: margin.MIN_PERCENT, planMaxPercent: margin.PLAN_MAX_PERCENT, models, plans, web: webSearchMargin(config.AI, webCredits, value), worstUsdPerCredit: worst, worstUsdPerCreditStandard: worstFor(false, false) };
}

/** The months a period of the price has (1 for a month or less, 12 for a year): how many times it gives the credits of the plan. */
export function creditMonthsOf(interval: string | null | undefined, count: number | null | undefined): number {
    if (interval === null || interval === undefined) return 1;
    const start = new Date(Date.UTC(2026, 0, 1));
    return monthsIn(start, addInterval(start, interval as PriceInterval, Math.max(1, Number(count ?? 1))));
}

/**
 * What a plan price leaves for each time its credits are given (minor units), or null for a price without periods: a year of
 * 190.00 gives the credits twelve times, so each month has 15.83 to pay them. 3.1.27: before, the whole year counted for one month.
 */
function planPeriodAmount(row: PlanRow): number | null {
    if (row.price_id === null || row.amount === null || row.type === "lifetime") return null;
    const periods = row.type === "prepaid" ? Math.max(1, Number(row.period_count ?? 1)) : 1;
    return Math.floor(Number(row.amount) / (periods * creditMonthsOf(row.interval, row.interval_count)));
}

export class MarginService {
    private cached: { report: MarginReport; at: number } | null = null;
    /** The models this process already told about (provider/model:reason), so a block is told once */
    private readonly told = new Set<string>();

    /** The report read with [manager] (inside a transaction: what it is about to save is in it). */
    async read(manager?: EntityManager): Promise<MarginReport> {
        const db = manager ?? (await Database.getInstance()).manager;
        const rates: RateRow[] = await db.query(
            "SELECT provider, model, input_per_million, output_per_million, cached_input_per_million FROM ai_credit_rates WHERE is_deleted = 0");
        const packs: Array<{ id: number; name: string; credits: number; price: number; currency: string }> = await db.query(
            "SELECT id, name, credits, price, currency FROM credit_packs WHERE is_deleted = 0 AND is_active = 1");
        const plans: PlanRow[] = await db.query(
            "SELECT p.id AS plan_id, p.code, p.name, pc.credits, pp.id AS price_id, pp.amount, pp.currency, pp.type, pp.period_count, " +
            "pp.`interval`, pp.interval_count, " +
            "EXISTS (SELECT 1 FROM plan_features pf WHERE pf.plan_id = p.id AND pf.is_deleted = 0 AND pf.feature = 'ai_advanced') AS advanced " +
            "FROM plans p JOIN plan_credits pc ON pc.plan_id = p.id AND pc.is_deleted = 0 AND pc.credit_type = 'ai' AND pc.credits > 0 " +
            "LEFT JOIN plan_prices pp ON pp.plan_id = p.id AND pp.is_deleted = 0 AND pp.status = 'active' " +
            "WHERE p.is_deleted = 0 AND p.status = 'active' ORDER BY p.id, pp.id");
        const [search]: Array<{ credits: number }> = await db.query(
            "SELECT credits FROM credit_action_prices WHERE code = 'ai.web_search' AND is_active = 1");
        return buildMarginReport(rates,
            packs.map(pack => ({ kind: "pack", id: Number(pack.id), name: pack.name, credits: Number(pack.credits), amount: Number(pack.price), currency: pack.currency })),
            plans, new Date(), Number(search?.credits ?? 0));
    }

    /** The report of this process (read again after MARGIN_CACHE_MS, or after invalidate()). */
    async report(): Promise<MarginReport> {
        if (this.cached !== null && Date.now() - this.cached.at < MARGIN_CACHE_MS) return this.cached.report;
        const report = await this.read();
        this.cached = { report, at: Date.now() };
        this.tellBlocks(report);
        return report;
    }

    invalidate(): void {
        this.cached = null;
    }

    /** Whether a call to [provider]/[model] may be made (a model that is not in the profiles is checked alone). */
    async statusOf(provider: string, model: string): Promise<{ blocked: boolean; reason: ModelBlockReason | null }> {
        const report = await this.report();
        const found = report.models.find(m => m.provider === provider && m.model === model);
        return found ? { blocked: found.blocked, reason: found.reason } : { blocked: false, reason: null };
    }

    /** A model that becomes blocked is told once per process: an error in the log and the event ai.model_blocked (the super admins get a notice). */
    private tellBlocks(report: MarginReport): void {
        const web = report.web;
        if (web?.blocked !== true) this.told.delete("web");
        else if (!this.told.has("web")) {
            this.told.add("web");
            void insertLogBackend("block", "MarginService", `The search of the web (${web.model}) is off to keep the margin: ${web.reason}. `
                + `ai.web_search costs ${web.credits} credits and needs ${web.minCredits ?? "a price it can be compared with"}`, null, "ERROR", null, null).catch(() => undefined);
        }
        for (const model of report.models) {
            const key = `${model.provider}/${model.model}:${model.reason}`;
            if (!model.blocked) {
                for (const reason of ["no_price", "no_credit_value", "below_margin"]) this.told.delete(`${model.provider}/${model.model}:${reason}`);
                continue;
            }
            if (this.told.has(key)) continue;
            this.told.add(key);
            void insertLogBackend("block", "MarginService", `AI model ${model.provider}/${model.model} blocked to keep the margin: ${model.reason}`,
                null, "ERROR", null, null).catch(() => undefined);
            void eventBus.publish("ai.model_blocked", { provider: model.provider, model: model.model, reason: model.reason!,
                marginPercent: model.margin === null ? null : Math.round(model.margin * 1000) / 10, context: systemContext() }).catch(() => undefined);
        }
    }
}

let instance: MarginService | null = null;

/** The margins of this process. */
export function getMarginService(): MarginService {
    instance = instance ?? new MarginService();
    return instance;
}

/** Tests: start again with an empty cache. */
export function resetMarginService(): void {
    instance = null;
}

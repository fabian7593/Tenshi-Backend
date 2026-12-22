import fs from "fs";
import { DataSource, EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Plan } from "tenshi/entity/Plan";
import { PlanPrice } from "tenshi/entity/PlanPrice";
import { PlanLimit } from "tenshi/entity/PlanLimit";
import { PlanFeature } from "tenshi/entity/PlanFeature";
import { bumpStamp } from "tenshi/cache/VersionStamps";
import { isMinorAmount, projectCurrency } from "tenshi/payments/Money";
import { getPlanCatalog } from "tenshi/billing/PlanCatalog";
import { PLAN_CODE } from "tenshi/billing/Plans";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import type { Translations } from "tenshi/i18n/Translations";

/*
    The plans the database starts with (module billing). It runs at every start (and in
    npm run setup / migration:run) and only ever ADDS:

      1. an old PLANS.CATALOG still written in the configuration file (Tenshi 1.x and the 2.0
         development builds kept the plans there) is imported ONCE: each plan whose code is not in
         the table yet becomes a plan with one monthly or yearly price, its limits and its features
         (PLANS.DEFAULT_PLAN marks the default plan). A plan already there is never changed, so the
         import is idempotent and, after it, the database is what counts: the start warns that the
         keys are obsolete until they are removed from the file;
      2. otherwise, when the table plans is empty, the sample plans (see samplePlans): "Free" (the default, 5 exports a month),
         "Pro" (US$7.00 a month, 100 exports and the feature branding) and, with TENANCY.SUB_ACCOUNTS on, "Agency" (US$29.00 a
         month, 3 client workspaces, 500 exports, branding and white_label). In multi-tenant mode they also cap the members (the
         seats): 2, 10 and 10; a single app has no seats, so its plans have no members limit.

    A named lock keeps two processes of a cluster from seeding at the same time.
*/

/** One plan as PLANS.CATALOG of 1.x wrote it (amounts in minor units). */
export interface LegacyPlan {
    NAME?: unknown; DESCRIPTION?: unknown; PRICE?: unknown; CURRENCY?: unknown; INTERVAL?: unknown; TRIAL_DAYS?: unknown;
    FEATURES?: unknown; LIMITS?: unknown; PROVIDER_PRICE_IDS?: unknown; PUBLIC?: unknown;
}

/** A sample plan: the shape of the old catalog, and its texts in the other languages (the original is in English). */
export interface SamplePlan extends LegacyPlan {
    TRANSLATIONS: Translations;
}

/** What the seed did. */
export interface PlanSeedResult {
    imported: string[];
    sample: string[];
    /** Problems of the old catalog (its plans with problems are not imported) */
    problems: string[];
    /** true when the file still has PLANS.CATALOG or PLANS.DEFAULT_PLAN (the start warns) */
    legacyKeys: boolean;
}

/** What decides the sample plans: the seats only exist in multi-tenant mode, the agency plan only with the agency shape. */
export interface SamplePlanOptions {
    multiTenant: boolean;
    subAccounts: boolean;
}

/**
 * The sample plans of a new database: neutral examples a project renames or replaces (exports_per_month is a sample quota, see
 * POST /examples/quota/export), with their texts in the five languages (the name "Pro" is the same word in all of them). The members limit
 * (the seats) only in multi-tenant mode; the plan "agency" only with the agency shape. Their prices are in the currency of the project.
 */
export function samplePlans(options: SamplePlanOptions): Record<string, SamplePlan> {
    const seats = (members: number): Record<string, number> => (options.multiTenant ? { members } : {});
    const plans: Record<string, SamplePlan> = {
        free: { NAME: "Free", DESCRIPTION: "Try it for free", PRICE: 0, INTERVAL: "month",
                LIMITS: { ...seats(2), exports_per_month: 5 },
                TRANSLATIONS: {
                    es: { name: "Gratis", description: "Pruébalo sin pagar" },
                    "pt-BR": { name: "Grátis", description: "Experimente sem pagar" },
                    "zh-CN": { name: "免费版", description: "免费试用，无需付款" },
                    ja: { name: "無料", description: "無料でお試しください" },
                } },
        pro: { NAME: "Pro", DESCRIPTION: "For a growing team, with your brand", PRICE: 700, INTERVAL: "month",
               FEATURES: ["branding"], LIMITS: { ...seats(10), exports_per_month: 100 },
               TRANSLATIONS: {
                   es: { description: "Para un equipo que crece, con tu marca" },
                   "pt-BR": { description: "Para uma equipe em crescimento, com a sua marca" },
                   "zh-CN": { description: "适合成长中的团队，使用你自己的品牌" },
                   ja: { description: "成長中のチーム向け。自社ブランドで使えます" },
               } },
    };
    if (options.multiTenant && options.subAccounts) {
        plans.agency = { NAME: "Agency", DESCRIPTION: "Client workspaces under your own brand", PRICE: 2900, INTERVAL: "month",
                         FEATURES: ["branding", "white_label"], LIMITS: { members: 10, client_workspaces: 3, exports_per_month: 500 },
                         TRANSLATIONS: {
                             es: { name: "Agencia", description: "Espacios de cliente con tu propia marca" },
                             "pt-BR": { name: "Agência", description: "Espaços do cliente com a sua própria marca" },
                             "zh-CN": { name: "代理机构", description: "以你自己的品牌管理客户空间" },
                             ja: { name: "エージェンシー", description: "自社ブランドのクライアントスペース" },
                         } };
    }
    return plans;
}

/** The sample plans for the configuration that runs now. */
function samplePlansNow(): Record<string, SamplePlan> {
    const multiTenant = isMultiTenant();
    return samplePlans({ multiTenant, subAccounts: multiTenant && ConfigManager.getInstance().getConfig().TENANCY.SUB_ACCOUNTS === true });
}

/** What is wrong with one plan of an old PLANS.CATALOG (empty = it can be imported). */
export function problemsOfLegacyPlan(code: string, plan: LegacyPlan): string[] {
    const where = `PLANS.CATALOG.${code}`;
    const problems: string[] = [];
    if (!PLAN_CODE.test(code)) problems.push(`${where}: the code must be lower case letters, digits, "_" or "-" (at most 50)`);
    if (!isMinorAmount(plan.PRICE ?? 0)) problems.push(`${where}.PRICE must be a whole number of minor units (700 = 7.00)`);
    const currency = projectCurrency();
    if (plan.CURRENCY !== undefined && String(plan.CURRENCY).toUpperCase() !== currency) {
        problems.push(`${where}.CURRENCY must be ${currency}, the currency of the whole project (PAYMENTS.CURRENCY), or be left out`);
    }
    const interval = String(plan.INTERVAL ?? "month").toLowerCase();
    if (interval !== "month" && interval !== "year") problems.push(`${where}.INTERVAL must be "month" or "year"`);
    const trial = Number(plan.TRIAL_DAYS ?? 0);
    if (!Number.isInteger(trial) || trial < 0) problems.push(`${where}.TRIAL_DAYS must be a whole number of days`);
    for (const [metric, limit] of Object.entries(objectOf(plan.LIMITS))) {
        if (!Number.isInteger(Number(limit)) || Number(limit) < 0) problems.push(`${where}.LIMITS.${metric} must be a whole number (0 or more)`);
    }
    return problems;
}

function objectOf(value: unknown): Record<string, any> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

/** The configuration file as written ({} when it cannot be read): the old keys are only in the file. */
export function readConfigFile(file: string = ConfigManager.getInstance().getConfigPath()): any {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return {};
    }
}

/** Writes one plan (with its price, limits and features) of the old shape; [translations] only for a sample plan. */
async function insertPlan(manager: EntityManager, code: string, plan: LegacyPlan, isDefault: boolean, order: number, translations: Translations | null = null): Promise<void> {
    const saved = await manager.save(Plan, Object.assign(new Plan(), {
        code, name: String(plan.NAME ?? code).slice(0, 150) || code, description: plan.DESCRIPTION ? String(plan.DESCRIPTION).slice(0, 500) : null, translations,
        is_public: plan.PUBLIC !== false && plan.PUBLIC !== "false", is_default: isDefault, sort_order: order, status: "active",
    }));
    const amount = Number(plan.PRICE ?? 0);
    if (amount > 0) {
        const priceIds = Object.fromEntries(Object.entries(objectOf(plan.PROVIDER_PRICE_IDS))
            .filter(([, id]) => typeof id === "string" && id !== "").map(([provider, id]) => [provider.toUpperCase(), id]));
        await manager.save(PlanPrice, Object.assign(new PlanPrice(), {
            plan_id: saved.id, type: "recurring", amount, currency: projectCurrency(),
            interval: String(plan.INTERVAL ?? "month").toLowerCase(), interval_count: 1, period_count: null,
            trial_days: Number(plan.TRIAL_DAYS ?? 0), provider_price_ids: Object.keys(priceIds).length > 0 ? JSON.stringify(priceIds) : null,
            status: "active", sort_order: 0,
        }));
    }
    for (const [metric, limit] of Object.entries(objectOf(plan.LIMITS))) {
        await manager.save(PlanLimit, Object.assign(new PlanLimit(), { plan_id: saved.id, metric: String(metric).slice(0, 100), limit_value: Number(limit) }));
    }
    const features = Array.isArray(plan.FEATURES) ? plan.FEATURES.filter(item => typeof item === "string" && item !== "") : [];
    for (const feature of new Set(features as string[])) {
        await manager.save(PlanFeature, Object.assign(new PlanFeature(), { plan_id: saved.id, feature: feature.slice(0, 100) }));
    }
}

/**
 * Seeds the plans (see the top of this file): imports an old PLANS.CATALOG of [rawConfig] once, or
 * writes the sample plans into an empty table.
 */
export async function seedPlans(dataSource: DataSource, rawConfig: any = readConfigFile()): Promise<PlanSeedResult> {
    const legacy = objectOf(objectOf(rawConfig?.PLANS).CATALOG);
    const legacyDefault = typeof rawConfig?.PLANS?.DEFAULT_PLAN === "string" ? rawConfig.PLANS.DEFAULT_PLAN : null;
    const result: PlanSeedResult = { imported: [], sample: [], problems: [], legacyKeys: Object.keys(legacy).length > 0 || legacyDefault !== null };
    const mysqlFamily = dataSource.options.type === "mysql" || dataSource.options.type === "mariadb";
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    try {
        // MySQL / MariaDB: a named lock (the other engines are experimental: seed from one process)
        if (mysqlFamily) await runner.query("SELECT GET_LOCK('tenshi_plans_seed', 30)");
        await runner.startTransaction();
        try {
            const existing = new Set((await runner.query("SELECT code FROM plans")).map((row: any) => String(row.code)));
            const hasDefault = (await runner.query("SELECT id FROM plans WHERE is_default = 1 AND is_deleted = 0 LIMIT 1")).length > 0;
            let order = existing.size;
            if (Object.keys(legacy).length > 0) {
                for (const [code, plan] of Object.entries(legacy)) {
                    const problems = problemsOfLegacyPlan(code, objectOf(plan));
                    result.problems.push(...problems);
                    if (problems.length > 0 || existing.has(code)) continue;
                    await insertPlan(runner.manager, code, objectOf(plan), !hasDefault && code === (legacyDefault ?? Object.keys(legacy)[0]), order++);
                    result.imported.push(code);
                }
            } else if (existing.size === 0) {
                for (const [code, plan] of Object.entries(samplePlansNow())) {
                    await insertPlan(runner.manager, code, plan, code === "free", order++, plan.TRANSLATIONS);
                    result.sample.push(code);
                }
            }
            if (result.imported.length > 0 || result.sample.length > 0) await bumpStamp("plans", runner.manager);
            await runner.commitTransaction();
        } catch (error) {
            await runner.rollbackTransaction();
            throw error;
        }
    } finally {
        if (mysqlFamily) await runner.query("SELECT RELEASE_LOCK('tenshi_plans_seed')").catch(() => undefined);
        await runner.release();
    }
    if (result.imported.length > 0 || result.sample.length > 0) getPlanCatalog().invalidate();
    if (result.legacyKeys) {
        console.warn(`Plans: PLANS.CATALOG and PLANS.DEFAULT_PLAN are obsolete since 2.0: the plans live in the database ` +
            `(${result.imported.length > 0 ? `imported now: ${result.imported.join(", ")}` : "already imported"}). ` +
            `Manage them with /plan and /plan_price and remove those keys from the configuration (see UPGRADING).`);
    }
    for (const problem of result.problems) console.warn(`Plans: ${problem} (not imported).`);
    return result;
}

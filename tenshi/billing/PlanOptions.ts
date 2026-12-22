import ConfigManager from "tenshi/config/ConfigManager";
import type { Language } from "tenshi/i18n/Languages";
import { hasText, translate } from "tenshi/i18n/Texts";
import { projectText } from "tenshi/i18n/ProjectTexts";
import type { TenshiModuleDefinition } from "tenshi/modules/defineModule";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { metricPeriod } from "tenshi/billing/Periods";
import { CatalogPlan, getPlanCatalog } from "tenshi/billing/PlanCatalog";
import type { PlanOptionTexts } from "tenshi/billing/PlanOptionDefinition";

/*
    The catalog of what a plan can include, for the editor of plans (GET /plan/options): the features, the limits and the kinds
    of credits, each with its name and what it does in the language of who reads it. Nobody types a code by heart.

    Where each one comes from:
      declared   what the modules that are on declare (planFeatures, planLimits and creditTypes of defineModule): Tenshi's own and
                 the ones of the application. "available" false: the configuration of the project does not use it now (custom
                 domains off, webhooks open to every plan...), so it changes nothing in a plan
      flags      the flags of FEATURE_FLAGS of the configuration: a plan may include them too
      saved      the ones a plan already has and nobody declares ("declared" false): they are kept, shown apart as "of your app"

        await planOptions("es")     { groups, features, limits, credit_types }
        featureText("webhooks", "es")   { name, description } or null when nobody declares it
*/

/** The headings of the editor, in their order; what an application declares goes under its own ones, or under "app". */
const GROUPS: readonly string[] = ["company", "connections", "files", "ai"];
export const APP_GROUP = "app";

export interface PlanOptionView {
    name: string;
    description: string | null;
    group: string;
    /** false: only a plan has it (or a flag of the configuration without a declaration) */
    declared: boolean;
    /** false: the configuration of the project does not use it now */
    available: boolean;
}
export interface PlanFeatureView extends PlanOptionView { code: string }
export interface PlanLimitView extends PlanOptionView {
    metric: string;
    period: ReturnType<typeof metricPeriod>;
    when_empty: "unlimited" | "none" | "default";
    /** With when_empty "default": what is used */
    default_value: number | null;
    max: number | null;
}
export interface CreditTypeView extends PlanOptionView { type: string }

export interface PlanOptionsView {
    groups: Array<{ key: string; name: string }>;
    features: PlanFeatureView[];
    limits: PlanLimitView[];
    credit_types: CreditTypeView[];
}

export type PlanOptionKind = "feature" | "limit" | "credit";

/** The text of [code] in [language]: the one its module declares, else the files of Tenshi; null when nobody wrote it. */
function textOf(kind: PlanOptionKind, code: string, texts: PlanOptionTexts | undefined, language: Language): { name: string; description: string | null } | null {
    const own = texts?.[language] ?? texts?.[ConfigManager.getInstance().getConfig().SERVER?.DEFAULT_LANGUAGE as Language] ?? texts?.en;
    if (own) return { name: own.name, description: own.description ?? null };
    if (!hasText("plans", `${kind}.${code}.name`)) return null;
    return { name: translate(language, "plans", `${kind}.${code}.name`), description: translate(language, "plans", `${kind}.${code}.description`) || null };
}

/** "priority_matching" as a person reads it when nobody gave it a name: "Priority matching". */
export function readableCode(code: string): string {
    const words = code.replace(/_per_(day|week|month)$/, "").replace(/[_.]+/g, " ").trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

const activeModules = () => moduleRegistry.list().filter(definition => moduleRegistry.isActive(definition.name));

function groupName(key: string, language: Language): string {
    return hasText("plans", `group.${key}`) ? translate(language, "plans", `group.${key}`) : readableCode(key);
}

/** The name and the description of the feature [code] in [language]; null when no module that is on declares it. */
export function featureText(code: string, language: Language): { name: string; description: string | null } | null {
    for (const definition of activeModules()) {
        const found = (definition.planFeatures ?? []).find(item => item.code === code);
        if (found) return textOf("feature", code, found.texts, language);
    }
    return null;
}

/** The same for a limit. */
export function limitText(metric: string, language: Language): { name: string; description: string | null } | null {
    for (const definition of activeModules()) {
        const found = (definition.planLimits ?? []).find(item => item.metric === metric);
        if (found) return textOf("limit", metric, found.texts, language);
    }
    return null;
}

/** The same for a kind of credits. */
export function creditTypeText(type: string, language: Language): { name: string; description: string | null } | null {
    for (const definition of activeModules()) {
        const found = (definition.creditTypes ?? []).find(item => item.type === type);
        if (found) return textOf("credit", type, found.texts, language);
    }
    return null;
}

const byGroup = (a: PlanOptionView, b: PlanOptionView): number => {
    const place = (group: string) => (GROUPS.includes(group) ? GROUPS.indexOf(group) : group === APP_GROUP ? 1000 : 500);
    return place(a.group) - place(b.group);
};

/**
 * Everything a plan can include now, in [language] ([plans]: the ones that exist, for the codes only they know; [modules]: the ones
 * that are on).
 */
export function planOptionsOf(language: Language, plans: ReadonlyArray<Pick<CatalogPlan, "features" | "limits" | "credits">>,
                              modules: ReadonlyArray<TenshiModuleDefinition> = activeModules()): PlanOptionsView {
    const features = new Map<string, PlanFeatureView>();
    const limits = new Map<string, PlanLimitView>();
    const credits = new Map<string, CreditTypeView>();
    const view = (kind: PlanOptionKind, code: string, item: { group?: string; texts?: PlanOptionTexts; available?: () => boolean }): PlanOptionView => {
        const text = textOf(kind, code, item.texts, language);
        return { name: text?.name ?? readableCode(code), description: text?.description ?? null, group: item.group ?? APP_GROUP, declared: true, available: item.available?.() ?? true };
    };
    const unknown = (code: string, description: string | null = null): PlanOptionView =>
        ({ name: readableCode(code), description, group: APP_GROUP, declared: false, available: true });
    const limitOf = (metric: string): Omit<PlanLimitView, keyof PlanOptionView> =>
        ({ metric, period: metricPeriod(metric), when_empty: "unlimited", default_value: null, max: null });

    for (const definition of modules) {
        for (const item of definition.planFeatures ?? []) features.set(item.code, { code: item.code, ...view("feature", item.code, item) });
        for (const item of definition.planLimits ?? []) {
            limits.set(item.metric, {
                ...limitOf(item.metric), ...view("limit", item.metric, item), when_empty: item.whenEmpty ?? "unlimited",
                default_value: item.whenEmpty === "default" ? item.defaultValue?.() ?? null : null, max: item.max ?? null,
            });
        }
        for (const item of definition.creditTypes ?? []) credits.set(item.type, { type: item.type, ...view("credit", item.type, item) });
    }
    // The flags of the configuration: a plan may include one of them (isFeatureEnabled), and its DESCRIPTION is what the project wrote
    for (const [name, flag] of Object.entries(ConfigManager.getInstance().getConfig().FEATURE_FLAGS ?? {})) {
        if (features.has(name)) continue;
        const own = unknown(name, projectText(flag.DESCRIPTION, language, "") || null);
        features.set(name, { code: name, ...own, name: projectText(flag.NAME, language, "") || own.name });
    }
    for (const plan of plans) {
        for (const code of plan.features) if (!features.has(code)) features.set(code, { code, ...unknown(code) });
        for (const metric of Object.keys(plan.limits)) if (!limits.has(metric)) limits.set(metric, { ...limitOf(metric), ...unknown(metric) });
        for (const type of Object.keys(plan.credits)) if (!credits.has(type)) credits.set(type, { type, ...unknown(type) });
    }
    const result = { features: [...features.values()].sort(byGroup), limits: [...limits.values()].sort(byGroup), credit_types: [...credits.values()].sort(byGroup) };
    const used = [...result.features, ...result.limits, ...result.credit_types].sort(byGroup).map(item => item.group);
    return { groups: [...new Set(used)].map(key => ({ key, name: groupName(key, language) })), ...result };
}

/** The catalog of now, with the plans of the database. */
export async function planOptions(language: Language): Promise<PlanOptionsView> {
    return planOptionsOf(language, (await getPlanCatalog().snapshot()).plans);
}

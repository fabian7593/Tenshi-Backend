import type { Language } from "tenshi/i18n/Languages";
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";

/*
    What a module declares about the plans, so the editor of plans offers it by name and nobody types a code by heart:

        defineModule({
            name: "matching",
            planFeatures: [{ code: "priority_matching", texts: {
                en: { name: "Priority matching", description: "The requests of the customer are matched first" },
                es: { name: "Emparejamiento prioritario", description: "Las solicitudes del cliente se emparejan primero" },
            } }],
            planLimits: [{ metric: "matches_per_month", texts: { en: { name: "Matches", description: "How many matches it makes" } } }],
            creditTypes: [{ type: "sms", texts: { en: { name: "SMS", description: "Each text message spends one" } } }],
        });

    The code that uses them does not change: requireFeature("priority_matching"), requireQuota("matches_per_month"). Only the
    modules that are on are offered (tenshi/billing/PlanOptions.ts, GET /plan/options). This file has no imports of the database:
    defineModule checks the declarations with it.
*/

/** What people read of something a plan includes, in one language. */
export interface PlanOptionText {
    /** At most 80 characters: "Priority matching" */
    name: string;
    /** One line that says what it does, for who decides the plans (at most 300 characters) */
    description?: string;
}

export type PlanOptionTexts = Partial<Record<Language, PlanOptionText>>;

interface PlanOption {
    /** The heading it goes under in the editor: "company", "connections", "files", "ai", or "app" (the default: what your application adds) */
    group?: string;
    /** By language, English at least. Without them, the files of Tenshi (tenshi/data/json/i18n/plans.<language>.json) */
    texts?: PlanOptionTexts;
    /** Whether the configuration of the project uses it now (absent: always). One that is not used is only shown in a plan that already has it */
    available?: () => boolean;
}

/** A feature a plan may include (plan_features): requireFeature(code) and the module that declares it ask for it. */
export interface PlanFeatureDeclaration extends PlanOption {
    /** Letters, digits, "_" or ".": it never changes, the plans keep it */
    code: string;
}

/** A limit a plan may set (plan_limits). */
export interface PlanLimitDeclaration extends PlanOption {
    /** The metric as the code asks for it; its end says the period: "exports_per_month" starts again each month, "members" never */
    metric: string;
    /** What a plan without this limit means: "unlimited" (the default), "none" (nothing is allowed) or "default" (the value of the configuration, [defaultValue]) */
    whenEmpty?: "unlimited" | "none" | "default";
    /** With whenEmpty "default": the value that is used */
    defaultValue?: () => number;
    /** The largest value that makes sense (a percent: 100) */
    max?: number;
}

/** A kind of credits a plan may give (plan_credits). */
export interface CreditTypeDeclaration extends PlanOption {
    /** "ai", "sms": letters, digits, "_" or "." */
    type: string;
}

/** The names of the features, the metrics and the credit types (the same rule of the admin routes of the plans). */
export const PLAN_OPTION_CODE = /^[A-Za-z][A-Za-z0-9_.]{0,99}$/;
const GROUP = /^[a-z][a-z0-9_]{0,39}$/;
const NAME_MAX = 80;
const DESCRIPTION_MAX = 300;

/** The three lists a module declares. */
export interface PlanOptionDeclarations {
    planFeatures?: PlanFeatureDeclaration[];
    planLimits?: PlanLimitDeclaration[];
    creditTypes?: CreditTypeDeclaration[];
}

function checkList<T extends PlanOption>(list: T[] | undefined, what: string, codeOf: (item: T) => unknown, moduleName: string): T[] {
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw new Error(`The module "${moduleName}": ${what} must be a list`);
    const seen = new Set<string>();
    return list.map(item => {
        const code = String(codeOf(item) ?? "");
        const label = `The module "${moduleName}", ${what} "${code.slice(0, 100)}"`;
        if (!PLAN_OPTION_CODE.test(code)) throw new Error(`${label}: the name must be letters, digits, "_" or "." (at most 100)`);
        if (seen.has(code)) throw new Error(`${label}: it is declared twice`);
        seen.add(code);
        if (item.group !== undefined && !GROUP.test(item.group)) throw new Error(`${label}: group must be lowercase letters, digits or "_"`);
        if (item.available !== undefined && typeof item.available !== "function") throw new Error(`${label}: available must be a function`);
        checkTexts(item.texts, label);
        return Object.freeze({ ...item });
    });
}

/** Checks the names by language of something a module declares ([label] says which one in the error). */
export function checkTexts(texts: PlanOptionTexts | undefined, label: string): void {
    if (texts === undefined) return;
    if (texts === null || typeof texts !== "object" || texts.en === undefined) throw new Error(`${label}: texts are by language and need English ("en")`);
    for (const [language, text] of Object.entries(texts)) {
        if (!isSupportedLanguage(language)) throw new Error(`${label}: texts.${language} is not a language Tenshi has (${SUPPORTED_LANGUAGES.join(", ")})`);
        const name = String(text?.name ?? "").trim();
        if (name === "" || name.length > NAME_MAX) throw new Error(`${label}: texts.${language} needs a name (at most ${NAME_MAX} characters)`);
        if ((text?.description ?? "").length > DESCRIPTION_MAX) throw new Error(`${label}: texts.${language}.description is too long (at most ${DESCRIPTION_MAX} characters)`);
    }
}

/** Checks what a module declares about the plans (a mistake stops the start with its name). */
export function checkPlanOptions(declared: PlanOptionDeclarations, moduleName: string): Required<PlanOptionDeclarations> {
    for (const limit of Array.isArray(declared.planLimits) ? declared.planLimits : []) {
        if (limit?.whenEmpty === "default" && typeof limit.defaultValue !== "function") {
            throw new Error(`The module "${moduleName}", planLimits "${String(limit.metric).slice(0, 100)}": whenEmpty "default" needs defaultValue`);
        }
    }
    return {
        planFeatures: checkList(declared.planFeatures, "planFeatures", item => item?.code, moduleName),
        planLimits: checkList(declared.planLimits, "planLimits", item => item?.metric, moduleName),
        creditTypes: checkList(declared.creditTypes, "creditTypes", item => item?.type, moduleName),
    };
}

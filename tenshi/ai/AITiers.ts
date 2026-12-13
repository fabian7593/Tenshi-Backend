import ConfigManager, { AIConfig } from "tenshi/config/ConfigManager";
export { advancedOnlyModels } from "tenshi/ai/AIConfig";
import { AIError } from "tenshi/ai/AIErrors";
import { advancedOnlyModels, isLocalProvider, resolveAIProfile } from "tenshi/ai/AIConfig";
import { isFree } from "tenshi/ai/margin/MarginMath";
import { getMarginService, priceOf } from "tenshi/ai/margin/MarginService";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { ownerPlanOf } from "tenshi/billing/OwnerPlan";
import { getPlan } from "tenshi/billing/Plans";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import type { CatalogPlan } from "tenshi/billing/PlanCatalog";

/*
    3.1.4, the levels of AI the customers buy: "standard" and "advanced" (the screens call them
    «IA estándar» and «IA avanzada», texts like any other). Each level is an ordered list of profiles
    (AI.TIERS), so a level has N models:

        "TIERS": { "standard": ["default", "local"], "advanced": ["smart", "default"] }

    A call of a level uses the first profile of its list that the plan of the owner may use and the
    margins do not block (3.1.2): a model that loses its margin is skipped and the next one answers.

    What a plan may use (only while the module billing is on; without it, or without any plan, every
    model is open: a platform that only sells packs):
      - the advanced level: the plans with the feature "ai_advanced" that are paid;
      - a free plan (no price that costs something) uses only the models that cost nothing (a local
        model): its credits never cost the platform money;
      - a model that only the advanced profiles reach is "advanced": a plan without the level cannot
        use it, also through an agent or another feature that names the profile.
    The meter of the credits (tenshi/credits/DatabaseCreditMeter.ts) checks the last two on every call
    (AIError "model_not_in_plan", 403); the margins (MarginService) count for each plan only the
    models it may reach (rule 4, AI.MARGIN.PLAN_MAX_PERCENT).
*/

export const AI_TIERS = ["standard", "advanced"] as const;
export type AITier = typeof AI_TIERS[number];

/** The feature of a plan that opens the advanced level. */
export const ADVANCED_FEATURE = "ai_advanced";

/** What the plan of an owner may use. */
export interface TierAccess {
    /** The code of its plan (null: no plan, or the module billing is off) */
    plan: string | null;
    /** It may use the advanced level */
    advanced: boolean;
    /** Its plan is free: only the models that cost nothing */
    freeOnly: boolean;
}

/** Without plans every model is open. */
export const OPEN_ACCESS: TierAccess = { plan: null, advanced: true, freeOnly: false };

/** Why a level cannot be used: its plan, every model of it paused by the margins, or no profile in AI.TIERS. */
export type TierBlock = "not_in_plan" | "paused" | "not_configured";

const modelKey = (provider: string, model: string) => `${provider}/${model}`;

/** A model that costs the platform nothing: a local one without a price, or one whose price is 0. */
export function isZeroCostModel(provider: string, model: string): boolean {
    const price = priceOf(model);
    return isLocalProvider(provider) ? isFree(price) : price !== null && isFree(price);
}

/** Whether [access] may use [provider]/[model]; null when it may, else why not. */
export function modelRefusal(ai: AIConfig, access: TierAccess, provider: string, model: string): "free_plan" | "advanced" | null {
    if (access.freeOnly && !isZeroCostModel(provider, model)) return "free_plan";
    if (!access.advanced && advancedOnlyModels(ai).has(modelKey(provider, model))) return "advanced";
    return null;
}

/** A plan is free when none of its active prices costs something. */
export function isFreePlan(plan: Pick<CatalogPlan, "prices">): boolean {
    return !plan.prices.some(price => price.status === "active" && Number(price.amount) > 0);
}

/** What [plan] may use (null: no plan). */
export function accessOfPlan(plan: Pick<CatalogPlan, "code" | "prices" | "features"> | null): TierAccess {
    if (plan === null) return OPEN_ACCESS;
    const free = isFreePlan(plan);
    return { plan: plan.code, advanced: !free && plan.features.includes(ADVANCED_FEATURE), freeOnly: free };
}

/** The level of a request: "standard" when it does not say; anything else is not a level (null). */
export function tierOf(value: unknown): AITier | null {
    if (value === undefined || value === null || value === "") return "standard";
    return (AI_TIERS as readonly string[]).includes(String(value)) ? String(value) as AITier : null;
}

export class AITierService {
    private get ai(): AIConfig {
        return ConfigManager.getInstance().getConfig().AI;
    }

    /** What the plan of [ownerId] (a person in single mode, an organization in multi-tenant mode) may use now. */
    async accessOf(ownerId: string | null): Promise<TierAccess> {
        if (ownerId === null || !isModuleActive("billing")) return OPEN_ACCESS;
        const { code } = await ownerPlanOf(ownerId);
        return accessOfPlan(await getPlan(code));
    }

    /** What the plan of the owner of the calls of [userId] may use: its organization in multi-tenant mode, else the person. */
    async accessOfUser(userId: string | null): Promise<TierAccess> {
        return this.accessOf(isMultiTenant() ? currentOrganizationId() : userId);
    }

    /**
     * The profile a call of [tier] uses for [access]: the first of AI.TIERS[tier] the plan may use and the
     * margins do not block. AIError "model_not_in_plan" (403) when the plan does not include the level or
     * has no model of it; "model_blocked" (503) when every model it may use is paused.
     */
    async profileFor(tier: AITier, access: TierAccess): Promise<string> {
        const names = this.ai.TIERS?.[tier] ?? [];
        if (tier === "advanced" && !access.advanced) {
            throw new AIError("model_not_in_plan", access.freeOnly
                ? "The advanced AI is for the paid plans: change the plan to use it."
                : "The plan does not include the advanced AI: change the plan to use it.");
        }
        if (names.length === 0) throw new AIError("model_not_in_plan", `The ${tier} AI is not offered (AI.TIERS.${tier} is empty).`);
        let paused = false;
        for (const name of names) {
            const profile = resolveAIProfile(this.ai, name);
            if (modelRefusal(this.ai, access, profile.provider, profile.model) !== null) continue;
            if (isModuleActive("credits") && (await getMarginService().statusOf(profile.provider, profile.model)).blocked) {
                paused = true;
                continue;
            }
            return name;
        }
        if (paused) throw new AIError("model_blocked", `Every model of the ${tier} AI is paused to keep the margin: the platform has to check their prices.`);
        throw new AIError("model_not_in_plan", `The ${tier} AI has no model that costs nothing, and a free plan only uses those: change the plan to use it.`);
    }

    /** Each level for [access]: whether a call of it would find a model, and why not. */
    async tiersFor(access: TierAccess): Promise<Array<{ tier: AITier; available: boolean; reason: TierBlock | null }>> {
        const answer: Array<{ tier: AITier; available: boolean; reason: TierBlock | null }> = [];
        for (const tier of AI_TIERS) {
            if ((this.ai.TIERS?.[tier] ?? []).length === 0) {
                answer.push({ tier, available: false, reason: "not_configured" });
                continue;
            }
            const reason = await this.profileFor(tier, access).then(() => null, (error: unknown) => {
                if (error instanceof AIError && error.code === "model_blocked") return "paused" as const;
                if (error instanceof AIError && error.code === "model_not_in_plan") return "not_in_plan" as const;
                throw error;
            });
            answer.push({ tier, available: reason === null, reason });
        }
        return answer;
    }
}

let service: AITierService | null = null;

export function aiTierService(): AITierService {
    service ??= new AITierService();
    return service;
}

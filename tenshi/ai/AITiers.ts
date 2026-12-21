import ConfigManager, { AIConfig } from "tenshi/config/ConfigManager";
export { advancedOnlyModels } from "tenshi/ai/AIConfig";
import { AICreditsError, AIError } from "tenshi/ai/AIErrors";
import { advancedOnlyModels, isLocalProvider, modelLabelOf, resolveAIProfile } from "tenshi/ai/AIConfig";
import { isFree } from "tenshi/ai/margin/MarginMath";
import { getMarginService, priceOf } from "tenshi/ai/margin/MarginService";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { ownerPlanOf } from "tenshi/billing/OwnerPlan";
import { getPlan } from "tenshi/billing/Plans";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import { creditService } from "tenshi/credits/CreditService";
import { organizationOwner, userOwner } from "tenshi/credits/CreditOwner";
import { agencyNameOf, noCreditsOfAgency, payerOf } from "tenshi/credits/CreditPayer";
import { relativeCost } from "tenshi/credits/CreditMath";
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
      - a free plan (no price that costs something) pays only the models that cost nothing (a local
        model) with the credits of the plan: they never cost the platform money. 3.1.14, AI.FREE_PLAN_PAID_MODELS:
        "packs" (the default) lets it use the models that cost money with the credits it bought (a pack), and only
        with those (the reservation says lot_source "purchase"); "never" keeps it on the models that cost nothing;
      - a model that only the advanced profiles reach is "advanced": a plan without the level cannot
        use it, also through an agent or another feature that names the profile.
    The meter of the credits (tenshi/credits/DatabaseCreditMeter.ts) checks the last two on every call
    (AIError "model_not_in_plan", 403); the margins (MarginService) count for each plan only the
    models it may reach (rule 4, AI.MARGIN.PLAN_MAX_PERCENT).

    3.2.2, AI.CHAT.PICKER "models": the person picks one of the models of AI.TIERS instead of a level, each with what it
    costs next to the first one (x1, x4). The same checks: a model is of the first level that lists it, and the plan, the
    margins and the bought credits say whether it may be used. No other model takes the place of the one picked.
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
    /** Its plan is free: the credits of the plan pay only the models that cost nothing */
    freeOnly: boolean;
    /** 3.1.14: the features of its plan (null: no plan, every piece of the AI is open) */
    features: string[] | null;
    /** 3.1.14: a free plan with AI.FREE_PLAN_PAID_MODELS "packs": the credits it bought that are free (they pay the models that cost money) */
    boughtCredits: number;
    /** The agency that pays the credits of this client workspace: who has to buy them (null: the owner itself) */
    agency?: string | null;
}

/** Without plans every model is open. */
export const OPEN_ACCESS: TierAccess = { plan: null, advanced: true, freeOnly: false, features: null, boughtCredits: 0 };

/** 3.1.14: the source of the lots that pay a model that costs money on a free plan (the packs it bought). */
export const BOUGHT_LOTS = "purchase";

/**
 * Why a level cannot be used: its plan, every model of it paused by the margins, or no profile in AI.TIERS. 3.1.14:
 * "needs_pack" = a free plan that could use it with the credits it bought, and it has none free.
 */
export type TierBlock = "not_in_plan" | "paused" | "not_configured" | "needs_pack" | "not_fit";

/** 3.2.2: a model a person may pick (AI.CHAT.PICKER "models"). */
export interface PickableModel {
    /** Its profile of AI.PROFILES: what the chat sends as "model" */
    id: string;
    name: string;
    tier: AITier;
    /** What it costs next to the first model of the list (1 = the same); null when it cannot be known (no credits, or the first one is free) */
    multiplier: number | null;
    available: boolean;
    reason: TierBlock | null;
}

const modelKey = (provider: string, model: string) => `${provider}/${model}`;

/** A model that costs the platform nothing: a local one without a price, or one whose price is 0. */
export function isZeroCostModel(provider: string, model: string): boolean {
    const price = priceOf(model);
    return isLocalProvider(provider) ? isFree(price) : price !== null && isFree(price);
}

/**
 * Whether [access] may use [provider]/[model]; null when it may, else why not. 3.1.14: "packs_only" = a free plan may use
 * it only with the credits it bought, and it has none free.
 */
export function modelRefusal(ai: AIConfig, access: TierAccess, provider: string, model: string): "free_plan" | "packs_only" | "advanced" | null {
    if (access.freeOnly && !isZeroCostModel(provider, model)) {
        if (ai.FREE_PLAN_PAID_MODELS !== "packs") return "free_plan";
        if (access.boughtCredits <= 0) return "packs_only";
    }
    if (!access.advanced && advancedOnlyModels(ai).has(modelKey(provider, model))) return "advanced";
    return null;
}

/** 3.1.14: a call of [access] to [provider]/[model] that only the credits it bought may pay (a free plan, a model that costs money). */
export function paidWithBoughtCredits(access: TierAccess, provider: string, model: string): boolean {
    return access.freeOnly && !isZeroCostModel(provider, model);
}

/** A plan is free when none of its active prices costs something. */
export function isFreePlan(plan: Pick<CatalogPlan, "prices">): boolean {
    return !plan.prices.some(price => price.status === "active" && Number(price.amount) > 0);
}

/** What [plan] may use (null: no plan). */
export function accessOfPlan(plan: Pick<CatalogPlan, "code" | "prices" | "features"> | null): TierAccess {
    if (plan === null) return OPEN_ACCESS;
    const free = isFreePlan(plan);
    return { plan: plan.code, advanced: !free && plan.features.includes(ADVANCED_FEATURE), freeOnly: free, features: [...plan.features], boughtCredits: 0 };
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
        const access = accessOfPlan(await getPlan(code));
        if (!access.freeOnly || this.ai.FREE_PLAN_PAID_MODELS !== "packs" || !isModuleActive("credits")) return access;
        // A client workspace uses the ones its agency bought
        const payer = await payerOf(isMultiTenant() ? organizationOwner(ownerId) : userOwner(ownerId));
        return { ...access, boughtCredits: await creditService().repository.freeCreditsOf(payer.owner, BOUGHT_LOTS),
                 agency: payer.usedBy === null ? null : await agencyNameOf(payer.owner.id) };
    }

    /** What the plan of the owner of the calls of [userId] may use: its organization in multi-tenant mode, else the person. */
    async accessOfUser(userId: string | null): Promise<TierAccess> {
        return this.accessOf(isMultiTenant() ? currentOrganizationId() : userId);
    }

    /**
     * The profile a call of [tier] uses for [access]: the first of AI.TIERS[tier] the plan may use and the
     * margins do not block. AIError "model_not_in_plan" (403) when the plan does not include the level or
     * has no model of it; "model_blocked" (503) when every model it may use is paused. 3.1.14: AICreditsError (402)
     * when a free plan could use one with the credits it bought and has none free.
     */
    async profileFor(tier: AITier, access: TierAccess, model: string | null = null, chat: boolean = false): Promise<string> {
        return this.firstUsable(tier, access, model === null ? this.ai.TIERS?.[tier] ?? [] : [model], chat);
    }

    /** 3.2.2: the level of the model [id] a person picked: the first one of AI.TIERS that lists it (null: it is not of the list). */
    tierOfModel(id: string): AITier | null {
        return AI_TIERS.find(tier => (this.ai.TIERS?.[tier] ?? []).includes(id)) ?? null;
    }

    /**
     * 3.1.23: the profile of a call of [tier] that uses the app: AI.AGENTS.PROFILE when the SaaS set one (with the same
     * checks of plan, margin and bought credits), else the one of the chat.
     */
    async agentProfileFor(tier: AITier, access: TierAccess, model: string | null = null): Promise<string> {
        const own = this.ai.AGENTS.PROFILE;
        return own === "" ? this.profileFor(tier, access, model) : this.firstUsable(tier, access, [own]);
    }

    /**
     * The first profile of [names] that [access] may use now. 3.2.5, [chat]: for an answer of the chat, a model that did not
     * pass the part of the chat of its exam is skipped (AI.AGENTS.EXAM.CHAT.MODE "required").
     */
    private async firstUsable(tier: AITier, access: TierAccess, names: string[], chat: boolean = false): Promise<string> {
        if (tier === "advanced" && !access.advanced) {
            throw new AIError("model_not_in_plan", access.freeOnly
                ? "The advanced AI is for the paid plans: change the plan to use it."
                : "The plan does not include the advanced AI: change the plan to use it.");
        }
        if (names.length === 0) throw new AIError("model_not_in_plan", `The ${tier} AI is not offered (AI.TIERS.${tier} is empty).`);
        let paused = false;
        let needsPack = false;
        let unfit = false;
        for (const name of names) {
            const profile = resolveAIProfile(this.ai, name);
            const refusal = modelRefusal(this.ai, access, profile.provider, profile.model);
            needsPack ||= refusal === "packs_only";
            if (refusal !== null) continue;
            if (isModuleActive("credits") && (await getMarginService().statusOf(profile.provider, profile.model)).blocked) {
                paused = true;
                continue;
            }
            if (chat && !(await chatAllowed(profile.provider, profile.model))) {
                unfit = true;
                continue;
            }
            return name;
        }
        if (unfit && !paused) throw new AIError("model_not_fit", `No model of the ${tier} AI passed the exam of the chat: the platform has to examine another one (GET /ai/exams).`);
        if (paused) throw new AIError("model_blocked", `Every model of the ${tier} AI is paused to keep the margin: the platform has to check their prices.`);
        if (needsPack && access.agency) throw new AICreditsError(noCreditsOfAgency(access.agency).message, null, access.agency);
        if (needsPack) throw new AICreditsError(`On a free plan the ${tier} AI is paid with the credits bought in a pack, and none are left: buy a pack (GET /me/credits/packs).`);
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
            const reason = await this.blockOf(tier, access);
            answer.push({ tier, available: reason === null, reason });
        }
        return answer;
    }

    /** 3.2.2: the models of AI.TIERS a person picks from, the ones of the standard level first, in the order of the configuration. */
    async modelsFor(access: TierAccess): Promise<PickableModel[]> {
        const ids = [...new Set(AI_TIERS.flatMap(tier => this.ai.TIERS?.[tier] ?? []))];
        const credits = isModuleActive("credits") ? creditService().repository : null;
        const rates = await Promise.all(ids.map(async id => {
            const profile = resolveAIProfile(this.ai, id);
            return credits === null ? null : credits.rateFor(profile.provider, profile.model);
        }));
        const models: PickableModel[] = [];
        for (const [index, id] of ids.entries()) {
            const tier = this.tierOfModel(id) ?? "standard";
            const reason = await this.blockOf(tier, access, id);
            const [first, own] = [rates[0], rates[index]];
            models.push({ id, name: modelLabelOf(this.ai, id), tier, multiplier: first && own ? relativeCost(own, first) : null, available: reason === null, reason });
        }
        return models;
    }

    /** Why a call of [tier] (of [model], when one was picked) would find no model for [access]; null when it would. */
    private async blockOf(tier: AITier, access: TierAccess, model: string | null = null): Promise<TierBlock | null> {
        return this.profileFor(tier, access, model, true).then(() => null, (error: unknown) => {
            if (error instanceof AIError && error.code === "model_blocked") return "paused" as const;
            if (error instanceof AIError && error.code === "model_not_fit") return "not_fit" as const;
            if (error instanceof AIError && error.code === "model_not_in_plan") return "not_in_plan" as const;
            if (error instanceof AICreditsError) return "needs_pack" as const;
            throw error;
        });
    }
}

/** 3.2.5: whether a model may answer in the chat (its exam; read late, the exam imports this file). */
function chatAllowed(provider: string, model: string): Promise<boolean> {
    const { agentModelService } = require("tenshi/ai/agents/exam/AgentModels");
    return agentModelService().chatAllowed(provider, model);
}

let service: AITierService | null = null;

export function aiTierService(): AITierService {
    service ??= new AITierService();
    return service;
}

import { AICreditsError, AIError } from "tenshi/ai/AIErrors";
import { getMarginService, MarginService } from "tenshi/ai/margin/MarginService";
import type { AIToolContext } from "tenshi/ai/tools/ToolLoop";
import { AICallEstimate, AICreditBalance, AICreditHold, IAICreditMeter } from "tenshi/ai/usage/CreditMeter";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { CreditService } from "tenshi/credits/CreditService";
import { agencyNameOf, clientRefusal, creditPayerOf, noCreditsOfAgency } from "tenshi/credits/CreditPayer";
import { CreditError } from "tenshi/credits/CreditErrors";
import { creditsOf } from "tenshi/credits/CreditMath";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import ConfigManager from "tenshi/config/ConfigManager";
import { aiTierService, AITierService, BOUGHT_LOTS, modelRefusal, paidWithBoughtCredits } from "tenshi/ai/AITiers";
import { CreditCapService, creditCaps } from "tenshi/credits/CreditCaps";

/*
    The meter of the AI calls with the wallets of the database (; the module credits sets
    it with useCreditMeter when it loads). For every call to a model AIClient makes:

        reserve   the estimate (input tokens + max_tokens) at the rate of the model, held in the
                  wallet of the owner; not enough = AICreditsError (402) and the call is not made
        settle    the real tokens of the provider (the same numbers as its ai_usage row) at the rate
                  of the model that answered; the rest of the hold is freed
        release   the call failed: everything is freed

    While the module credits is off, a call without an owner (the system), or a model whose rate
    is 0, needs no credits (null: the call runs as before).

    3.1.2 "never at a loss": the estimate is the worst case (every input byte a token, the output at
    its max_tokens), so the real usage never passes the hold and the charge is never cut. A model the
    margins block (tenshi/ai/margin) is refused before anything is held: AIError "model_blocked" (503),
    also for the calls of the system, which spend the money of the platform too.

    F1, the runs of agents: settle tells the call context what was charged (context.onCredits, the
    credits of each step; 3.1.25: 0 for a call the platform pays, context.free), balanceOf answers the credits of the owner (POST /ai/runs/:id/continue
    answers 402 with them when none are left) and releaseRun frees what a run that ended still holds.

    3.1.4, what the plan of the owner may use (tenshi/ai/AITiers.ts): a free plan only the models that
    cost nothing, and only a plan with the advanced AI the models of that level. Anything else is refused
    before anything is held: AIError "model_not_in_plan" (403), whatever feature made the call.

    3.1.5, the monthly caps of the owner (tenshi/credits/CreditCaps.ts): the reservation carries the person
    who made the call, and a cap that would be passed is an AICreditsError with the cap (402, data.reason
    "credit_cap"). A call that costs 0 credits is refused only by a cap of 0.
*/
export class DatabaseCreditMeter implements IAICreditMeter {
    constructor(private readonly credits: CreditService,
                private readonly margins: Pick<MarginService, "statusOf"> = getMarginService(),
                private readonly tiers: Pick<AITierService, "accessOf"> = aiTierService(),
                private readonly caps: Pick<CreditCapService, "assertSomeCredits"> = creditCaps()) {}

    async reserve(estimate: AICallEstimate, context: AIToolContext): Promise<AICreditHold | null> {
        if (!isModuleActive("credits")) return null;
        const status = await this.margins.statusOf(estimate.provider, estimate.model);
        if (status.blocked) {
            throw new AIError("model_blocked", `The AI model ${estimate.provider}/${estimate.model} is paused to keep the margin (${status.reason}): ` +
                "the platform has to check its price or its credit rate. Nothing was sent to the model.", { provider: estimate.provider });
        }
        // 3.2.3: the platform does not buy from itself
        if (context.platform === true) return null;
        const payer = await creditPayerOf(context.userId ?? null);
        if (payer === null) return null;
        const { owner, usedBy } = payer;
        // The plan is the one of the workspace the call is of (its agency's, when it pays), and the credits the ones of the payer
        const access = await this.tiers.accessOf(usedBy ?? owner.id);
        const refusal = modelRefusal(ConfigManager.getInstance().getConfig().AI, access, estimate.provider, estimate.model);
        if (refusal === "packs_only") {
            // 3.1.14: a free plan pays a model that costs money only with the credits it bought
            if (access.agency) throw new AICreditsError(noCreditsOfAgency(access.agency).message, null, access.agency);
            throw new AICreditsError("A free plan uses this AI model only with the credits bought in a pack, and none are left: buy a pack " +
                "(GET /me/credits/packs) or use a model that costs nothing. Nothing was sent to the model.");
        }
        if (refusal !== null) {
            throw new AIError("model_not_in_plan", refusal === "free_plan"
                ? "A free plan only uses the AI models that cost nothing: change the plan to use this one. Nothing was sent to the model."
                : "This AI model is part of the advanced AI, which the plan does not include: change the plan to use it. Nothing was sent to the model.",
                { provider: estimate.provider });
        }
        const amount = creditsOf(await this.credits.repository.rateFor(estimate.provider, estimate.model), estimate);
        const asAICredits = (error: unknown): unknown => {
            // 3.1.3: an overage that could not be charged pauses the AI the same way (402); 3.1.5: a monthly cap too, saying which
            if (!(error instanceof CreditError)) return error;
            if (error.code === "cap_reached") return new AICreditsError(error.message, error.cap);
            return error.code === "insufficient_credits" || error.code === "payment_failed" ? new AICreditsError(error.message, null, error.agency) : error;
        };
        if (amount === 0 || context.free === true) {
            // Nothing is held (it costs nothing, or the platform pays it: 3.1.25), so only a cap of 0 ("no AI") refuses it.
            // A check of the rules never stops because the company has no credits: what stops is the question itself
            await this.caps.assertSomeCredits(owner, context.userId ?? null, new Date(), usedBy)
                .catch(async (error: unknown) => { throw asAICredits(usedBy === null ? error : await clientRefusal(error, owner.id)); });
            return null;
        }
        const lotSource = paidWithBoughtCredits(access, estimate.provider, estimate.model) ? BOUGHT_LOTS : null;
        const reservation = await this.credits.reserve(owner, amount, context.purpose, context.runId ?? null, context.userId ?? null, lotSource, usedBy)
            .catch((error: unknown) => { throw asAICredits(error); });
        return {
            settle: async (outcome) => {
                const used = creditsOf(await this.credits.repository.rateFor(outcome.provider, outcome.model), outcome.usage);
                if (used > amount) {
                    // The worst case is a ceiling: a provider that passed it (more output than max_tokens) is worth knowing
                    void insertLogBackend("settle", "DatabaseCreditMeter", `The call used ${used} credits and ${amount} were held ` +
                        `(${outcome.provider}/${outcome.model}): what passes the hold is charged only while there are credits`, null, "ERROR", null, null).catch(() => undefined);
                }
                const charged = await this.credits.settle(reservation.id, used, `${estimate.operation} ${outcome.provider}/${outcome.model}`,
                    outcome.usageId === null ? null : `ai_usage:${outcome.usageId}`);
                // A run adds the credits of each call to its step
                context.onCredits?.(charged);
                return charged;
            },
            release: async () => {
                await this.credits.release(reservation.id, "released");
            },
        };
    }

    /**
     * The credits of the owner of the calls of [context] (null while the module credits is off, or for the system). For a client workspace they
     * are the ones of its agency: [agency] says its name, and the numbers are never answered to the client.
     */
    async balanceOf(context: Pick<AIToolContext, "userId">): Promise<AICreditBalance | null> {
        if (!isModuleActive("credits")) return null;
        const payer = await creditPayerOf(context.userId ?? null);
        if (payer === null) return null;
        const { balance, reserved, available } = await this.credits.balanceOf(payer.owner);
        return { balance, reserved, available, agency: payer.usedBy === null ? null : await agencyNameOf(payer.owner.id) };
    }

    /** Frees the holds a run still has (its calls that never ended). */
    async releaseRun(runId: string): Promise<number> {
        return this.credits.releaseRun(runId);
    }
}

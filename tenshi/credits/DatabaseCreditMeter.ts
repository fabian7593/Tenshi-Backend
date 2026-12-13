import { AICreditsError } from "tenshi/ai/AIErrors";
import type { AIToolContext } from "tenshi/ai/tools/ToolLoop";
import { AICallEstimate, AICreditBalance, AICreditHold, IAICreditMeter } from "tenshi/ai/usage/CreditMeter";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { CreditService } from "tenshi/credits/CreditService";
import { creditOwnerOf } from "tenshi/credits/CreditOwner";
import { CreditError } from "tenshi/credits/CreditErrors";
import { creditsOf } from "tenshi/credits/CreditMath";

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

    F1, the runs of agents: settle tells the call context what was charged (context.onCredits, the
    credits of each step), balanceOf answers the credits of the owner (POST /ai/runs/:id/continue
    answers 402 with them when none are left) and releaseRun frees what a run that ended still holds.
*/
export class DatabaseCreditMeter implements IAICreditMeter {
    constructor(private readonly credits: CreditService) {}

    async reserve(estimate: AICallEstimate, context: AIToolContext): Promise<AICreditHold | null> {
        if (!isModuleActive("credits")) return null;
        const owner = creditOwnerOf(context.userId ?? null);
        if (owner === null) return null;
        const amount = creditsOf(await this.credits.repository.rateFor(estimate.provider, estimate.model), estimate);
        if (amount === 0) return null;
        const reservation = await this.credits.reserve(owner, amount, context.purpose, context.runId ?? null).catch((error: unknown) => {
            throw error instanceof CreditError && error.code === "insufficient_credits" ? new AICreditsError(error.message) : error;
        });
        return {
            settle: async (outcome) => {
                const used = creditsOf(await this.credits.repository.rateFor(outcome.provider, outcome.model), outcome.usage);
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

    /** The credits of the owner of the calls of [context] (null while the module credits is off, or for the system). */
    async balanceOf(context: Pick<AIToolContext, "userId">): Promise<AICreditBalance | null> {
        if (!isModuleActive("credits")) return null;
        const owner = creditOwnerOf(context.userId ?? null);
        if (owner === null) return null;
        const { balance, reserved, available } = await this.credits.balanceOf(owner);
        return { balance, reserved, available };
    }

    /** Frees the holds a run still has (its calls that never ended). */
    async releaseRun(runId: string): Promise<number> {
        return this.credits.releaseRun(runId);
    }
}

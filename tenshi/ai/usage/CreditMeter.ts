import { AIUsage } from "tenshi/ai/AITypes";
import type { AIToolContext } from "tenshi/ai/tools/ToolLoop";

/*
    The seam between the AI layer and the credits (module credits).

    AIClient asks the meter before EVERY call to a model (chat, stream, structured attempts, tool
    loop steps, embeddings) and tells it the result after:

        hold = await meter.reserve(estimate, context)   enough credits? they are held (else AICreditsError: no call)
        ... the call to the provider ...
        await hold.settle(outcome)                      what the call really used is charged, the rest is freed
        await hold.release()                            the call failed: everything is freed

    Without a meter (useCreditMeter(null)), or while the module credits is off, the meter answers
    null and every call runs as before, without credits. This file knows tokens, never credits:
    the module credits converts them (tenshi/credits/CreditMeter.ts).
*/

/** What a call is expected to use, before it is made. */
export interface AICallEstimate {
    operation: "chat" | "embed";
    provider: string;
    model: string;
    inputTokens: number;
    /** The most output tokens the call may produce (its max_tokens) */
    outputTokens: number;
}

/** What the call really used, told to its hold when it ends. */
export interface AICallOutcome {
    provider: string;
    model: string;
    usage: AIUsage;
    /** The id of its ai_usage row, when it was recorded */
    usageId: number | null;
}

/** The credits held for one call. */
export interface AICreditHold {
    /** Charges what the call really used; answers the credits charged (AIClient copies them to ai_usage) */
    settle(outcome: AICallOutcome): Promise<number | void>;
    release(): Promise<void>;
}

/** The credits of the owner of a call, as the runs of agents show them (the 402 of POST /ai/runs/:id/continue). */
export interface AICreditBalance {
    balance: number;
    reserved: number;
    available: number;
}

export interface IAICreditMeter {
    /**
     * Holds the credits of [estimate] (throws AICreditsError when there are not enough), or null when
     * the call needs none. The hold tells context.onCredits what each call was charged when it settles.
     */
    reserve(estimate: AICallEstimate, context: AIToolContext): Promise<AICreditHold | null>;
    /** The credits of the owner of a call of [context] now (null when its calls need no credits) */
    balanceOf?(context: Pick<AIToolContext, "userId">): Promise<AICreditBalance | null>;
    /** Frees every hold a run still has (a run that failed, paused or was closed): answers how many */
    releaseRun?(runId: string): Promise<number>;
}

let meter: IAICreditMeter | null = null;

/** The meter of every AIClient (the module credits sets it when it loads; null = no credits). */
export function useCreditMeter(custom: IAICreditMeter | null): void {
    meter = custom;
}

export function currentCreditMeter(): IAICreditMeter | null {
    return meter;
}

/**
 * Characters per token of the estimate before a call. 3 is on the safe side: English text is about
 * 4 characters per token, Spanish, code and JSON are fewer. What is charged is always the real
 * usage the provider reports; the estimate only decides how much is held while the call runs.
 */
export const ESTIMATE_CHARS_PER_TOKEN = 3;

export function estimateInputTokens(characters: number): number {
    return Math.ceil(characters / ESTIMATE_CHARS_PER_TOKEN);
}

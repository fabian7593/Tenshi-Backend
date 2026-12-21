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
    /** The agency that pays the credits of this client workspace: the numbers are the ones of the agency and never reach the client (null: its own) */
    agency?: string | null;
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

/** Tokens added for the frame of each message (its role, the separators) and of each call: generous on purpose. */
export const MESSAGE_OVERHEAD_TOKENS = 16;
export const CALL_OVERHEAD_TOKENS = 64;

/**
 * 3.1.2, the reserve of the worst case: the most input tokens [texts] can be. The tokenizers of the
 * models (byte-pair encoding, and SentencePiece with byte fallback) never make more than one token
 * of one byte of UTF-8, so the bytes are a ceiling in any language (English, Spanish, Chinese,
 * emoji...), plus the frame of each message and of the call. With the output at its max_tokens, the
 * real usage never passes what was held, and the charge is never cut in favor of the customer.
 */
export function worstCaseInputTokens(texts: string[], messages: number = texts.length): number {
    const bytes = texts.reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0);
    if (bytes === 0 && messages === 0) return 0;
    return bytes + messages * MESSAGE_OVERHEAD_TOKENS + CALL_OVERHEAD_TOKENS;
}

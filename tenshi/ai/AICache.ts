import { createHash } from "crypto";
import { NamespaceOptions } from "tenshi/cache/CacheFactory";
import { AIConfigError } from "tenshi/ai/AIErrors";
import { AIChatRequest } from "tenshi/ai/AITypes";

/*
    The cache of the answers of the AI. It is opt-in, call by call: a call that does not say
    `cache` in its context never touches it.

        await ai.chat(request, { purpose: "faq", userId, cache: { ttlSeconds: 3600, promptVersion: "faq-v3" } });

    The same input, the same model and the same promptVersion give the same answer without calling
    the model again: no tokens, no credits held or charged, no ai_usage row (the answer says
    cached: true and costs 0 tokens). Change promptVersion whenever the instructions behind the call
    change, so the old answers stop being served.

    The key says who asked: the namespace is a tenant one (multi-tenant mode: the organization of the
    request is part of every key, so one organization never gets the answer of another) and, by
    default, the user too. `share: "organization"` lets the users of one organization share the answers
    (a FAQ); without multi-tenant mode that means everybody. Only chat calls are cached (not the
    streamed ones, nor the embeddings). The answers are kept as the provider gave them: do not cache
    a call whose prompt holds data that the next user must not see (use share "user", the default).
*/

/** What a call gives to cache its answer. */
export interface AICacheOptions {
    /** Seconds the answer is kept (more than 0) */
    ttlSeconds: number;
    /** The version of the instructions behind the call: a new version never meets the answers of the old one */
    promptVersion: string;
    /** "user" (default): only the same user gets the answer; "organization": everybody of the organization */
    share?: "user" | "organization";
    /** Tags of the entry, to remove many answers at once with invalidateTag */
    tags?: string[];
}

/** How the namespace "ai" is made: tenant keys, and a stamp so a cluster forgets together. */
export const AI_CACHE_OPTIONS: NamespaceOptions = { stamp: "cache:ai", tenant: true };

/** The cache options of a call checked, or an AIConfigError that says what is wrong. */
export function checkedCacheOptions(options: AICacheOptions): AICacheOptions {
    if (!Number.isFinite(options.ttlSeconds) || options.ttlSeconds <= 0) {
        throw new AIConfigError("The AI cache needs ttlSeconds greater than 0");
    }
    if (typeof options.promptVersion !== "string" || options.promptVersion.trim() === "") {
        throw new AIConfigError("The AI cache needs a promptVersion (change it when the instructions of the call change)");
    }
    return options;
}

/** The key of a call: a hash of everything that makes the answer what it is. */
export function aiCacheKey(profile: string, provider: string, model: string, request: AIChatRequest,
                           options: AICacheOptions, userId: string | null | undefined): string {
    const identity = {
        v: 1, profile, provider, model, promptVersion: options.promptVersion,
        user: options.share === "organization" ? null : userId ?? null,
        request: {
            system: request.system ?? null, messages: request.messages, temperature: request.temperature ?? null,
            maxTokens: request.maxTokens ?? null, tools: request.tools ?? null, toolChoice: request.toolChoice ?? null,
            responseFormat: request.responseFormat ?? null,
        },
    };
    return `chat:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
}

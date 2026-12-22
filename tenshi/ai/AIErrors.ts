/*
    The errors of the AI layer. Every one has a `code`, so the routes can answer the right HTTP status
    without parsing texts, and a `message` written by Tenshi that is safe to show (it never carries a
    key nor a prompt). What the provider said goes to `detail`, which only the server log receives.
*/

import { RuleError } from "@TenshiJS/errors/RuleError";

export type AIErrorCode =
    | "config"            // the configuration is missing something (a key, a model, a known provider)
    | "unavailable"       // the provider cannot be reached (Ollama not running, DNS, connection refused)
    | "timeout"           // the provider did not answer in AI.TIMEOUT_MS
    | "rate_limited"      // the provider answered 429 (after the retries)
    | "unauthorized"      // the provider refused the key (401/403)
    | "bad_request"       // the provider refused the request (other 4xx: model name, context too long...)
    | "server_error"      // the provider failed (5xx, after the retries)
    | "invalid_response"  // the provider answered something that is not what its API documents
    | "not_supported"     // the provider cannot do it (embeddings on Anthropic...)
    | "structured_output" // the model never produced JSON that follows the schema
    | "limit"             // a bound of Tenshi was reached (input too long, too many texts...)
    | "approval_required" // a tool with side effects needs a human approval
    | "insufficient_credits" // The owner has not enough AI credits for the call (module credits)
    | "model_blocked"     // 3.1.2: the model is blocked to keep the margin (no price, no value of a credit, or below the minimum)
    | "model_not_in_plan" // 3.1.4: the plan of the owner does not include the model (the advanced AI, or a paid model on a free plan)
    | "model_not_fit"     // 3.2.5: no model of the level passed the part of the chat of its exam (AI.AGENTS.EXAM.CHAT)
    | "guardrail";        // A guardrail refused the call (a prompt injection...): nothing was sent

/** Codes worth trying again with another provider (AI.FALLBACK_PROFILE). */
export const FALLBACK_CODES: ReadonlyArray<AIErrorCode> = ["unavailable", "timeout", "rate_limited", "server_error"];

export class AIError extends RuleError<AIErrorCode> {
    /** The provider involved, when there is one */
    readonly provider: string | null;
    /** The HTTP status the provider answered, when it answered */
    readonly status: number | null;
    /** true = the same call may work if it is repeated later */
    readonly retryable: boolean;
    /** What the provider said (masked and shortened): for the server log only */
    readonly detail: string | null;
    /** How long the provider asked to wait before trying again (Retry-After), when it said it */
    readonly retryAfterMs: number | null;

    constructor(code: AIErrorCode, message: string, options: AIErrorOptions = {}) {
        super(code, message);
        this.provider = options.provider ?? null;
        this.status = options.status ?? null;
        this.retryable = options.retryable ?? false;
        this.detail = options.detail ?? null;
        this.retryAfterMs = options.retryAfterMs ?? null;
    }
}

export interface AIErrorOptions {
    provider?: string | null;
    status?: number | null;
    retryable?: boolean;
    detail?: string | null;
    retryAfterMs?: number | null;
}

/** Something is missing in the AI section of the configuration. */
export class AIConfigError extends AIError {
    constructor(message: string) {
        super("config", message);
        this.name = "AIConfigError";
    }
}

/** The provider cannot do what was asked (for example embeddings on Anthropic). */
export class AINotSupportedError extends AIError {
    constructor(provider: string, what: string) {
        super("not_supported", `The AI provider "${provider}" does not support ${what}: use a profile with another provider for it.`, { provider });
        this.name = "AINotSupportedError";
    }
}

/** The model never answered JSON that follows the schema (after every attempt). */
export class AIStructuredOutputError extends AIError {
    /** The validation problems of the last answer ("$.title: must be a string"...) */
    readonly problems: string[];
    readonly attempts: number;

    constructor(attempts: number, problems: string[], provider: string | null) {
        super("structured_output", `The model did not return valid JSON for the schema after ${attempts} attempt(s).`,
              { provider, detail: problems.slice(0, 5).join("; ") });
        this.name = "AIStructuredOutputError";
        this.problems = problems;
        this.attempts = attempts;
    }
}

/** A limit of Tenshi (input size, number of texts...). The message says which one. */
export class AILimitError extends AIError {
    constructor(message: string) {
        super("limit", message);
        this.name = "AILimitError";
    }
}

/** The call was not made because the owner has not enough AI credits (the routes answer 402). */
export class AICreditsError extends AIError {
    /**
     * 3.1.5: a monthly cap of the credits refused the call (null: there were not enough credits). The code stays
     * insufficient_credits (a run pauses the same way); the answer says data.reason "credit_cap" with the cap.
     */
    readonly cap: { cap: "wallet" | "person"; source: "wallet" | "role" | "user"; limit: number; used: number; resetsAt: Date } | null;

    /** The name of the agency that pays the credits of the client workspace the call was of (null: it is not one). */
    readonly agency: string | null;

    constructor(message: string, cap: AICreditsError["cap"] = null, agency: string | null = null) {
        super("insufficient_credits", message);
        this.cap = cap;
        this.agency = agency;
        this.name = "AICreditsError";
    }
}

/**
 * A guardrail refused the call (tenshi/ai/guardrails). [guard] is its name ("prompt_injection")
 * and [risk] the OWASP Top 10 for LLM Applications entry it defends ("LLM01"). The routes answer 422.
 */
export class AIGuardrailError extends AIError {
    constructor(readonly guard: string, readonly risk: string, message: string) {
        super("guardrail", message);
        this.name = "AIGuardrailError";
    }
}

/** true when [error] is an AIError (also across module copies, by its fields). */
export function isAIError(error: unknown): error is AIError {
    return error instanceof AIError ||
        (typeof error === "object" && error !== null && typeof (error as any).code === "string" && (error as any).name?.startsWith?.("AI"));
}

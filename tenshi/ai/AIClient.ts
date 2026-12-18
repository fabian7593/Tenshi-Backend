import { AIPriceConfig } from "tenshi/config/ConfigManager";
import { AIError, AIGuardrailError, AILimitError, AINotSupportedError, AIStructuredOutputError } from "tenshi/ai/AIErrors";
import { addUsage, AIChatRequest, AIChatResult, AIEmbedResult, AIMessage, AIUsage, AIWebSearchResult, emptyUsage, usageOf } from "tenshi/ai/AITypes";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { parseStructuredAnswer, retryInstructions, structuredInstructions } from "tenshi/ai/json/StructuredOutput";
import { IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { AITool, AIToolContext, runToolLoop, ToolLoopOptions, ToolLoopResult } from "tenshi/ai/tools/ToolLoop";
import { AIUsageEntry, costOf, IAIUsageRecorder, NoopUsageRecorder } from "tenshi/ai/usage/UsageRecorder";
import { AICallEstimate, AICallOutcome, AICreditHold, CALL_OVERHEAD_TOKENS, currentCreditMeter, MESSAGE_OVERHEAD_TOKENS, worstCaseInputTokens } from "tenshi/ai/usage/CreditMeter";
import { AICacheOptions, aiCacheKey, AI_CACHE_OPTIONS, checkedCacheOptions } from "tenshi/ai/AICache";
import { cacheNamespace } from "tenshi/cache/CacheFactory";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { guardRequest, guardResult, summarizeFindings } from "tenshi/ai/guardrails/Guardrails";
import type { GuardrailFinding } from "tenshi/ai/guardrails/GuardrailTypes";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";

/*
    The service of the AI layer: what the application calls (never a provider directly).

        const ai = getAIClient("fast");
        const answer = await ai.chat({ messages: [{ role: "user", content: "Hi" }] }, { purpose: "chat", userId });

    On top of the provider it adds, for every call:
     - token and cost accounting (one ai_usage row per model call, also for the failed ones);
     - structured output: JSON validated against a schema, with retries that tell the model what was wrong;
     - C, the cache of the answers (see AICache.ts): only for a call that asks for it with `cache` in its context;
     - the bounded tool loop (see tools/ToolLoop.ts);
     - a guard of the input size (AI.LIMITS.MAX_INPUT_CHARS), checked before anything is sent;
     - B2, the AI credits (module credits, see usage/CreditMeter.ts): before every model call its
       estimate is held (not enough = AICreditsError, the call is not made), after it the real usage
       is charged and the rest freed; a call that fails frees everything;
     - F2b, the guardrails (tenshi/ai/guardrails, AI.GUARDRAILS): the input steps before anything is
       sent (prompt injection, secrets, consumption...), the output steps on the answer (secrets, the
       system prompt repeated, links that send data out); ai_usage says what they did and which
       version of the registry of prompts the call used (context.prompt).
    It never logs prompts nor answers: only the provider, the model, the purpose and the numbers.
*/

/** A call refused by a guardrail is a security event of the audit (when the database is there). */
async function auditGuardrailBlock(error: AIGuardrailError, context: AICallContext): Promise<void> {
    if (Database.current() === null) return;
    await recordAudit({
        action: "ai.guardrail_blocked", entity: "ai_call", security: true,
        context: { actorId: context.userId ?? null, actorRole: null, ipAddress: null, requestId: null },
        changes: { guard: error.guard, risk: error.risk, purpose: context.purpose, prompt: context.prompt ?? null },
    });
}

/** Who makes a call and what for (the purpose and the user go to ai_usage). */
export type AICallContext = AIToolContext;

export interface AIClientOptions {
    /** The profile of the configuration ("default", "fast"...), recorded in ai_usage */
    profile: string;
    recorder?: IAIUsageRecorder;
    prices?: Record<string, AIPriceConfig>;
    /** Largest text of one request (system prompt and messages together). 0 = no limit */
    maxInputChars?: number;
    /** The max_tokens of the profile (the output part of the credits held before a chat call) */
    maxOutputTokens?: number;
}

export interface StructuredOptions {
    /** Attempts before giving up (default 3) */
    maxAttempts?: number;
    /** A short name of the schema (OpenAI asks for one) */
    schemaName?: string;
}

export interface StructuredResult<T> {
    value: T;
    /** The last answer of the model */
    result: AIChatResult;
    attempts: number;
    /** Tokens of every attempt */
    usage: AIUsage;
    /** 3.2.3: the AI credits of every attempt (0 when nothing was charged) */
    credits: number;
}

export class AIClient {
    private readonly recorder: IAIUsageRecorder;

    constructor(readonly provider: IAIProvider, private readonly options: AIClientOptions) {
        this.recorder = options.recorder ?? new NoopUsageRecorder();
    }

    /** The profile of this client ("default", "fast"...). */
    get profile(): string {
        return this.options.profile;
    }

    /** One chat call (its answer is kept when the context asks for it: context.cache). */
    async chat(request: AIChatRequest, context: AICallContext): Promise<AIChatResult> {
        this.assertInputSize(request, context);
        const guarded = await this.guardInput(request, context);
        if (context.cache === undefined) {
            return this.modelChat(guarded.request, context, guarded.findings);
        }
        return this.cachedChat(guarded.request, context, checkedCacheOptions(context.cache), guarded.findings);
    }

    /** The call to the model with its accounting; its answer goes through the output guardrails. */
    private modelChat(request: AIChatRequest, context: AICallContext, findings: GuardrailFinding[]): Promise<AIChatResult> {
        return this.tracked("chat", context, this.chatEstimate(request), async () => guardResult(await this.provider.chat(request), request, context, findings));
    }

    /**
     * The request after the input guardrails (tenshi/ai/guardrails). A refused call never reaches
     * the provider: its ai_usage row says "guardrail", and the refusal is a security event of the audit.
     */
    private async guardInput(request: AIChatRequest, context: AICallContext): Promise<{ request: AIChatRequest; findings: GuardrailFinding[] }> {
        try {
            return await guardRequest(request, context, this.options.maxOutputTokens ?? null);
        } catch (error) {
            if (error instanceof AIGuardrailError) {
                await this.record("chat", context, {
                    provider: this.provider.name, model: request.model || this.provider.defaultModel, usage: emptyUsage(), latencyMs: 0,
                    status: "error", errorCode: error.code, guardrails: `${error.guard}:blocked`,
                });
                await auditGuardrailBlock(error, context);
            }
            throw error;
        }
    }

    /**
     * The answer of the cache when the same question (input, model, promptVersion, user and
     * organization) was answered before; else the model answers and its answer is kept. Callers that ask
     * the same new question at the same time share one call to the model (single-flight).
     */
    private async cachedChat(request: AIChatRequest, context: AICallContext, cache: AICacheOptions, findings: GuardrailFinding[]): Promise<AIChatResult> {
        const key = aiCacheKey(this.profile, this.provider.name, request.model || this.provider.defaultModel, request, cache, context.userId);
        let answeredByCache = true;
        const result = await cacheNamespace("ai", AI_CACHE_OPTIONS).wrap(key, cache.ttlSeconds, async () => {
            answeredByCache = false;
            return this.modelChat(request, context, findings);
        }, { tags: cache.tags });
        // What the cache gives back cost nothing now: the tokens of the first call are not counted again
        return answeredByCache ? { ...result, cached: true, usage: emptyUsage(), latencyMs: 0, credits: 0 } : result;
    }

    /**
     * One chat call streamed piece by piece ([onDelta]); a provider without streaming answers in one piece.
     * 3.1.6: request.signal stops it: the answer is what was generated (finishReason "stopped", see stoppedResult).
     */
    async chatStream(request: AIChatRequest, context: AICallContext, onDelta: (text: string) => void): Promise<AIChatResult> {
        this.assertInputSize(request, context);
        const guarded = await this.guardInput(request, context);
        const estimate = this.chatEstimate(guarded.request);
        const signal = guarded.request.signal;
        // The output guardrails see the whole answer at the end (the pieces already streamed are not changed)
        return this.tracked("chat", context, estimate, async () => {
            // Stopped before it was sent: nothing reached the model, nothing is charged
            if (signal?.aborted) {
                return { text: "", toolCalls: [], finishReason: "stopped", usage: emptyUsage(), model: estimate.model, provider: this.provider.name, latencyMs: 0 };
            }
            if (this.provider.capabilities.streaming && this.provider.chatStream) {
                const streamed = await this.provider.chatStream(guarded.request, onDelta);
                return guardResult(signal?.aborted ? stoppedResult(streamed, guarded.request, estimate) : streamed, guarded.request, context, guarded.findings);
            }
            const result = guardResult(await this.provider.chat(guarded.request), guarded.request, context, guarded.findings);
            if (result.text) onDelta(result.text);
            return result;
        });
    }

    /**
     * A JSON answer that follows [schema], validated by the code. An invalid answer is sent back to
     * the model with its problems, up to [maxAttempts] attempts (then AIStructuredOutputError).
     */
    async structured<T = unknown>(request: AIChatRequest, schema: JsonSchema, context: AICallContext,
                                  options: StructuredOptions = {}): Promise<StructuredResult<T>> {
        const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
        const system = [request.system ?? "", structuredInstructions(schema)].filter(part => part !== "").join("\n\n");
        let messages: AIMessage[] = [...request.messages];
        let usage = emptyUsage();
        let credits = 0;
        let problems: string[] = [];

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const result = await this.chat({
                ...request, system, messages,
                responseFormat: { type: "json", schema, name: options.schemaName ?? "answer" },
            }, context);
            usage = addUsage(usage, result.usage);
            credits += result.credits ?? 0;

            const parsed = parseStructuredAnswer<T>(result.text, schema);
            if (parsed.ok) {
                return { value: parsed.value, result, attempts: attempt, usage, credits };
            }
            problems = parsed.problems;
            messages = [...messages, { role: "assistant", content: result.text }, { role: "user", content: retryInstructions(problems) }];
        }
        throw new AIStructuredOutputError(maxAttempts, problems, this.provider.name);
    }

    /** The bounded tool loop (see tools/ToolLoop.ts); every model call of the loop is accounted. */
    async runTools(request: AIChatRequest, tools: AITool[], context: AICallContext, options: ToolLoopOptions = {}): Promise<ToolLoopResult> {
        // 3.1.23: with onDelta each answer of the model is streamed (the chat that uses the app)
        const onDelta = options.onDelta;
        return runToolLoop(next => (onDelta ? this.chatStream(next, context, onDelta) : this.chat(next, context)), request, tools, context, options);
    }

    /**
     * 3.1.26: the search of the web of the provider itself (Claude). Its row of ai_usage has the tokens of the pages it read and
     * [usdPerSearch] for each search: the provider charges both.
     */
    async searchWeb(query: string, count: number, usdPerSearch: number, context: AICallContext): Promise<AIWebSearchResult> {
        const search = this.provider.searchWeb?.bind(this.provider);
        if (search === undefined) throw new AINotSupportedError(this.provider.name, "the search of the web");
        const estimate = this.chatEstimate({ messages: [{ role: "user", content: query }] });
        return this.tracked("chat", context, estimate, async () => {
            const answer = await search(query, count);
            return { ...answer, extraUsd: answer.searches * usdPerSearch };
        });
    }

    /** One vector per text, in the same order. */
    async embed(texts: string[], context: AICallContext): Promise<AIEmbedResult> {
        if (this.options.maxInputChars && texts.some(text => text.length > this.options.maxInputChars!)) {
            throw new AILimitError(`A text to embed is longer than ${this.options.maxInputChars} characters (AI.LIMITS.MAX_INPUT_CHARS).`);
        }
        if (texts.length === 0) {
            return { vectors: [], model: this.provider.defaultEmbeddingModel, provider: this.provider.name, usage: emptyUsage(), latencyMs: 0 };
        }
        const estimate: AICallEstimate = {
            operation: "embed", provider: this.provider.name, model: this.provider.defaultEmbeddingModel,
            inputTokens: worstCaseInputTokens(texts), outputTokens: 0,
        };
        return this.tracked("embed", context, estimate, () => this.provider.embed({ input: texts }));
    }

    //*************************************** */
    //   Accounting
    //*************************************** */

    /** The size of the whole request: AI.LIMITS.MAX_INPUT_CHARS, or the bound of the call (context.maxInputChars). */
    private assertInputSize(request: AIChatRequest, context: AICallContext): void {
        const own = context.maxInputChars !== undefined;
        const max = own ? context.maxInputChars! : (this.options.maxInputChars ?? 0);
        if (max <= 0) return;
        const size = (request.system ?? "").length + request.messages.reduce((sum, message) => sum + message.content.length, 0);
        if (size > max) {
            const bound = own ? "the window of the model" : "AI.LIMITS.MAX_INPUT_CHARS";
            throw new AILimitError(`The request has ${size} characters; the limit is ${max} (${bound}).`);
        }
    }

    /** The most a chat call may use (its text, its tools and its max_tokens: the worst case), for the credits held before it. */
    private chatEstimate(request: AIChatRequest): AICallEstimate {
        const texts = [request.system ?? "", JSON.stringify(request.messages), JSON.stringify(request.tools ?? [])];
        return {
            operation: "chat", provider: this.provider.name, model: request.model || this.provider.defaultModel,
            inputTokens: worstCaseInputTokens(texts, request.messages.length + (request.system ? 1 : 0)),
            outputTokens: request.maxTokens ?? this.options.maxOutputTokens ?? 0,
        };
    }

    /**
     * Runs a call and records its usage (ok or error). Errors are rethrown as they are. The
     * credits of [estimate] are held first (AICreditsError when there are not enough: the call is
     * not made); the real usage is charged after it, or everything is freed when it fails.
     */
    private async tracked<T extends { usage: AIUsage; model: string; provider: string; latencyMs: number; guardrails?: GuardrailFinding[]; credits?: number; extraUsd?: number }>(
        operation: "chat" | "embed", context: AICallContext, estimate: AICallEstimate, call: () => Promise<T>): Promise<T> {
        const meter = currentCreditMeter();
        const hold = meter === null ? null : await meter.reserve(estimate, context);
        const started = Date.now();
        try {
            const result = await call();
            const usageId = await this.record(operation, context, {
                provider: result.provider, model: result.model, usage: result.usage,
                latencyMs: result.latencyMs || Date.now() - started, status: "ok", errorCode: null, guardrails: summarizeFindings(result.guardrails),
            }, result.extraUsd);
            const credits = await this.closeHold(hold, { provider: result.provider, model: result.model, usage: result.usage, usageId });
            // 3.1.15: what this call was charged, so an answer can say its cost
            return credits > 0 ? { ...result, credits } : result;
        } catch (error) {
            const code = error instanceof AIError ? error.code : "error";
            debuggingMessage(`AI ${operation} failed: provider=${this.provider.name} profile=${this.profile} purpose=${context.purpose} code=${code}`);
            await this.record(operation, context, {
                provider: this.provider.name, model: operation === "embed" ? this.provider.defaultEmbeddingModel : this.provider.defaultModel,
                usage: emptyUsage(), latencyMs: Date.now() - started, status: "error", errorCode: code,
            });
            await this.closeHold(hold, null);
            throw error;
        }
    }

    /**
     * Settles the credits of a call that ended ([outcome]) or frees them (null: it failed), and
     * copies the credits charged to its ai_usage row. Like the usage, it never breaks the call: when
     * it cannot be written, the reservation is released by the job when it expires
     * (CREDITS.RESERVATION_MINUTES). Answers the credits charged (0 when none).
     */
    private async closeHold(hold: AICreditHold | null, outcome: AICallOutcome | null): Promise<number> {
        if (hold === null) return 0;
        try {
            if (outcome === null) {
                await hold.release();
                return 0;
            }
            const charged = await hold.settle(outcome);
            if (typeof charged === "number" && charged > 0 && outcome.usageId !== null) {
                await this.recorder.recordCredits?.(outcome.usageId, charged);
            }
            return typeof charged === "number" && charged > 0 ? charged : 0;
        } catch (error: any) {
            debuggingMessage(`AI credits were not settled: ${String(error?.message ?? error)}`);
            return 0;
        }
    }

    /** Records the usage of a call; answers the id of its ai_usage row (null when there is none). */
    private async record(operation: "chat" | "embed", context: AICallContext,
                         call: Pick<AIUsageEntry, "provider" | "model" | "usage" | "latencyMs" | "status" | "errorCode" | "guardrails">, extraUsd: number = 0): Promise<number | null> {
        try {
            const id = await this.recorder.record({
                userId: context.userId ?? null,
                // The organization of the request (multi-tenant); null in single mode and inside withoutTenant()
                // 3.2.3: and for a call of the platform for itself
                organizationId: context.platform === true ? null : currentOrganizationId(),
                purpose: context.purpose,
                operation,
                profile: this.profile,
                runId: context.runId ?? null,
                // 3.1.26: what the provider charges apart from the tokens (a search of the web)
                costUsd: costOf(call.model, call.usage, this.options.prices ?? {}) + extraUsd,
                // The version of the registry of prompts the call used
                promptKey: context.prompt?.key ?? null,
                promptVersion: context.prompt?.version ?? null,
                tier: context.tier ?? null,
                ...call,
            });
            return typeof id === "number" ? id : null;
        } catch (error: any) {
            // The accounting never breaks the call that is being accounted
            debuggingMessage(`AI usage recorder failed: ${String(error?.message ?? error)}`);
            return null;
        }
    }
}

/**
 * 3.1.6: the tokens of [text] the way the models count them on average: about 4 letters per token for the
 * latin letters, digits and signs, and one token per character for the rest (accents, Chinese, Japanese...).
 * Near the real count for every language; for the answers a provider stopped before it counted.
 */
export function estimateTextTokens(text: string): number {
    let ascii = 0;
    let other = 0;
    for (const char of text) {
        if (char.charCodeAt(0) < 128) ascii++;
        else other++;
    }
    return Math.ceil(ascii / 4) + other;
}

/**
 * 3.1.6: a streamed answer the person stopped. It keeps what was generated (no tool call: it was cut) and
 * charges only that: the input and the text that came. A count the provider sent wins (Anthropic and Gemini
 * send the input at the start); without it (OpenAI and Ollama send it at the end) the tokens are estimated
 * (estimateTextTokens). Never more than the hold: the output is never more than the full answer could be.
 */
export function stoppedResult(result: AIChatResult, request: AIChatRequest, estimate: AICallEstimate): AIChatResult {
    const texts = [request.system ?? "", ...request.messages.map(message => message.content ?? ""), request.tools?.length ? JSON.stringify(request.tools) : ""];
    const inputGuess = texts.reduce((sum, text) => sum + estimateTextTokens(text), 0)
        + (request.messages.length + (request.system ? 1 : 0)) * MESSAGE_OVERHEAD_TOKENS + CALL_OVERHEAD_TOKENS;
    const input = result.usage.inputTokens > 0 ? result.usage.inputTokens : Math.min(inputGuess, estimate.inputTokens);
    const generated = estimateTextTokens(result.text);
    const output = Math.max(result.usage.outputTokens, estimate.outputTokens > 0 ? Math.min(generated, estimate.outputTokens) : generated);
    return { ...result, toolCalls: [], finishReason: "stopped", usage: usageOf(input, output, undefined, result.usage.cachedInputTokens) };
}

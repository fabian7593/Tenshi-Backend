import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import type { GuardrailFinding } from "tenshi/ai/guardrails/GuardrailTypes";

/*
    The types every AI provider speaks. Each adapter (OpenAI-compatible, Ollama, Anthropic, Gemini,
    Fake) translates them to its own API and back, so the rest of the application never depends on
    one provider: changing AI.PROVIDER changes the adapter, not the code that uses it.
*/

/** Who wrote a message of a conversation. */
export type AIRole = "system" | "user" | "assistant" | "tool";

/** A tool the model asked to call, with its arguments already parsed. */
export interface AIToolCall {
    /** Id of the call (generated when the provider does not give one) */
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

/** One message of a conversation. */
export interface AIMessage {
    role: AIRole;
    content: string;
    /** Only in assistant messages: the tools the model asked to call */
    toolCalls?: AIToolCall[];
    /** Only in tool messages: the id of the call this result answers */
    toolCallId?: string;
    /** Only in tool messages: the name of the tool (Gemini and Ollama need it) */
    toolName?: string;
}

/** A tool the model may call: a name, what it does and the JSON schema of its arguments. */
export interface AIToolDefinition {
    name: string;
    description: string;
    parameters: JsonSchema;
}

/** Ask for JSON (and, when the provider supports it, JSON that follows [schema]). */
export interface AIResponseFormat {
    type: "json";
    schema?: JsonSchema;
    /** A short name of the schema (OpenAI asks for one) */
    name?: string;
}

/** A chat request, the same for every provider. */
export interface AIChatRequest {
    messages: AIMessage[];
    /** The instructions of the model (sent the way each provider expects them) */
    system?: string;
    /** Empty = the model of the profile */
    model?: string;
    temperature?: number;
    maxTokens?: number;
    tools?: AIToolDefinition[];
    toolChoice?: "auto" | "none" | "required";
    responseFormat?: AIResponseFormat;
    /**
     * 3.1.6: stops a streamed answer (the person pressed "Stop", or closed the page). The provider stops
     * reading, the answer is what was generated until then (finishReason "stopped") and only that is
     * charged: the input and the tokens generated. Never sent to the provider.
     */
    signal?: AbortSignal;
}

/** Why the model stopped: the same names for every provider ("stopped": the person stopped a streamed answer, 3.1.6). */
export type AIFinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "stopped" | "other";

/** Tokens of one call (or the sum of several). */
export interface AIUsage {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    /** The part of inputTokens read from the provider's prompt cache, when the provider reports it */
    cachedInputTokens?: number;
}

/** The answer of a chat call, normalized. */
export interface AIChatResult {
    text: string;
    toolCalls: AIToolCall[];
    finishReason: AIFinishReason;
    usage: AIUsage;
    /** The model that answered (as the provider reports it) */
    model: string;
    /** The provider that answered ("ollama", "openai", "fake"...) */
    provider: string;
    latencyMs: number;
    /** True when the answer came from the cache (AICacheOptions): no model call, no tokens, no credits */
    cached?: boolean;
    /** What the guardrails did with this call (tenshi/ai/guardrails), when they did something */
    guardrails?: GuardrailFinding[];
    /** 3.1.15: the AI credits this call was charged (module credits; 0 or missing when nothing was charged) */
    credits?: number;
}

export interface AIEmbedRequest {
    input: string[];
    /** Empty = the embedding model of the profile */
    model?: string;
}

/** One vector per input text, in the same order. */
export interface AIEmbedResult {
    vectors: number[][];
    model: string;
    provider: string;
    usage: AIUsage;
    latencyMs: number;
}

/** 3.1.26: what the search of the web of a provider brought (nothing of it is cleaned yet: it is text of other people). */
export interface AIWebSearchResult {
    results: Array<{ title: string; url: string; snippet: string }>;
    /** How many searches it made (the provider charges each one, apart from the tokens) */
    searches: number;
    model: string;
    provider: string;
    usage: AIUsage;
    latencyMs: number;
}

/** What a provider can do (the callers check it before asking). */
export interface AICapabilities {
    chat: boolean;
    tools: boolean;
    /** It can be asked for JSON output (the answer is still validated: models make mistakes) */
    jsonOutput: boolean;
    embeddings: boolean;
    streaming: boolean;
}

/** Zero tokens. */
export function emptyUsage(): AIUsage {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

/** The sum of two usages (the tool loop and the structured retries add several calls). */
export function addUsage(a: AIUsage, b: AIUsage): AIUsage {
    return {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        totalTokens: a.totalTokens + b.totalTokens,
    };
}

/**
 * A usage from the numbers a provider reports (missing numbers count 0; the total is computed when
 * absent). [cachedInputTokens] is the part of the input read from the provider's prompt cache
 * (kept only when the provider reports some: the credits charge it with its own rate).
 */
export function usageOf(inputTokens: unknown, outputTokens: unknown, totalTokens?: unknown, cachedInputTokens?: unknown): AIUsage {
    const input = nonNegativeInteger(inputTokens);
    const output = nonNegativeInteger(outputTokens);
    const total = totalTokens === undefined || totalTokens === null ? input + output : nonNegativeInteger(totalTokens);
    const cached = nonNegativeInteger(cachedInputTokens);
    return { inputTokens: input, outputTokens: output, totalTokens: total, ...(cached > 0 ? { cachedInputTokens: cached } : {}) };
}

function nonNegativeInteger(value: unknown): number {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

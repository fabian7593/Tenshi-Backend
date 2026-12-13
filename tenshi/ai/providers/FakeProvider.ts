import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult, AIFinishReason, AIToolCall, AIUsage, usageOf } from "tenshi/ai/AITypes";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { newToolCallId } from "tenshi/ai/providers/providerUtils";
import { wordsOf } from "tenshi/ai/rag/Retrieval";

/*
    A provider that never leaves the process: deterministic answers for the tests and for working
    offline (AI.PROVIDER = "fake"). Never use it for real users (the production guard refuses it).

     - Without a script it answers a fixed text built from the last user message; when JSON is asked
       with a schema, it answers the simplest object that follows the schema.
     - With a script (replies in order, or a handler function) a test decides each answer: texts,
       tool calls, finish reasons, token counts or errors.
     - Embeddings are "hashing" vectors: every word adds to one dimension, so texts that share words
       are near each other. They are deterministic and good enough to test retrieval (RAG) offline.
     - Every request is kept in `requests` / `embedRequests`, so a test can check what was sent.
*/

/** One scripted answer. */
export interface FakeReply {
    text?: string;
    toolCalls?: Array<{ name: string; arguments?: Record<string, unknown>; id?: string }>;
    finishReason?: AIFinishReason;
    usage?: Partial<AIUsage>;
    /** Thrown instead of answering (to test retries, fallbacks and error answers) */
    error?: Error;
}

/** Decides the answer of a call (null/undefined = the default answer). */
export type FakeHandler = (request: AIChatRequest, callNumber: number) => FakeReply | string | null | undefined;

export interface FakeProviderOptions {
    name?: string;
    model?: string;
    embeddingModel?: string;
    /** Dimensions of the fake embeddings (default 384) */
    dimensions?: number;
    replies?: Array<FakeReply | string>;
    handler?: FakeHandler;
    /** 3.1.6: milliseconds between the pieces of a stream that can be stopped (a test presses "Stop" in the middle) */
    streamDelayMs?: number;
}

/** Rough token count (about 4 characters per token), the same every run. */
export function estimateTokens(text: string): number {
    return text.length === 0 ? 0 : Math.ceil(text.length / 4);
}

/** 32-bit FNV-1a hash of a text (deterministic, fast, good spread). */
function fnv1a(text: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/**
 * A deterministic unit vector of [dimensions] numbers: each word adds 1 (or -1) to the dimension
 * of its hash. Texts with words in common get a small cosine distance.
 */
export function hashingEmbedding(text: string, dimensions: number): number[] {
    const vector = new Array<number>(dimensions).fill(0);
    for (const word of wordsOf(text).filter(candidate => candidate.length >= 2)) {
        const hash = fnv1a(word);
        vector[hash % dimensions] += (hash & 0x80000000) ? -1 : 1;
    }
    const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    if (length === 0) {
        // Never a zero vector: its cosine distance is undefined
        vector[0] = 1;
        return vector;
    }
    return vector.map(value => value / length);
}

/** The simplest value that follows [schema] (default, example, first enum option, minimums...). */
export function sampleFromSchema(schema: JsonSchema): unknown {
    if (schema.default !== undefined) return schema.default;
    if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
    if (schema.const !== undefined) return schema.const;
    if (schema.enum && schema.enum.length > 0) return schema.enum[0];

    const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : schema.properties ? ["object"] : ["string"];
    // A text with a pattern cannot be invented: null when the schema allows it
    if (types.includes("null") && schema.pattern) return null;
    const type = types.find(candidate => candidate !== "null") ?? "null";

    switch (type) {
        case "object":
            return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([name, property]) => [name, sampleFromSchema(property)]));
        case "array":
            return Array.from({ length: schema.minItems ?? 0 }, () => sampleFromSchema(schema.items ?? {}));
        case "number":
        case "integer":
            return schema.minimum ?? 0;
        case "boolean":
            return false;
        case "null":
            return null;
        default: {
            const text = "fake";
            const minLength = schema.minLength ?? 0;
            const padded = text.length >= minLength ? text : text.padEnd(minLength, "x");
            return schema.maxLength !== undefined ? padded.slice(0, schema.maxLength) : padded;
        }
    }
}

export class FakeProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities = { chat: true, tools: true, jsonOutput: true, embeddings: true, streaming: true };
    readonly defaultModel: string;
    readonly defaultEmbeddingModel: string;
    readonly dimensions: number;
    /** Every chat request received (copies), for the assertions of the tests */
    readonly requests: AIChatRequest[] = [];
    readonly embedRequests: AIEmbedRequest[] = [];
    private readonly queue: Array<FakeReply | string>;
    private handler: FakeHandler | null;
    private calls = 0;

    /** 3.1.6: the wait between the pieces of a stream that can be stopped (a test may change it) */
    streamDelayMs: number;

    constructor(options: FakeProviderOptions = {}) {
        this.name = options.name ?? "fake";
        this.defaultModel = options.model || "fake-chat";
        this.defaultEmbeddingModel = options.embeddingModel || "fake-hashing-embeddings";
        this.dimensions = options.dimensions ?? 384;
        this.queue = [...(options.replies ?? [])];
        this.handler = options.handler ?? null;
        this.streamDelayMs = options.streamDelayMs ?? 0;
    }

    /** Adds answers to the script (used in order, before the handler and the default answer). */
    reply(...replies: Array<FakeReply | string>): this {
        this.queue.push(...replies);
        return this;
    }

    /** Decides the answers with a function (after the scripted replies run out). */
    setHandler(handler: FakeHandler | null): this {
        this.handler = handler;
        return this;
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        this.calls++;
        this.requests.push({ ...request, messages: request.messages.map(message => ({ ...message })) });

        const scripted = this.queue.length > 0 ? this.queue.shift() : this.handler?.(request, this.calls);
        const reply: FakeReply = typeof scripted === "string" ? { text: scripted } : (scripted ?? { text: this.defaultAnswer(request) });
        if (reply.error) {
            throw reply.error;
        }

        const toolCalls: AIToolCall[] = (reply.toolCalls ?? [])
            .map(call => ({ id: call.id ?? newToolCallId(), name: call.name, arguments: call.arguments ?? {} }));
        const text = reply.text ?? "";
        const inputText = [request.system ?? "", ...request.messages.map(message => message.content)].join("\n");
        const usage = usageOf(reply.usage?.inputTokens ?? estimateTokens(inputText), reply.usage?.outputTokens ?? estimateTokens(text));
        return {
            text,
            toolCalls,
            finishReason: reply.finishReason ?? (toolCalls.length > 0 ? "tool_calls" : "stop"),
            usage,
            model: request.model || this.defaultModel,
            provider: this.name,
            latencyMs: 0,
        };
    }

    /**
     * The answer in pieces (one per word), like a real stream. 3.1.6: with request.signal it waits between
     * the pieces (streamDelayMs) and stops when the signal fires: it answers what it delivered, without
     * the count of tokens (as a real provider that sends it at the end).
     */
    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        const result = await this.chat(request);
        let delivered = "";
        for (const piece of result.text.match(/\S+\s*/g) ?? []) {
            if (request.signal?.aborted) break;
            delivered += piece;
            onDelta(piece);
            if (request.signal) await new Promise(resolve => setTimeout(resolve, this.streamDelayMs));
        }
        return request.signal?.aborted ? { ...result, text: delivered, usage: usageOf(0, 0) } : result;
    }

    async embed(request: AIEmbedRequest): Promise<AIEmbedResult> {
        this.embedRequests.push({ ...request, input: [...request.input] });
        return {
            vectors: request.input.map(text => hashingEmbedding(text, this.dimensions)),
            model: request.model || this.defaultEmbeddingModel,
            provider: this.name,
            usage: usageOf(request.input.reduce((sum, text) => sum + estimateTokens(text), 0), 0),
            latencyMs: 0,
        };
    }

    /** The answer without a script: JSON that follows the schema, or a fixed text about the last question. */
    private defaultAnswer(request: AIChatRequest): string {
        if (request.responseFormat) {
            return JSON.stringify(request.responseFormat.schema ? sampleFromSchema(request.responseFormat.schema) : {});
        }
        const lastUser = [...request.messages].reverse().find(message => message.role === "user")?.content ?? "";
        // Without source markers: an echoed "[1]" would look like a real citation to the RAG checks
        const topic = lastUser.replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
        return `Fake answer about: ${topic}`;
    }
}

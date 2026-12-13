import { AIConfigError } from "tenshi/ai/AIErrors";
import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult, AIFinishReason, AIToolCall, AIUsage, usageOf } from "tenshi/ai/AITypes";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { AIHttpClient } from "tenshi/ai/http/AIHttpClient";
import { sseData } from "tenshi/ai/http/streamLines";
import { HttpProviderOptions, IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { elapsed, finishWithTools, invalidResponse, newToolCallId, parseToolArguments } from "tenshi/ai/providers/providerUtils";

/*
    Adapter of the Gemini API (Google AI Studio):

      POST {BASE_URL}/models/{model}:generateContent      { contents, systemInstruction, generationConfig, tools }
      POST {BASE_URL}/models/{model}:batchEmbedContents   { requests: [{ model, content }] }

      POST {BASE_URL}/models/{model}:streamGenerateContent?alt=sse   the same body, answered as Server-Sent Events

    Docs: https://ai.google.dev/api/generate-content. Usage: promptTokenCount already includes the cached part
    (cachedContentTokenCount); candidatesTokenCount does NOT include the thinking tokens (thoughtsTokenCount), which are
    billed as output, so Tenshi adds them to the output tokens.

    The key travels in the x-goog-api-key header (never in the URL, where it would end up in logs).
    Differences it hides: the assistant role is "model", the system prompt is a field, the tool calls
    are functionCall parts and their results functionResponse parts, and the schemas of the tools
    accept only a subset of JSON Schema (the rest is removed before sending).
*/

const FINISH_REASONS: Record<string, AIFinishReason> = {
    STOP: "stop",
    MAX_TOKENS: "length",
    SAFETY: "content_filter",
    RECITATION: "content_filter",
    BLOCKLIST: "content_filter",
    PROHIBITED_CONTENT: "content_filter",
    SPII: "content_filter",
};

/** The JSON Schema keywords Gemini accepts in the parameters of a function. */
const GEMINI_SCHEMA_KEYS = new Set(["type", "description", "properties", "required", "enum", "items",
                                    "minItems", "maxItems", "minimum", "maximum", "nullable", "format"]);

/** A JSON schema reduced to what Gemini accepts (["string", "null"] becomes type string + nullable). */
export function toGeminiSchema(schema: JsonSchema): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
        if (!GEMINI_SCHEMA_KEYS.has(key) || value === undefined) continue;
        if (key === "properties") {
            result.properties = Object.fromEntries(Object.entries(value as Record<string, JsonSchema>)
                .map(([name, property]) => [name, toGeminiSchema(property)]));
        } else if (key === "items") {
            result.items = toGeminiSchema(value as JsonSchema);
        } else if (key === "type" && Array.isArray(value)) {
            const types = value.filter(type => type !== "null");
            result.type = types[0] ?? "string";
            if (types.length !== value.length) result.nullable = true;
        } else {
            result[key] = value;
        }
    }
    return result;
}

/** The value of a tool result for functionResponse (an object: JSON when the result is JSON). */
function toolResponse(content: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(content);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { result: parsed };
    } catch {
        return { result: content };
    }
}

/** The contents of a request in the Gemini format. */
export function toGeminiContents(request: AIChatRequest): any[] {
    const contents: any[] = [];
    for (const message of request.messages.filter(m => m.role !== "system")) {
        if (message.role === "tool") {
            const part = { functionResponse: { name: message.toolName ?? "", response: toolResponse(message.content) } };
            const previous = contents[contents.length - 1];
            if (previous && previous.role === "user" && previous.parts.every((p: any) => p.functionResponse)) {
                previous.parts.push(part);
            } else {
                contents.push({ role: "user", parts: [part] });
            }
        } else if (message.role === "assistant") {
            const parts: any[] = message.content.trim() !== "" ? [{ text: message.content }] : [];
            for (const call of message.toolCalls ?? []) {
                parts.push({ functionCall: { name: call.name, args: call.arguments } });
            }
            contents.push({ role: "model", parts: parts.length > 0 ? parts : [{ text: "" }] });
        } else {
            contents.push({ role: "user", parts: [{ text: message.content }] });
        }
    }
    return contents;
}

/** "gemini-2.0-flash" or "models/gemini-2.0-flash" → "gemini-2.0-flash". */
function bareModel(model: string): string {
    return model.replace(/^models\//, "");
}

/** The usageMetadata of Gemini as the usage of Tenshi (thinking tokens count as output, the cached prompt is kept apart). */
export function geminiUsage(metadata: any): AIUsage {
    const output = (Number(metadata?.candidatesTokenCount) > 0 ? Number(metadata.candidatesTokenCount) : 0)
        + (Number(metadata?.thoughtsTokenCount) > 0 ? Number(metadata.thoughtsTokenCount) : 0);
    return usageOf(metadata?.promptTokenCount, output, metadata?.totalTokenCount, metadata?.cachedContentTokenCount);
}

/** The text and the function calls of the parts of a candidate. */
function partsOf(candidate: any): { text: string; toolCalls: AIToolCall[] } {
    const parts: any[] = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    return {
        // A part with thought: true is the summary of the thinking, not the answer
        text: parts.filter(part => typeof part.text === "string" && part.thought !== true).map(part => part.text).join(""),
        toolCalls: parts.filter(part => part.functionCall?.name)
            .map(part => ({ id: newToolCallId(), name: String(part.functionCall.name), arguments: parseToolArguments(part.functionCall.args) })),
    };
}

export class GeminiProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities = { chat: true, tools: true, jsonOutput: true, embeddings: true, streaming: true };
    readonly defaultModel: string;
    readonly defaultEmbeddingModel: string;
    private readonly http: AIHttpClient;

    constructor(private readonly options: HttpProviderOptions) {
        if (!options.apiKey) {
            throw new AIConfigError("AI.PROVIDERS.GEMINI.API_KEY is empty: set the environment variable TENSHI_AI_GEMINI_API_KEY.");
        }
        this.name = options.name || "gemini";
        this.defaultModel = options.model;
        this.defaultEmbeddingModel = options.embeddingModel;
        this.http = new AIHttpClient({
            provider: this.name, baseUrl: options.baseUrl, timeoutMs: options.timeoutMs, maxRetries: options.maxRetries,
            retryBaseDelayMs: options.retryBaseDelayMs, maxConcurrency: options.maxConcurrency, secrets: [options.apiKey],
            fetchImpl: options.fetchImpl, sleep: options.sleep,
        });
    }

    private headers(): Record<string, string> {
        return { "x-goog-api-key": this.options.apiKey };
    }

    buildChatBody(request: AIChatRequest): Record<string, unknown> {
        const system = [request.system ?? "", ...request.messages.filter(m => m.role === "system").map(m => m.content)]
            .filter(part => part.trim() !== "").join("\n\n");
        const generationConfig: Record<string, unknown> = {
            temperature: request.temperature ?? this.options.temperature,
            maxOutputTokens: request.maxTokens ?? this.options.maxTokens,
        };
        if (request.responseFormat) {
            generationConfig.responseMimeType = "application/json";
        }
        const body: Record<string, unknown> = { contents: toGeminiContents(request), generationConfig };
        if (system) {
            body.systemInstruction = { parts: [{ text: system }] };
        }
        if (request.tools && request.tools.length > 0) {
            body.tools = [{ functionDeclarations: request.tools.map(tool => ({
                name: tool.name, description: tool.description, parameters: toGeminiSchema(tool.parameters),
            })) }];
            const mode = request.toolChoice === "required" ? "ANY" : request.toolChoice === "none" ? "NONE" : "AUTO";
            body.toolConfig = { functionCallingConfig: { mode } };
        }
        return body;
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        const started = Date.now();
        const model = bareModel(request.model || this.defaultModel);
        const data = await this.http.postJson<any>(`models/${encodeURIComponent(model)}:generateContent`, this.buildChatBody(request), this.headers());
        const usage = geminiUsage(data?.usageMetadata);
        const candidate = data?.candidates?.[0];

        if (!candidate) {
            // A prompt blocked by the safety filters has no candidates, only promptFeedback
            if (data?.promptFeedback?.blockReason) {
                return { text: "", toolCalls: [], finishReason: "content_filter", usage, model, provider: this.name, latencyMs: elapsed(started) };
            }
            throw invalidResponse(this.name, "candidates");
        }

        const { text, toolCalls } = partsOf(candidate);
        return {
            text,
            toolCalls,
            finishReason: finishWithTools(FINISH_REASONS[candidate.finishReason] ?? "other", toolCalls),
            usage,
            model: String(data.modelVersion ?? model),
            provider: this.name,
            latencyMs: elapsed(started),
        };
    }

    /** The answer piece by piece (alt=sse): each event is a piece of a generateContent answer; the usage of the last one counts. */
    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        const started = Date.now();
        const model = bareModel(request.model || this.defaultModel);
        let text = "";
        let finish: AIFinishReason = "other";
        let usage: AIUsage = usageOf(0, 0);
        let actualModel = model;
        const toolCalls: AIToolCall[] = [];

        await this.http.postStream(`models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, this.buildChatBody(request), this.headers(), (line) => {
            const data = sseData(line);
            if (data === null || data === "") return;
            let event: any;
            try {
                event = JSON.parse(data);
            } catch {
                return; // a broken event: the next ones still count
            }
            if (event.usageMetadata) usage = geminiUsage(event.usageMetadata);
            if (event.modelVersion) actualModel = String(event.modelVersion);
            if (event.promptFeedback?.blockReason) finish = "content_filter";
            const candidate = event.candidates?.[0];
            if (!candidate) return;
            const piece = partsOf(candidate);
            if (piece.text !== "") {
                text += piece.text;
                onDelta(piece.text);
            }
            toolCalls.push(...piece.toolCalls);
            if (candidate.finishReason) finish = FINISH_REASONS[candidate.finishReason] ?? "other";
        }, request.signal);
        return { text, toolCalls, finishReason: finishWithTools(finish, toolCalls), usage, model: actualModel, provider: this.name, latencyMs: elapsed(started) };
    }

    async embed(request: AIEmbedRequest): Promise<AIEmbedResult> {
        const started = Date.now();
        const model = bareModel(request.model || this.defaultEmbeddingModel);
        if (!model) {
            throw new AIConfigError("No embedding model for Gemini: set AI.EMBEDDING_MODEL or the EMBEDDING_MODEL of the profile.");
        }
        const body = { requests: request.input.map(text => ({ model: `models/${model}`, content: { parts: [{ text }] } })) };
        const data = await this.http.postJson<any>(`models/${encodeURIComponent(model)}:batchEmbedContents`, body, this.headers());
        const embeddings = data?.embeddings;
        if (!Array.isArray(embeddings) || embeddings.length !== request.input.length || embeddings.some((e: any) => !Array.isArray(e?.values))) {
            throw invalidResponse(this.name, "one embedding per input");
        }
        // Gemini does not report the tokens of the embeddings
        return { vectors: embeddings.map((e: any) => e.values.map(Number)), model, provider: this.name, usage: usageOf(0, 0), latencyMs: elapsed(started) };
    }
}

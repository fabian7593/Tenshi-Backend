import { AIConfigError } from "tenshi/ai/AIErrors";
import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult, AIFinishReason, AIToolCall, usageOf } from "tenshi/ai/AITypes";
import { AIHttpClient } from "tenshi/ai/http/AIHttpClient";
import { sseData } from "tenshi/ai/http/streamLines";
import { HttpProviderOptions, IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { contentText, elapsed, finishWithTools, invalidResponse, newToolCallId, parseToolArguments } from "tenshi/ai/providers/providerUtils";

/*
    Adapter of the OpenAI Chat Completions API, which many servers copy: OpenAI, Groq, Together,
    OpenRouter, LM Studio, vLLM and Ollama (its /v1 address). One adapter, a different BASE_URL.

      POST {BASE_URL}/chat/completions   { model, messages, temperature, max_tokens, tools, response_format }
      POST {BASE_URL}/embeddings         { model, input: [...] }

    Docs: https://developers.openai.com/api/reference/resources/chat (OpenAI recommends its Responses API for new
    projects, but Chat Completions is not deprecated and is the one every compatible server copies). Kept here:
     - max_completion_tokens replaces max_tokens on api.openai.com only;
     - the cached part of the prompt is usage.prompt_tokens_details.cached_tokens (inside prompt_tokens);
     - streaming asks stream_options.include_usage, and the last event carries the usage.
*/

const FINISH_REASONS: Record<string, AIFinishReason> = {
    stop: "stop",
    length: "length",
    tool_calls: "tool_calls",
    function_call: "tool_calls",
    content_filter: "content_filter",
};

/** Whether [baseUrl] is the API of OpenAI itself, not a server that copies it. */
export function isOfficialOpenAI(baseUrl: string): boolean {
    try {
        return new URL(baseUrl).hostname === "api.openai.com";
    } catch {
        return false;
    }
}

/** The messages of a request in the OpenAI format (the system prompt is the first message). */
export function toOpenAIMessages(request: AIChatRequest): any[] {
    const messages: any[] = [];
    if (request.system) {
        messages.push({ role: "system", content: request.system });
    }
    for (const message of request.messages) {
        if (message.role === "tool") {
            messages.push({ role: "tool", tool_call_id: message.toolCallId ?? "", content: message.content });
        } else if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
            messages.push({
                role: "assistant",
                content: message.content || null,
                tool_calls: message.toolCalls.map(call => ({
                    id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                })),
            });
        } else {
            messages.push({ role: message.role, content: message.content });
        }
    }
    return messages;
}

/** The tool calls of an OpenAI message. */
export function fromOpenAIToolCalls(toolCalls: unknown): AIToolCall[] {
    if (!Array.isArray(toolCalls)) return [];
    return toolCalls
        .filter(call => call?.function?.name)
        .map(call => ({ id: String(call.id ?? newToolCallId()), name: String(call.function.name), arguments: parseToolArguments(call.function.arguments) }));
}

export class OpenAICompatibleProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities = { chat: true, tools: true, jsonOutput: true, embeddings: true, streaming: true };
    readonly defaultModel: string;
    readonly defaultEmbeddingModel: string;
    private readonly http: AIHttpClient;

    constructor(private readonly options: HttpProviderOptions) {
        if (!options.baseUrl) {
            throw new AIConfigError(`AI.PROVIDERS.${options.name.toUpperCase()}.BASE_URL is empty (the address of the OpenAI-compatible server).`);
        }
        this.name = options.name;
        this.defaultModel = options.model;
        this.defaultEmbeddingModel = options.embeddingModel;
        this.http = new AIHttpClient({
            provider: options.name, baseUrl: options.baseUrl, timeoutMs: options.timeoutMs, maxRetries: options.maxRetries,
            retryBaseDelayMs: options.retryBaseDelayMs, maxConcurrency: options.maxConcurrency, secrets: [options.apiKey],
            fetchImpl: options.fetchImpl, sleep: options.sleep,
        });
    }

    /** The key travels only in this header (never in the body, the URL or a log). */
    private headers(): Record<string, string> {
        return this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {};
    }

    /** The JSON body of a chat request. */
    buildChatBody(request: AIChatRequest, stream: boolean = false): Record<string, unknown> {
        const body: Record<string, unknown> = {
            model: request.model || this.defaultModel,
            messages: toOpenAIMessages(request),
            temperature: request.temperature ?? this.options.temperature,
        };
        // OpenAI itself deprecated max_tokens for max_completion_tokens (o-series models refuse max_tokens); the servers that copy the API still read max_tokens
        body[isOfficialOpenAI(this.options.baseUrl) ? "max_completion_tokens" : "max_tokens"] = request.maxTokens ?? this.options.maxTokens;
        if (request.tools && request.tools.length > 0) {
            body.tools = request.tools.map(tool => ({
                type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            }));
            body.tool_choice = request.toolChoice ?? "auto";
        }
        if (request.responseFormat) {
            body.response_format = request.responseFormat.schema
                ? { type: "json_schema", json_schema: { name: request.responseFormat.name ?? "answer", schema: request.responseFormat.schema } }
                : { type: "json_object" };
        }
        if (stream) {
            body.stream = true;
            // The last event then carries the token usage
            body.stream_options = { include_usage: true };
        }
        return body;
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        const started = Date.now();
        const body = this.buildChatBody(request);
        const data = await this.http.postJson<any>("chat/completions", body, this.headers());
        const choice = data?.choices?.[0];
        if (!choice) {
            throw invalidResponse(this.name, "choices");
        }
        const toolCalls = fromOpenAIToolCalls(choice.message?.tool_calls);
        return {
            text: contentText(choice.message?.content),
            toolCalls,
            finishReason: finishWithTools(FINISH_REASONS[choice.finish_reason] ?? "other", toolCalls),
            // OpenAI reports the cached part of the prompt in prompt_tokens_details (it is part of prompt_tokens)
            usage: usageOf(data.usage?.prompt_tokens, data.usage?.completion_tokens, data.usage?.total_tokens, data.usage?.prompt_tokens_details?.cached_tokens),
            model: String(data.model ?? body.model),
            provider: this.name,
            latencyMs: elapsed(started),
        };
    }

    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        const started = Date.now();
        const body = this.buildChatBody(request, true);
        let text = "";
        let finish: AIFinishReason = "other";
        let model = String(body.model);
        let usage = usageOf(0, 0);
        // Tool calls arrive in pieces, by index: the name first, the arguments text in parts
        const partialCalls: Array<{ id: string; name: string; arguments: string }> = [];

        await this.http.postStream("chat/completions", body, this.headers(), (line) => {
            const data = sseData(line);
            if (data === null || data === "" || data === "[DONE]") return;
            let event: any;
            try {
                event = JSON.parse(data);
            } catch {
                return; // a keep-alive or a broken event: the next ones still count
            }
            if (event.model) model = String(event.model);
            if (event.usage) usage = usageOf(event.usage.prompt_tokens, event.usage.completion_tokens, event.usage.total_tokens, event.usage.prompt_tokens_details?.cached_tokens);
            const choice = event.choices?.[0];
            if (!choice) return;
            const piece = contentText(choice.delta?.content);
            if (piece) {
                text += piece;
                onDelta(piece);
            }
            for (const delta of choice.delta?.tool_calls ?? []) {
                const index = Number(delta.index ?? 0);
                partialCalls[index] = partialCalls[index] ?? { id: "", name: "", arguments: "" };
                if (delta.id) partialCalls[index].id = String(delta.id);
                if (delta.function?.name) partialCalls[index].name += String(delta.function.name);
                if (delta.function?.arguments) partialCalls[index].arguments += String(delta.function.arguments);
            }
            if (choice.finish_reason) finish = FINISH_REASONS[choice.finish_reason] ?? "other";
        }, request.signal);

        const toolCalls = partialCalls.filter(Boolean).filter(call => call.name)
            .map(call => ({ id: call.id || newToolCallId(), name: call.name, arguments: parseToolArguments(call.arguments) }));
        return { text, toolCalls, finishReason: finishWithTools(finish, toolCalls), usage, model, provider: this.name, latencyMs: elapsed(started) };
    }

    async embed(request: AIEmbedRequest): Promise<AIEmbedResult> {
        const started = Date.now();
        const model = request.model || this.defaultEmbeddingModel;
        if (!model) {
            throw new AIConfigError(`No embedding model for the provider "${this.name}": set AI.EMBEDDING_MODEL or the EMBEDDING_MODEL of the profile.`);
        }
        const data = await this.http.postJson<any>("embeddings", { model, input: request.input }, this.headers());
        const rows = Array.isArray(data?.data) ? [...data.data].sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0)) : null;
        if (!rows || rows.length !== request.input.length || rows.some(row => !Array.isArray(row?.embedding))) {
            throw invalidResponse(this.name, "one embedding per input");
        }
        return {
            vectors: rows.map(row => row.embedding.map(Number)),
            model: String(data.model ?? model),
            provider: this.name,
            usage: usageOf(data.usage?.prompt_tokens, 0, data.usage?.total_tokens),
            latencyMs: elapsed(started),
        };
    }
}

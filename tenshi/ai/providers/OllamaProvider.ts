import { AIConfigError } from "tenshi/ai/AIErrors";
import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult, AIFinishReason, AIToolCall, usageOf } from "tenshi/ai/AITypes";
import { AIHttpClient } from "tenshi/ai/http/AIHttpClient";
import { HttpProviderOptions, IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { elapsed, finishWithTools, invalidResponse, newToolCallId, parseToolArguments } from "tenshi/ai/providers/providerUtils";

/*
    Adapter of the native API of Ollama (local models, no key, no cost):

      POST {BASE_URL}/api/chat    { model, messages, stream, options: { temperature, num_predict, num_ctx }, tools, format }
      POST {BASE_URL}/api/embed   { model, input: [...] }
      GET  {BASE_URL}/api/tags    the installed models

    The native API is preferred to Ollama's /v1 (OpenAI-compatible) because it accepts a JSON schema
    in `format`, which makes small models follow the structure much more often.
*/

const UNREACHABLE_HINT = "Is Ollama running? Start it with \"ollama serve\", or change AI.PROVIDER.";

/** A model installed in Ollama (GET /api/tags). */
export interface OllamaModel {
    name: string;
    /** "completion", "tools", "embedding"... (recent Ollama versions) */
    capabilities: string[];
}

/** The messages of a request in the Ollama format (the system prompt is the first message). */
export function toOllamaMessages(request: AIChatRequest): any[] {
    const messages: any[] = [];
    if (request.system) {
        messages.push({ role: "system", content: request.system });
    }
    for (const message of request.messages) {
        if (message.role === "tool") {
            messages.push({ role: "tool", content: message.content, tool_name: message.toolName ?? "" });
        } else if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
            messages.push({
                role: "assistant",
                content: message.content,
                tool_calls: message.toolCalls.map(call => ({ function: { name: call.name, arguments: call.arguments } })),
            });
        } else {
            messages.push({ role: message.role, content: message.content });
        }
    }
    return messages;
}

/** The tool calls of an Ollama message (Ollama gives no ids: they are generated). */
export function fromOllamaToolCalls(toolCalls: unknown): AIToolCall[] {
    if (!Array.isArray(toolCalls)) return [];
    return toolCalls
        .filter(call => call?.function?.name)
        .map(call => ({ id: String(call.id ?? newToolCallId()), name: String(call.function.name), arguments: parseToolArguments(call.function.arguments) }));
}

function finishReason(doneReason: unknown): AIFinishReason {
    if (doneReason === "stop") return "stop";
    if (doneReason === "length") return "length";
    return "other";
}

/** Node gives up on a request whose answer has not begun after five minutes, whatever AI.TIMEOUT_MS says. */
const NODE_WAITS_MS = 300_000;

export class OllamaProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities = { chat: true, tools: true, jsonOutput: true, embeddings: true, streaming: true };
    readonly defaultModel: string;
    readonly defaultEmbeddingModel: string;
    private readonly http: AIHttpClient;

    constructor(private readonly options: HttpProviderOptions) {
        this.name = options.name || "ollama";
        this.defaultModel = options.model;
        this.defaultEmbeddingModel = options.embeddingModel;
        this.http = new AIHttpClient({
            provider: this.name, baseUrl: options.baseUrl, timeoutMs: options.timeoutMs, maxRetries: options.maxRetries,
            retryBaseDelayMs: options.retryBaseDelayMs, maxConcurrency: options.maxConcurrency, secrets: [options.apiKey],
            unreachableHint: UNREACHABLE_HINT, fetchImpl: options.fetchImpl, sleep: options.sleep,
        });
    }

    /** Ollama has no key; a proxy in front of it may ask for one (sent as a bearer token). */
    private headers(): Record<string, string> {
        return this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {};
    }

    /** The JSON body of a chat request. */
    buildChatBody(request: AIChatRequest, stream: boolean = false): Record<string, unknown> {
        const body: Record<string, unknown> = {
            model: request.model || this.defaultModel,
            messages: toOllamaMessages(request),
            stream,
            options: {
                temperature: request.temperature ?? this.options.temperature,
                num_predict: request.maxTokens ?? this.options.maxTokens,
                // 3.1.18: the window of the profile; without it Ollama cuts long requests to its own, without a word
                ...(this.options.contextTokens ? { num_ctx: this.options.contextTokens } : {}),
            },
        };
        if (request.tools && request.tools.length > 0 && request.toolChoice !== "none") {
            body.tools = request.tools.map(tool => ({
                type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            }));
        }
        if (request.responseFormat) {
            // A JSON schema in `format` constrains the output; "json" only asks for any JSON
            body.format = request.responseFormat.schema ?? "json";
        }
        return body;
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        // A model that runs on the processor may take longer than that to write a whole answer: read as it is written, it begins in time
        if (this.options.timeoutMs > NODE_WAITS_MS) return this.chatStream(request, () => undefined);
        const started = Date.now();
        const body = this.buildChatBody(request);
        const data = await this.http.postJson<any>("api/chat", body, this.headers());
        if (!data?.message) {
            throw invalidResponse(this.name, "message");
        }
        const toolCalls = fromOllamaToolCalls(data.message.tool_calls);
        return {
            text: String(data.message.content ?? ""),
            toolCalls,
            finishReason: finishWithTools(finishReason(data.done_reason), toolCalls),
            usage: usageOf(data.prompt_eval_count, data.eval_count),
            model: String(data.model ?? body.model),
            provider: this.name,
            latencyMs: elapsed(started),
        };
    }

    /** Ollama streams one JSON object per line; the last one has done: true and the token counts. */
    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        const started = Date.now();
        const body = this.buildChatBody(request, true);
        let text = "";
        let toolCalls: AIToolCall[] = [];
        let finish: AIFinishReason = "other";
        let usage = usageOf(0, 0);
        let model = String(body.model);

        await this.http.postStream("api/chat", body, this.headers(), (line) => {
            if (line.trim() === "") return;
            let event: any;
            try {
                event = JSON.parse(line);
            } catch {
                return;
            }
            if (event.model) model = String(event.model);
            const piece = String(event.message?.content ?? "");
            if (piece) {
                text += piece;
                onDelta(piece);
            }
            toolCalls = toolCalls.concat(fromOllamaToolCalls(event.message?.tool_calls));
            if (event.done) {
                finish = finishReason(event.done_reason);
                usage = usageOf(event.prompt_eval_count, event.eval_count);
            }
        }, request.signal);
        return { text, toolCalls, finishReason: finishWithTools(finish, toolCalls), usage, model, provider: this.name, latencyMs: elapsed(started) };
    }

    async embed(request: AIEmbedRequest): Promise<AIEmbedResult> {
        const started = Date.now();
        const model = request.model || this.defaultEmbeddingModel;
        if (!model) {
            throw new AIConfigError("No embedding model for Ollama: install one (for example \"ollama pull nomic-embed-text\") " +
                "and set AI.EMBEDDING_MODEL or the EMBEDDING_MODEL of the profile.");
        }
        const data = await this.http.postJson<any>("api/embed", { model, input: request.input }, this.headers());
        const vectors = data?.embeddings;
        if (!Array.isArray(vectors) || vectors.length !== request.input.length) {
            throw invalidResponse(this.name, "one embedding per input");
        }
        return {
            vectors: vectors.map((vector: unknown[]) => vector.map(Number)),
            model: String(data.model ?? model),
            provider: this.name,
            usage: usageOf(data.prompt_eval_count, 0),
            latencyMs: elapsed(started),
        };
    }

    /** The models installed in this Ollama (with their capabilities when Ollama reports them). */
    async listModels(): Promise<OllamaModel[]> {
        const data = await this.http.getJson<any>("api/tags", this.headers());
        return (Array.isArray(data?.models) ? data.models : []).map((model: any) => ({
            name: String(model.name ?? model.model ?? ""),
            capabilities: Array.isArray(model.capabilities) ? model.capabilities.map(String) : [],
        }));
    }
}

import { AIConfigError, AIError, AINotSupportedError } from "tenshi/ai/AIErrors";
import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedResult, AIFinishReason, AIMessage, AIToolCall, AIUsage, AIWebSearchResult, usageOf } from "tenshi/ai/AITypes";
import { AIHttpClient } from "tenshi/ai/http/AIHttpClient";
import { sseData } from "tenshi/ai/http/streamLines";
import { readSearch, searchBody } from "tenshi/ai/providers/AnthropicSearch";
import { HttpProviderOptions, IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { elapsed, finishWithTools, invalidResponse, parseToolArguments } from "tenshi/ai/providers/providerUtils";

/*
    Adapter of the Anthropic Messages API (https://platform.claude.com/docs/en/api/messages):

      POST {BASE_URL}/v1/messages   headers x-api-key, anthropic-version
                                    { model, max_tokens, system, messages, temperature, tools, tool_choice, stream }

    Differences it hides from the rest of Tenshi:
     - the system prompt is a field, not a message;
     - the tool calls are "tool_use" blocks of the assistant, and their results are "tool_result"
       blocks of a user message (several results of one turn go together in one user message);
     - max_tokens is required;
     - the newest models (Claude 4.7 and later, the whole 5.x generation) answer 400 when temperature,
       top_p or top_k are sent, so the temperature is only sent to older models (see acceptsSampling);
     - input_tokens does NOT include the prompt cache: cache_read_input_tokens and cache_creation_input_tokens
       are separate counters. They are added to the input of Tenshi, and the cache reads are also reported
       on their own (cachedInputTokens), because they are charged with their own rate;
     - streaming is Server-Sent Events (message_start, content_block_*, message_delta, message_stop);
     - there is no embeddings API (use another profile for embeddings).

    3.1.26, searchWeb: its own search of the web (the server tool web_search, AnthropicSearch.ts), which runs at Anthropic.
*/

export const ANTHROPIC_VERSION = "2023-06-01";

const FINISH_REASONS: Record<string, AIFinishReason> = {
    end_turn: "stop",
    stop_sequence: "stop",
    max_tokens: "length",
    tool_use: "tool_calls",
    refusal: "content_filter",
};

/**
 * Whether [model] accepts temperature / top_p / top_k. Claude Opus 4.7 and later, and every model of the 5.x
 * generation (opus, sonnet, haiku, fable, mythos), answer 400 when they are sent. Older models accept them.
 */
export function acceptsSampling(model: string): boolean {
    return !/^claude-(?:opus-4-(?:[7-9]|\d{2,})|(?:opus|sonnet|haiku|fable|mythos)-(?:[5-9]|\d{2,}))(?:-|$)/.test(model);
}

/** The usage block of Anthropic as the usage of Tenshi: the cached and cache-writing tokens count as input. */
export function anthropicUsage(usage: any, outputTokens?: unknown): AIUsage {
    const read = Number(usage?.cache_read_input_tokens) > 0 ? Number(usage.cache_read_input_tokens) : 0;
    const written = Number(usage?.cache_creation_input_tokens) > 0 ? Number(usage.cache_creation_input_tokens) : 0;
    const input = (Number(usage?.input_tokens) > 0 ? Number(usage.input_tokens) : 0) + read + written;
    return usageOf(input, outputTokens ?? usage?.output_tokens, undefined, read);
}

/** The system prompt and the messages of a request in the Anthropic format. */
export function toAnthropicMessages(request: AIChatRequest): { system: string; messages: any[] } {
    // System messages inside the list join the system prompt (Anthropic only has the field)
    const systemParts = [request.system ?? "", ...request.messages.filter(m => m.role === "system").map(m => m.content)]
        .filter(part => part.trim() !== "");
    const messages: any[] = [];

    for (const message of request.messages.filter(m => m.role !== "system")) {
        if (message.role === "tool") {
            const block = { type: "tool_result", tool_use_id: message.toolCallId ?? "", content: message.content };
            const previous = messages[messages.length - 1];
            // The results of one turn go in the same user message
            if (previous && previous.role === "user" && Array.isArray(previous.content) && previous.content.every((b: any) => b.type === "tool_result")) {
                previous.content.push(block);
            } else {
                messages.push({ role: "user", content: [block] });
            }
        } else if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
            messages.push({ role: "assistant", content: assistantBlocks(message) });
        } else {
            messages.push({ role: message.role, content: message.content });
        }
    }
    return { system: systemParts.join("\n\n"), messages };
}

function assistantBlocks(message: AIMessage): any[] {
    const blocks: any[] = [];
    if (message.content.trim() !== "") {
        blocks.push({ type: "text", text: message.content });
    }
    for (const call of message.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
    }
    return blocks;
}

function toolChoice(choice: AIChatRequest["toolChoice"]): Record<string, string> {
    if (choice === "required") return { type: "any" };
    if (choice === "none") return { type: "none" };
    return { type: "auto" };
}

/** A tool_use block while its arguments arrive in pieces. */
interface PartialToolUse {
    id: string;
    name: string;
    json: string;
}

export class AnthropicProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities = { chat: true, tools: true, jsonOutput: false, embeddings: false, streaming: true };
    readonly defaultModel: string;
    readonly defaultEmbeddingModel = "";
    private readonly http: AIHttpClient;

    constructor(private readonly options: HttpProviderOptions) {
        if (!options.apiKey) {
            throw new AIConfigError("AI.PROVIDERS.ANTHROPIC.API_KEY is empty: set the environment variable TENSHI_AI_ANTHROPIC_API_KEY.");
        }
        this.name = options.name || "anthropic";
        this.defaultModel = options.model;
        this.http = new AIHttpClient({
            provider: this.name, baseUrl: options.baseUrl, timeoutMs: options.timeoutMs, maxRetries: options.maxRetries,
            retryBaseDelayMs: options.retryBaseDelayMs, maxConcurrency: options.maxConcurrency, secrets: [options.apiKey],
            fetchImpl: options.fetchImpl, sleep: options.sleep,
        });
    }

    private headers(): Record<string, string> {
        return { "x-api-key": this.options.apiKey, "anthropic-version": ANTHROPIC_VERSION };
    }

    buildChatBody(request: AIChatRequest, stream: boolean = false): Record<string, unknown> {
        const { system, messages } = toAnthropicMessages(request);
        const model = request.model || this.defaultModel;
        const body: Record<string, unknown> = { model, max_tokens: request.maxTokens ?? this.options.maxTokens, messages };
        // The newest models refuse sampling parameters (400): the temperature of the profile is not sent to them
        if (acceptsSampling(model)) {
            body.temperature = request.temperature ?? this.options.temperature;
        }
        if (stream) {
            body.stream = true;
        }
        if (system) {
            body.system = system;
        }
        if (request.tools && request.tools.length > 0) {
            body.tools = request.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
            body.tool_choice = toolChoice(request.toolChoice);
        }
        return body;
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        const started = Date.now();
        const body = this.buildChatBody(request);
        const data = await this.http.postJson<any>("v1/messages", body, this.headers());
        if (!Array.isArray(data?.content)) {
            throw invalidResponse(this.name, "content");
        }
        const text = data.content.filter((block: any) => block?.type === "text").map((block: any) => String(block.text ?? "")).join("");
        const toolCalls: AIToolCall[] = data.content
            .filter((block: any) => block?.type === "tool_use" && block.name)
            .map((block: any) => ({ id: String(block.id), name: String(block.name), arguments: parseToolArguments(block.input) }));
        return {
            text,
            toolCalls,
            finishReason: finishWithTools(FINISH_REASONS[data.stop_reason] ?? "other", toolCalls),
            usage: anthropicUsage(data.usage),
            model: String(data.model ?? body.model),
            provider: this.name,
            latencyMs: elapsed(started),
        };
    }

    /** 3.1.26: the search of the web of Claude: one search, and the pages with the facts that answer [query]. */
    async searchWeb(query: string, count: number): Promise<AIWebSearchResult> {
        const started = Date.now();
        const data: any = await this.http.postJson("v1/messages", searchBody(this.options.model, query, count, acceptsSampling(this.options.model)), this.headers());
        if (!Array.isArray(data?.content)) throw invalidResponse(this.name, "it has no content");
        return {
            ...readSearch(data, this.name), usage: anthropicUsage(data.usage), model: String(data.model ?? this.options.model),
            provider: this.name, latencyMs: elapsed(started),
        };
    }

    /** The answer piece by piece (Server-Sent Events): text deltas go to [onDelta]; the result is the whole message. */
    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        const started = Date.now();
        const body = this.buildChatBody(request, true);
        let text = "";
        let model = String(body.model);
        let finish: AIFinishReason = "other";
        let usage: any = {};
        let outputTokens: unknown = 0;
        // A tool call is a content block: its id and name first, its arguments as pieces of JSON text
        const blocks: Array<PartialToolUse | undefined> = [];

        await this.http.postStream("v1/messages", body, this.headers(), (line) => {
            const data = sseData(line);
            if (data === null || data === "") return;
            let event: any;
            try {
                event = JSON.parse(data);
            } catch {
                return; // a broken event: the next ones still count
            }
            if (event.type === "message_start") {
                usage = event.message?.usage ?? {};
                outputTokens = usage.output_tokens;
                if (event.message?.model) model = String(event.message.model);
            } else if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
                blocks[Number(event.index)] = { id: String(event.content_block.id), name: String(event.content_block.name), json: "" };
            } else if (event.type === "content_block_delta") {
                const delta = event.delta ?? {};
                const block = blocks[Number(event.index)];
                if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text !== "") {
                    text += delta.text;
                    onDelta(delta.text);
                } else if (delta.type === "input_json_delta" && block) {
                    block.json += String(delta.partial_json ?? "");
                }
            } else if (event.type === "message_delta") {
                if (event.delta?.stop_reason) finish = FINISH_REASONS[event.delta.stop_reason] ?? "other";
                if (event.usage?.output_tokens !== undefined) outputTokens = event.usage.output_tokens;
            } else if (event.type === "error") {
                // Only the type of the error: never its message (it may repeat part of the request)
                throw new AIError("invalid_response", `The AI provider "${this.name}" ended the stream with an error (${String(event.error?.type ?? "unknown").slice(0, 60)}).`, { provider: this.name });
            }
        }, request.signal);

        const toolCalls: AIToolCall[] = blocks.filter((block): block is PartialToolUse => !!block && block.name !== "")
            .map(block => ({ id: block.id, name: block.name, arguments: parseToolArguments(block.json) }));
        return { text, toolCalls, finishReason: finishWithTools(finish, toolCalls), usage: anthropicUsage(usage, outputTokens), model, provider: this.name, latencyMs: elapsed(started) };
    }

    async embed(): Promise<AIEmbedResult> {
        throw new AINotSupportedError(this.name, "embeddings");
    }
}

import { AIError, FALLBACK_CODES } from "tenshi/ai/AIErrors";
import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult } from "tenshi/ai/AITypes";
import { IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    A provider made of two: the primary answers, and when it is down (unreachable, timeout, 429 or
    5xx after its retries) the fallback answers instead (AI.FALLBACK_PROFILE).

    Example: a local Ollama first and a cloud model when the machine is off; or a cheap model first
    and a second provider when the first one is limiting the requests. Errors that the fallback would
    repeat (a bad request, a wrong key, an invalid schema) are not retried with it.
    The result says which provider answered (provider and model), and so does ai_usage.
*/
export class FallbackProvider implements IAIProvider {
    readonly name: string;
    readonly capabilities: AICapabilities;
    readonly defaultModel: string;
    readonly defaultEmbeddingModel: string;
    /** 3.1.26: the search of the web of the primary, when it has one (the other provider may not) */
    readonly searchWeb?: IAIProvider["searchWeb"];

    constructor(private readonly primary: IAIProvider, private readonly fallback: IAIProvider) {
        this.name = primary.name;
        this.defaultModel = primary.defaultModel;
        this.defaultEmbeddingModel = primary.defaultEmbeddingModel;
        this.searchWeb = primary.searchWeb?.bind(primary);
        // Streaming only when both can (the fallback must be able to take over)
        this.capabilities = { ...primary.capabilities, streaming: primary.capabilities.streaming && fallback.capabilities.streaming };
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        return this.withFallback(() => this.primary.chat(request), () => this.fallback.chat(this.withoutModel(request)));
    }

    async embed(request: AIEmbedRequest): Promise<AIEmbedResult> {
        // The embeddings of two models are not comparable: never mix them in one index
        return this.primary.embed(request);
    }

    async chatStream(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult> {
        if (!this.primary.chatStream || !this.fallback.chatStream) {
            return this.chat(request);
        }
        return this.withFallback(() => this.primary.chatStream!(request, onDelta),
                                 () => this.fallback.chatStream!(this.withoutModel(request), onDelta));
    }

    /** The model named in a request belongs to the primary provider: the fallback uses its own. */
    private withoutModel(request: AIChatRequest): AIChatRequest {
        return { ...request, model: undefined };
    }

    private async withFallback<T>(primaryCall: () => Promise<T>, fallbackCall: () => Promise<T>): Promise<T> {
        try {
            return await primaryCall();
        } catch (error) {
            if (!(error instanceof AIError) || !FALLBACK_CODES.includes(error.code)) {
                throw error;
            }
            debuggingMessage(`AI: ${this.primary.name} failed (${error.code}), using the fallback provider ${this.fallback.name}`);
            return fallbackCall();
        }
    }
}

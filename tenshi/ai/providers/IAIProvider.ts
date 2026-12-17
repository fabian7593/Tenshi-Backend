import { AICapabilities, AIChatRequest, AIChatResult, AIEmbedRequest, AIEmbedResult, AIWebSearchResult } from "tenshi/ai/AITypes";
import { FetchLike } from "tenshi/ai/http/AIHttpClient";

/*
    The interface of every AI provider: the same idea as IDatabaseAdapter for the databases.

        IAIProvider  ←  OpenAICompatibleProvider (OpenAI, Groq, Together, LM Studio, vLLM, Ollama /v1)
                     ←  OllamaProvider            (native /api/chat and /api/embed)
                     ←  AnthropicProvider         (Messages API)
                     ←  GeminiProvider            (generateContent)
                     ←  FakeProvider              (deterministic, for tests and offline development)

    AIProviderFactory picks the adapter from the configuration (AI.PROVIDER and AI.PROFILES).
    The adapters only translate requests and answers; timeouts, retries and the concurrency limit
    live in AIHttpClient, and the usage accounting in AIClient.
*/
export interface IAIProvider {
    /** "ollama", "openai", "groq", "anthropic", "gemini", "fake"... */
    readonly name: string;
    readonly capabilities: AICapabilities;
    /** The model used when a request does not name one */
    readonly defaultModel: string;
    /** The embedding model used when a request does not name one ("" = none configured) */
    readonly defaultEmbeddingModel: string;

    chat(request: AIChatRequest): Promise<AIChatResult>;
    embed(request: AIEmbedRequest): Promise<AIEmbedResult>;
    /** Optional: the answer piece by piece in [onDelta], and the whole result at the end. */
    chatStream?(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult>;
    /** Optional (3.1.26): the search of the web of the provider itself: at most [count] pages about [query]. */
    searchWeb?(query: string, count: number): Promise<AIWebSearchResult>;
}

/** What every HTTP adapter receives from the factory (one resolved profile). */
export interface HttpProviderOptions {
    /** Name shown in results and errors ("openai", "groq", "lmstudio"...) */
    name: string;
    baseUrl: string;
    /** "" for providers without keys (Ollama, LM Studio, vLLM) */
    apiKey: string;
    model: string;
    embeddingModel: string;
    temperature: number;
    maxTokens: number;
    /** 3.1.18: the context window of the model (Ollama: num_ctx); absent = what the server uses */
    contextTokens?: number;
    timeoutMs: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    maxConcurrency: number;
    /** Tests: a fetch double and a sleep that does not wait */
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
}

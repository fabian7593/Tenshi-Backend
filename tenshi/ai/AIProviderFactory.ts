import ConfigManager, { AIConfig } from "tenshi/config/ConfigManager";
import { AIConfigError } from "tenshi/ai/AIErrors";
import { DEFAULT_PROFILE, KEYLESS_PROVIDERS, NATIVE_PROVIDERS, OPENAI_COMPATIBLE_PROVIDERS, ResolvedAIProfile,
         resolveAIProfile, supportedProviders } from "tenshi/ai/AIConfig";
import { FetchLike } from "tenshi/ai/http/AIHttpClient";
import { HttpProviderOptions, IAIProvider } from "tenshi/ai/providers/IAIProvider";
import { OpenAICompatibleProvider } from "tenshi/ai/providers/OpenAICompatibleProvider";
import { OllamaProvider } from "tenshi/ai/providers/OllamaProvider";
import { AnthropicProvider } from "tenshi/ai/providers/AnthropicProvider";
import { GeminiProvider } from "tenshi/ai/providers/GeminiProvider";
import { FakeProvider } from "tenshi/ai/providers/FakeProvider";
import { FallbackProvider } from "tenshi/ai/providers/FallbackProvider";

/*
    Picks the adapter of a profile, like DBPersistanceFactory picks the database adapter:

        AIProviderFactory.forProfile("fast")  →  resolveAIProfile(AI, "fast")  →  new OllamaProvider(...)

    The providers are created once per profile and reused (they keep no state between calls).
    useProvider() replaces one (a test double, or an adapter of the application's own).
*/

/** Extra pieces for the HTTP adapters (tests pass a fetch double and a sleep that does not wait). */
export interface ProviderDependencies {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
}

/** Name used by useProvider() to replace every profile at once. */
export const EVERY_PROFILE = "*";

export class AIProviderFactory {
    private static readonly cache = new Map<string, IAIProvider>();
    private static readonly overrides = new Map<string, IAIProvider>();

    /** The adapter of one resolved profile. Throws AIConfigError when the profile cannot work. */
    static create(profile: ResolvedAIProfile, ai: AIConfig, dependencies: ProviderDependencies = {}): IAIProvider {
        if (!supportedProviders().includes(profile.provider)) {
            throw new AIConfigError(`AI provider "${profile.provider}" (profile "${profile.name}") is not supported. ` +
                                    `Use one of: ${supportedProviders().join(", ")}.`);
        }
        if (profile.provider === "fake") {
            return new FakeProvider({ model: profile.model || undefined, embeddingModel: profile.embeddingModel || undefined,
                                      dimensions: ConfigManager.getInstance().getConfig().VECTOR.DIMENSIONS });
        }
        if (!KEYLESS_PROVIDERS.has(profile.provider) && profile.apiKey === "") {
            throw new AIConfigError(`AI.PROVIDERS.${profile.provider.toUpperCase()}.API_KEY is empty (profile "${profile.name}"): ` +
                                    `set the environment variable TENSHI_AI_${profile.provider.toUpperCase()}_API_KEY.`);
        }

        const options: HttpProviderOptions = {
            name: profile.provider,
            baseUrl: profile.baseUrl,
            apiKey: profile.apiKey,
            model: profile.model,
            embeddingModel: profile.embeddingModel,
            temperature: profile.temperature,
            maxTokens: profile.maxTokens,
            contextTokens: profile.contextTokens,
            timeoutMs: ai.TIMEOUT_MS,
            maxRetries: ai.MAX_RETRIES,
            retryBaseDelayMs: ai.RETRY_BASE_DELAY_MS,
            maxConcurrency: ai.MAX_CONCURRENCY,
            fetchImpl: dependencies.fetchImpl,
            sleep: dependencies.sleep,
        };

        if (profile.provider in OPENAI_COMPATIBLE_PROVIDERS) return new OpenAICompatibleProvider(options);
        switch (profile.provider as keyof typeof NATIVE_PROVIDERS) {
            case "ollama": return new OllamaProvider(options);
            case "anthropic": return new AnthropicProvider(options);
            case "gemini": return new GeminiProvider(options);
            default: throw new AIConfigError(`AI provider "${profile.provider}" has no adapter.`);
        }
    }

    /**
     * The provider of a profile of the configuration (created on first use). With AI.FALLBACK_PROFILE
     * it is wrapped in a FallbackProvider (except for the fallback profile itself).
     */
    static forProfile(profileName: string = DEFAULT_PROFILE): IAIProvider {
        const name = profileName || DEFAULT_PROFILE;
        const override = AIProviderFactory.overrides.get(name) ?? AIProviderFactory.overrides.get(EVERY_PROFILE);
        if (override) {
            return override;
        }
        const cached = AIProviderFactory.cache.get(name);
        if (cached) {
            return cached;
        }

        const ai = ConfigManager.getInstance().getConfig().AI;
        let provider = AIProviderFactory.create(resolveAIProfile(ai, name), ai);
        const fallbackName = ai.FALLBACK_PROFILE;
        if (fallbackName && fallbackName !== name) {
            provider = new FallbackProvider(provider, AIProviderFactory.create(resolveAIProfile(ai, fallbackName), ai));
        }
        AIProviderFactory.cache.set(name, provider);
        return provider;
    }

    /**
     * Uses [provider] for [profileName] ("*" = every profile) from now on: a test double, or an
     * adapter of the application's own. null removes the replacement.
     */
    static useProvider(provider: IAIProvider | null, profileName: string = EVERY_PROFILE): void {
        if (provider === null) {
            AIProviderFactory.overrides.delete(profileName);
        } else {
            AIProviderFactory.overrides.set(profileName, provider);
        }
    }

    /**
     * Forgets the created providers but keeps the replacements of useProvider(): called when the
     * configuration changes while the server runs (the next call builds them with the new values).
     */
    static clearCache(): void {
        AIProviderFactory.cache.clear();
    }

    /** Forgets the created providers and the replacements (the configuration is read again). */
    static reset(): void {
        AIProviderFactory.cache.clear();
        AIProviderFactory.overrides.clear();
    }
}

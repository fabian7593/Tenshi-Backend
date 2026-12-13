import { AIConfig, AIProviderConnectionConfig, AI_USAGE_VISIBILITIES } from "tenshi/config/ConfigManager";

/*
    How a profile of the configuration becomes the settings of one provider.

      AI.PROVIDER / MODEL / EMBEDDING_MODEL / TEMPERATURE / MAX_TOKENS   the default profile
      AI.PROFILES.<name>                                                 overrides of a named profile
      AI.PROVIDERS.<PROVIDER>.BASE_URL / API_KEY                         where each provider lives

    A profile without PROVIDER uses AI.PROVIDER, so the tests can switch every profile to the fake
    provider with one variable (TENSHI__AI__PROVIDER=fake). A profile that does not exist is the
    default profile (an agent written for "smart" still works with a configuration without it).
*/

/** The OpenAI-compatible servers Tenshi knows, with their usual address (BASE_URL overrides it). */
export const OPENAI_COMPATIBLE_PROVIDERS: Readonly<Record<string, string>> = Object.freeze({
    openai: "https://api.openai.com/v1",
    groq: "https://api.groq.com/openai/v1",
    together: "https://api.together.xyz/v1",
    openrouter: "https://openrouter.ai/api/v1",
    lmstudio: "http://127.0.0.1:1234/v1",
    vllm: "http://127.0.0.1:8000/v1",
    openai_compatible: "",
});

/** The providers with their own adapter, with their usual address. */
export const NATIVE_PROVIDERS: Readonly<Record<string, string>> = Object.freeze({
    ollama: "http://127.0.0.1:11434",
    anthropic: "https://api.anthropic.com",
    gemini: "https://generativelanguage.googleapis.com/v1beta",
    fake: "",
});

/** Providers that run on your machine or your network: no API key needed. */
export const KEYLESS_PROVIDERS: ReadonlySet<string> = new Set(["ollama", "lmstudio", "vllm", "openai_compatible", "fake"]);

/** Every provider name AI.PROVIDER accepts. */
export function supportedProviders(): string[] {
    return [...Object.keys(NATIVE_PROVIDERS), ...Object.keys(OPENAI_COMPATIBLE_PROVIDERS)];
}

/** The default profile is called "default". */
export const DEFAULT_PROFILE = "default";

/** Everything needed to build the provider of one profile. */
export interface ResolvedAIProfile {
    /** Name of the profile ("default", "fast"...) */
    name: string;
    /** Whether the profile exists in AI.PROFILES (false = the default profile was used instead) */
    configured: boolean;
    provider: string;
    model: string;
    embeddingModel: string;
    temperature: number;
    maxTokens: number;
    baseUrl: string;
    apiKey: string;
}

/** AI.PROVIDERS.<NAME> by provider name, without caring about capitals (OPENAI, openai...). */
export function providerConnection(ai: AIConfig, provider: string): AIProviderConnectionConfig {
    const key = Object.keys(ai.PROVIDERS ?? {}).find(name => name.toLowerCase() === provider.toLowerCase());
    return key ? (ai.PROVIDERS[key] ?? {}) : {};
}

/** The usual address of a provider ("" when it has none: openai_compatible, fake). */
export function defaultBaseUrl(provider: string): string {
    return OPENAI_COMPATIBLE_PROVIDERS[provider] ?? NATIVE_PROVIDERS[provider] ?? "";
}

/** The settings of the profile [profileName] (empty = the default profile). */
export function resolveAIProfile(ai: AIConfig, profileName: string = DEFAULT_PROFILE): ResolvedAIProfile {
    const name = profileName || DEFAULT_PROFILE;
    const profile = name === DEFAULT_PROFILE ? undefined : ai.PROFILES?.[name];
    const provider = String(profile?.PROVIDER ?? ai.PROVIDER).trim().toLowerCase();
    // A profile with its own provider does not inherit the models of another provider
    const ownProvider = profile?.PROVIDER !== undefined && provider !== ai.PROVIDER;
    const connection = providerConnection(ai, provider);
    const temperature = Number(profile?.TEMPERATURE ?? ai.TEMPERATURE);
    const maxTokens = Number(profile?.MAX_TOKENS ?? ai.MAX_TOKENS);

    return {
        name,
        configured: name === DEFAULT_PROFILE || profile !== undefined,
        provider,
        model: String(profile?.MODEL ?? (ownProvider ? "" : ai.MODEL)),
        embeddingModel: String(profile?.EMBEDDING_MODEL ?? (ownProvider ? "" : ai.EMBEDDING_MODEL)),
        temperature: Number.isFinite(temperature) && temperature >= 0 ? temperature : 0.2,
        maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 1024,
        baseUrl: String(connection.BASE_URL ?? "").trim() || defaultBaseUrl(provider),
        apiKey: String(connection.API_KEY ?? ""),
    };
}

/**
 * The problems of a profile that would make every call fail (unknown provider, missing key or
 * address). Key names only, never values: printed as a startup warning.
 */
export function profileProblems(profile: ResolvedAIProfile): string[] {
    const problems: string[] = [];
    if (!supportedProviders().includes(profile.provider)) {
        problems.push(`the provider "${profile.provider}" of the profile "${profile.name}" is not supported (use one of: ${supportedProviders().join(", ")})`);
        return problems;
    }
    if (!KEYLESS_PROVIDERS.has(profile.provider) && profile.apiKey === "") {
        problems.push(`the profile "${profile.name}" uses ${profile.provider} but AI.PROVIDERS.${profile.provider.toUpperCase()}.API_KEY is empty ` +
                      `(set TENSHI_AI_${profile.provider.toUpperCase()}_API_KEY)`);
    }
    if (profile.provider !== "fake" && profile.baseUrl === "") {
        problems.push(`the profile "${profile.name}" uses ${profile.provider} but AI.PROVIDERS.${profile.provider.toUpperCase()}.BASE_URL is empty`);
    }
    if (profile.provider !== "fake" && profile.model === "" && profile.embeddingModel === "") {
        problems.push(`the profile "${profile.name}" has no MODEL nor EMBEDDING_MODEL`);
    }
    return problems;
}

/**
 * What makes the AI section impossible (the module ai is on): every choice of the section must be one
 * of its values. A typo stops the server with this message instead of silently using another value.
 */
export function aiConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    if (!(AI_USAGE_VISIBILITIES as readonly string[]).includes(ai.USAGE.CUSTOMERS_SEE)) {
        problems.push(`AI.USAGE.CUSTOMERS_SEE must be one of ${AI_USAGE_VISIBILITIES.join(", ")} (it is "${ai.USAGE.CUSTOMERS_SEE}")`);
    }
    return problems;
}

import { AIConfig, AIProviderConnectionConfig, AI_APP_LEVELS, AI_CHAT_PICKERS, AI_EXAM_AUTO, AI_EXAM_MODES, AI_KNOWLEDGE_MODES, AI_MEMORY_MODES, AI_RULES_HARMFUL, AI_USAGE_VISIBILITIES, AI_WEB_PROVIDERS } from "tenshi/config/ConfigManager";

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
    /** 3.1.18: the context window of its model, in tokens */
    contextTokens: number;
    baseUrl: string;
    apiKey: string;
}

/** AI.PROVIDERS.<NAME> by provider name, without caring about capitals (OPENAI, openai...). */
export function providerConnection(ai: AIConfig, provider: string): AIProviderConnectionConfig {
    const key = Object.keys(ai.PROVIDERS ?? {}).find(name => name.toLowerCase() === provider.toLowerCase());
    return key ? (ai.PROVIDERS[key] ?? {}) : {};
}

/**
 * The most characters a request to [profileName] may have: its window at about 4 characters a token (an estimate never counts fewer
 * tokens than that). For the calls whose text the application writes (a history, the answers of the tools, the names of the data),
 * instead of AI.LIMITS.MAX_INPUT_CHARS, which bounds what a person writes.
 */
export function windowCharsOf(ai: AIConfig, profileName: string = DEFAULT_PROFILE): number {
    return resolveAIProfile(ai, profileName).contextTokens * 4;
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
    const contextTokens = Number(profile?.CONTEXT_TOKENS ?? ai.CONTEXT_TOKENS);

    return {
        name,
        configured: name === DEFAULT_PROFILE || profile !== undefined,
        provider,
        model: String(profile?.MODEL ?? (ownProvider ? "" : ai.MODEL)),
        embeddingModel: String(profile?.EMBEDDING_MODEL ?? (ownProvider ? "" : ai.EMBEDDING_MODEL)),
        temperature: Number.isFinite(temperature) && temperature >= 0 ? temperature : 0.2,
        maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 1024,
        contextTokens: Number.isFinite(contextTokens) && contextTokens > 0 ? Math.floor(contextTokens) : 8192,
        baseUrl: String(connection.BASE_URL ?? "").trim() || defaultBaseUrl(provider),
        apiKey: String(connection.API_KEY ?? ""),
    };
}

/** 3.1.26: the profile that searches the web with Claude: AI.WEB.PROFILE, or the first one of the provider "anthropic" (null: none). */
export function searchProfileOf(ai: AIConfig): string | null {
    const names = ai.WEB.PROFILE !== "" ? [ai.WEB.PROFILE] : [DEFAULT_PROFILE, ...Object.keys(ai.PROFILES ?? {})];
    return names.find(name => {
        const profile = resolveAIProfile(ai, name);
        return profile.configured && profile.provider === "anthropic" && profile.model !== "";
    }) ?? null;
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
    return [...problems, ...tierConfigProblems(ai), ...pickerConfigProblems(ai), ...marginConfigProblems(ai), ...knowledgeConfigProblems(ai), ...rulesConfigProblems(ai), ...agentConfigProblems(ai), ...memoryConfigProblems(ai)];
}

/** Phase 4: the mode of the memory across conversations must be one Tenshi knows (a typo never keeps what it should not). */
function memoryConfigProblems(ai: AIConfig): string[] {
    const mode = ai.MEMORY?.MODE;
    if (mode === undefined || (AI_MEMORY_MODES as readonly string[]).includes(mode)) return [];
    return [`AI.MEMORY.MODE must be one of ${AI_MEMORY_MODES.join(", ")} (it is "${mode}")`];
}

/** 3.1.19: the policy defaults and the search of the web must be ones Tenshi knows, and leave something to answer with. */
function knowledgeConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    const defaults = ai.KNOWLEDGE.DEFAULTS;
    for (const key of ["SOURCES", "GENERAL", "WEB", "APP"] as const) {
        if (!(AI_KNOWLEDGE_MODES as readonly string[]).includes(defaults[key].MODE)) {
            problems.push(`AI.KNOWLEDGE.DEFAULTS.${key}.MODE must be one of ${AI_KNOWLEDGE_MODES.join(", ")} (it is "${defaults[key].MODE}")`);
        }
    }
    if (!(AI_APP_LEVELS as readonly string[]).includes(defaults.APP.LEVEL)) {
        problems.push(`AI.KNOWLEDGE.DEFAULTS.APP.LEVEL must be one of ${AI_APP_LEVELS.join(", ")} (it is "${defaults.APP.LEVEL}")`);
    }
    if (Object.values(defaults).every(rule => rule.MODE === "off")) {
        problems.push("AI.KNOWLEDGE.DEFAULTS turns every kind off: the chat would have nothing to answer with");
    }
    const web = ai.WEB;
    if (!(AI_WEB_PROVIDERS as readonly string[]).includes(web.PROVIDER)) {
        problems.push(`AI.WEB.PROVIDER must be one of ${AI_WEB_PROVIDERS.join(", ")} (it is "${web.PROVIDER}")`);
    } else if (web.PROVIDER === "searxng" && !/^https?:\/\/[^\s]+$/i.test(web.BASE_URL)) {
        problems.push(`AI.WEB.BASE_URL must be the http(s) address of the SearXNG of the platform when AI.WEB.PROVIDER is "searxng"`);
    } else if (web.PROVIDER === "tavily" && !providerConnection(ai, "tavily").API_KEY) {
        problems.push("AI.WEB.PROVIDER \"tavily\" needs its key: set the environment variable TENSHI_AI_TAVILY_API_KEY");
    } else if (web.PROVIDER === "claude" && searchProfileOf(ai) === null) {
        problems.push(`AI.WEB.PROVIDER "claude" needs ${web.PROFILE === "" ? "an AI profile" : `the AI profile "${web.PROFILE}" to be one`} of the provider "anthropic" with its MODEL`);
    }
    return problems;
}

/** 3.1.23: the profile an agent uses when it names none, and the chat of [chatProfile] when it uses the app (AI.AGENTS.PROFILE). */
export function agentProfileOf(ai: AIConfig, chatProfile: string = DEFAULT_PROFILE): string {
    return ai.AGENTS.PROFILE !== "" ? ai.AGENTS.PROFILE : chatProfile;
}

/** 3.1.23: the profile of the agents must exist, and the choices of their exam be ones Tenshi knows. */
function agentConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    const { PROFILE: name, EXAM: exam } = ai.AGENTS;
    if (name !== "" && name !== DEFAULT_PROFILE && ai.PROFILES?.[name] === undefined) {
        problems.push(`AI.AGENTS.PROFILE names the profile "${name}", which AI.PROFILES does not have`);
    }
    if (!(AI_EXAM_MODES as readonly string[]).includes(exam.MODE)) {
        problems.push(`AI.AGENTS.EXAM.MODE must be one of ${AI_EXAM_MODES.join(", ")} (it is "${exam.MODE}")`);
    }
    if (!(AI_EXAM_AUTO as readonly string[]).includes(exam.AUTO)) {
        problems.push(`AI.AGENTS.EXAM.AUTO must be one of ${AI_EXAM_AUTO.join(", ")} (it is "${exam.AUTO}")`);
    }
    if (!(AI_EXAM_MODES as readonly string[]).includes(exam.CHAT.MODE)) {
        problems.push(`AI.AGENTS.EXAM.CHAT.MODE must be one of ${AI_EXAM_MODES.join(", ")} (it is "${exam.CHAT.MODE}")`);
    }
    return problems;
}

/** 3.1.21: the harmful content level must be one Tenshi knows, and the profiles of the check must exist. */
function rulesConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    if (!(AI_RULES_HARMFUL as readonly string[]).includes(ai.RULES.DEFAULTS.HARMFUL)) {
        problems.push(`AI.RULES.DEFAULTS.HARMFUL must be one of ${AI_RULES_HARMFUL.join(", ")} (it is "${ai.RULES.DEFAULTS.HARMFUL}")`);
    }
    for (const key of ["PROFILE", "SAFETY_PROFILE"] as const) {
        const name = ai.RULES.CHECK[key];
        if (name !== "" && name !== DEFAULT_PROFILE && ai.PROFILES?.[name] === undefined) {
            problems.push(`AI.RULES.CHECK.${key} names the profile "${name}", which AI.PROFILES does not have`);
        }
    }
    return problems;
}

/** 3.1.4: every profile of AI.TIERS must exist and answer chats (a typo never leaves a level without a model). */
function tierConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    for (const tier of ["standard", "advanced"] as const) {
        for (const name of ai.TIERS?.[tier] ?? []) {
            if (name !== DEFAULT_PROFILE && ai.PROFILES?.[name] === undefined) {
                problems.push(`AI.TIERS.${tier} names the profile "${name}", which is not in AI.PROFILES`);
            } else if (resolveAIProfile(ai, name).model === "") {
                problems.push(`AI.TIERS.${tier} names the profile "${name}", which has no MODEL (a level answers chats)`);
            }
        }
    }
    return problems;
}

/** 3.2.2: the picker of the chat is one Tenshi knows, and in a list of models each one has its own name. */
function pickerConfigProblems(ai: AIConfig): string[] {
    const picker = ai.CHAT.PICKER;
    if (!(AI_CHAT_PICKERS as readonly string[]).includes(picker)) {
        return [`AI.CHAT.PICKER must be one of ${AI_CHAT_PICKERS.join(", ")} (it is "${picker}")`];
    }
    if (picker === "tiers") return [];
    const names = [...new Set([...ai.TIERS?.standard ?? [], ...ai.TIERS?.advanced ?? []])];
    const labels = names.map(name => modelLabelOf(ai, name));
    const repeated = labels.find((label, index) => labels.indexOf(label) !== index);
    return repeated === undefined ? [] : [`AI.CHAT.PICKER "models" shows two models named "${repeated}": give each of their profiles its own LABEL`];
}

/** 3.2.2: the name people see of the model of the profile [name]: its LABEL, or its MODEL. */
export function modelLabelOf(ai: AIConfig, name: string): string {
    return String(ai.PROFILES?.[name]?.LABEL ?? "").trim() || resolveAIProfile(ai, name).model;
}

/** 3.1.2: the numbers of AI.MARGIN and AI.PRICES must be real (a typo never lowers a margin without a word). */
function marginConfigProblems(ai: AIConfig): string[] {
    const problems: string[] = [];
    const margin = ai.MARGIN;
    const between = (value: number, min: number, max: number) => Number.isFinite(value) && value >= min && value <= max;
    if (!between(margin.MIN_PERCENT, 0, 95)) problems.push(`AI.MARGIN.MIN_PERCENT must be a number from 0 to 95 (it is ${margin.MIN_PERCENT})`);
    if (!between(margin.PLAN_MAX_PERCENT, 1, 100)) problems.push(`AI.MARGIN.PLAN_MAX_PERCENT must be a number from 1 to 100 (it is ${margin.PLAN_MAX_PERCENT})`);
    if (!between(margin.PRICE_REVIEW_DAYS, 0, 3650)) problems.push(`AI.MARGIN.PRICE_REVIEW_DAYS must be a number of days from 0 to 3650 (it is ${margin.PRICE_REVIEW_DAYS})`);
    for (const [currency, rate] of Object.entries(margin.USD_RATES)) {
        if (!/^[A-Z]{3}$/.test(currency) || !(Number.isFinite(rate) && rate > 0)) {
            problems.push(`AI.MARGIN.USD_RATES.${currency} must be the US dollars of one unit of a currency of 3 letters, more than 0 (it is ${rate})`);
        }
    }
    for (const [model, price] of Object.entries(ai.PRICES ?? {})) {
        for (const key of ["INPUT_PER_MILLION", "OUTPUT_PER_MILLION", "CACHED_INPUT_PER_MILLION"] as const) {
            const value = (price as any)?.[key];
            if (key === "CACHED_INPUT_PER_MILLION" && value === undefined) continue;
            if (!(Number.isFinite(Number(value)) && Number(value) >= 0)) problems.push(`AI.PRICES.${model}.${key} must be a number of US dollars, 0 or more (it is ${value})`);
        }
        const since = (price as any)?.SINCE;
        if (since !== undefined && !isDay(String(since))) problems.push(`AI.PRICES.${model}.SINCE must be a day written YYYY-MM-DD (it is "${since}")`);
    }
    return problems;
}

/** Whether [text] is a real day written YYYY-MM-DD. */
function isDay(text: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const date = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/** Whether a provider runs on a server of the project (it needs no key): its models cost nothing unless AI.PRICES says otherwise. */
export function isLocalProvider(provider: string): boolean {
    return KEYLESS_PROVIDERS.has(provider);
}

/** Every provider and model the profiles use (the chat model and the embeddings model of each), without repeats. */
export function configuredModels(ai: AIConfig): Array<{ provider: string; model: string }> {
    const seen = new Map<string, { provider: string; model: string }>();
    for (const name of [DEFAULT_PROFILE, ...Object.keys(ai.PROFILES ?? {})]) {
        const profile = resolveAIProfile(ai, name);
        for (const model of [profile.model, profile.embeddingModel]) {
            if (model !== "") seen.set([profile.provider, model].join("/"), { provider: profile.provider, model });
        }
    }
    return [...seen.values()];
}

/**
 * 3.1.4: the models (provider/model) only the advanced level reaches: the chat model of a profile of
 * AI.TIERS.advanced that no other profile uses (a profile outside the levels, used by an agent or a
 * feature, counts as standard). A plan without the advanced AI never uses them.
 */
export function advancedOnlyModels(ai: AIConfig): Set<string> {
    const advanced = new Set(ai.TIERS?.advanced ?? []);
    const standard = new Set(ai.TIERS?.standard ?? []);
    const open = new Set<string>();
    const onlyAdvanced = new Set<string>();
    for (const name of [DEFAULT_PROFILE, ...Object.keys(ai.PROFILES ?? {})]) {
        const profile = resolveAIProfile(ai, name);
        if (profile.model === "") continue;
        (advanced.has(name) && !standard.has(name) ? onlyAdvanced : open).add(`${profile.provider}/${profile.model}`);
    }
    for (const key of open) onlyAdvanced.delete(key);
    return onlyAdvanced;
}

/**
 * 3.1.2, with the module credits on: every model of a provider that is paid needs its price in
 * AI.PRICES (without it, its cost is unknown and the margin cannot be kept).
 */
export function paidModelProblems(ai: AIConfig): string[] {
    return configuredModels(ai)
        .filter(entry => !isLocalProvider(entry.provider) && ai.PRICES?.[entry.model] === undefined)
        .map(entry => `AI.PRICES.${entry.model} is missing: ${entry.provider}/${entry.model} is paid and the module credits needs its price to keep the margin ` +
                      "(INPUT_PER_MILLION, OUTPUT_PER_MILLION in US dollars, and SINCE, the day it was checked)");
}

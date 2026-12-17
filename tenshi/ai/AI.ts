import ConfigManager from "tenshi/config/ConfigManager";
import { AIClient } from "tenshi/ai/AIClient";
import { DEFAULT_PROFILE, profileProblems, resolveAIProfile } from "tenshi/ai/AIConfig";
import { AIProviderFactory } from "tenshi/ai/AIProviderFactory";
import { DatabaseUsageRecorder, IAIUsageRecorder, NoopUsageRecorder } from "tenshi/ai/usage/UsageRecorder";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    The entry point of the AI layer for the application:

        import { getAIClient } from "tenshi/ai";
        const answer = await getAIClient("fast").chat({ messages }, { purpose: "summary", userId });
*/

const clients = new Map<string, AIClient>();
let recorder: IAIUsageRecorder | null = null;

/** Whether the AI routes are on (MODULES.ai). */
export function isAIEnabled(): boolean {
    return isModuleActive("ai");
}

/** The usage recorder of AI.USAGE.PERSIST (the database), or the one set with useUsageRecorder(). */
export function usageRecorder(): IAIUsageRecorder {
    if (recorder === null) {
        recorder = ConfigManager.getInstance().getConfig().AI.USAGE.PERSIST ? new DatabaseUsageRecorder() : new NoopUsageRecorder();
    }
    return recorder;
}

/** The client of a profile ("default", "fast", "smart", "embeddings"...), created on first use. */
export function getAIClient(profile: string = DEFAULT_PROFILE): AIClient {
    const name = profile || DEFAULT_PROFILE;
    let client = clients.get(name);
    if (!client) {
        const ai = ConfigManager.getInstance().getConfig().AI;
        client = new AIClient(AIProviderFactory.forProfile(name), {
            profile: name,
            recorder: usageRecorder(),
            prices: ai.PRICES,
            maxInputChars: ai.LIMITS.MAX_INPUT_CHARS,
            // The output part of the credits held before a call
            maxOutputTokens: resolveAIProfile(ai, name).maxTokens,
        });
        clients.set(name, client);
    }
    return client;
}

/** Records the usage somewhere else (a test, or an application's own store). null = AI.USAGE.PERSIST again. */
export function useUsageRecorder(custom: IAIUsageRecorder | null): void {
    recorder = custom;
    clients.clear();
}

/** Forgets the clients and providers (after a configuration change, and between tests). */
export function resetAI(): void {
    clients.clear();
    recorder = null;
    AIProviderFactory.reset();
}

/**
 * The problems of the AI configuration (key names only), for a startup warning. The app still
 * starts: the AI routes answer a clear error until the configuration is fixed.
 */
export function aiConfigurationWarnings(): string[] {
    const ai = ConfigManager.getInstance().getConfig().AI;
    if (!isModuleActive("ai")) return [];
    const names = [DEFAULT_PROFILE, ...Object.keys(ai.PROFILES ?? {})];
    if (ai.FALLBACK_PROFILE && !names.includes(ai.FALLBACK_PROFILE)) {
        return [`AI.FALLBACK_PROFILE "${ai.FALLBACK_PROFILE}" is not a profile of AI.PROFILES`];
    }
    return names.flatMap(name => profileProblems(resolveAIProfile(ai, name)));
}

import { AIPriceConfig } from "tenshi/config/ConfigManager";
import { AIUsage } from "tenshi/ai/AITypes";
import { AiUsage } from "tenshi/ai/entities/AiUsage";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";

/*
    Token and cost accounting: one row of ai_usage per call to a provider.

    The recorder never breaks a call: when the database is not connected (unit tests, a CLI) or the
    insert fails, the row is skipped and the reason is logged. It never receives the prompt nor the
    answer, only numbers and names.
*/

/** One call to a provider, as recorded. */
export interface AIUsageEntry {
    userId: string | null;
    purpose: string;
    operation: "chat" | "embed";
    provider: string;
    model: string;
    profile: string;
    usage: AIUsage;
    costUsd: number;
    latencyMs: number;
    status: "ok" | "error";
    errorCode: string | null;
    runId: string | null;
    /** The prompt of the registry the call used (null: none) */
    promptKey?: string | null;
    promptVersion?: number | null;
    /** What the guardrails did ("sensitive_data:redacted"), never the text */
    guardrails?: string | null;
}

export interface IAIUsageRecorder {
    /** Records one call; answers the id of its row when it has one (the credits reference it) */
    record(entry: AIUsageEntry): Promise<number | void>;
}

/**
 * Cost in US dollars of [usage] with the price of [model] in AI.PRICES (0 when it has no price:
 * local models, or prices not configured). Prices change: they belong to the configuration, not the code.
 */
export function costOf(model: string, usage: AIUsage, prices: Record<string, AIPriceConfig>): number {
    const price = prices?.[model];
    if (!price) return 0;
    const input = Number(price.INPUT_PER_MILLION) || 0;
    const output = Number(price.OUTPUT_PER_MILLION) || 0;
    const cost = (usage.inputTokens * input + usage.outputTokens * output) / 1_000_000;
    // Six decimals, like the column
    return Math.round(cost * 1_000_000) / 1_000_000;
}

/** Writes the rows in ai_usage of the connected database (and skips them while it is not connected). */
export class DatabaseUsageRecorder implements IAIUsageRecorder {
    private warned = false;

    async record(entry: AIUsageEntry): Promise<number | void> {
        const dataSource = Database.current();
        if (dataSource === null) {
            // Never open a connection just to count tokens (unit tests, scripts)
            return;
        }
        try {
            const result = await dataSource.getRepository(AiUsage).insert({
                user_id: entry.userId,
                purpose: entry.purpose.slice(0, 100),
                operation: entry.operation,
                provider: entry.provider.slice(0, 50),
                model: entry.model.slice(0, 150),
                profile: entry.profile.slice(0, 50),
                input_tokens: entry.usage.inputTokens,
                output_tokens: entry.usage.outputTokens,
                total_tokens: entry.usage.totalTokens,
                cost_usd: entry.costUsd,
                latency_ms: Math.max(0, Math.round(entry.latencyMs)),
                status: entry.status,
                error_code: entry.errorCode,
                run_id: entry.runId,
                prompt_key: entry.promptKey?.slice(0, 150) ?? null,
                prompt_version: entry.promptVersion ?? null,
                guardrails: entry.guardrails?.slice(0, 255) ?? null,
            });
            return Number(result.identifiers[0].id);
        } catch (error: any) {
            if (!this.warned) {
                this.warned = true;
                debuggingMessage(`AI usage was not recorded (ai_usage): ${maskSecretsForLog(String(error?.message ?? error))}`);
            }
        }
    }
}

/** Keeps the entries in memory (tests, or an application that sends them elsewhere). */
export class MemoryUsageRecorder implements IAIUsageRecorder {
    readonly entries: AIUsageEntry[] = [];

    async record(entry: AIUsageEntry): Promise<number> {
        // The position of the entry works as its id
        return this.entries.push(entry);
    }
}

/** Records nothing (AI.USAGE.PERSIST = false). */
export class NoopUsageRecorder implements IAIUsageRecorder {
    async record(): Promise<void> {
        // Nothing to do
    }
}

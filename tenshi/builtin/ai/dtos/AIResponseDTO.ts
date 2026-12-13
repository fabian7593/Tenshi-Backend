import { AIUsage } from "@TenshiJS/ai/AITypes";
import { StoredRun } from "@TenshiJS/ai/agents/RunRepository";
import { RunStep } from "@TenshiJS/ai/agents/RunStore";
import { PauseReason } from "@TenshiJS/ai/agents/RunErrors";
import { pauseActions, pauseMessage } from "@TenshiJS/ai/agents/RunMessages";
import { parseDetail } from "@TenshiJS/ai/agents/AgentRunService";
import { AiRun } from "@TenshiJS/ai/entities/AiRun";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { AiMessage } from "@TenshiJS/ai/entities/AiMessage";
import { AiUsage } from "@TenshiJS/ai/entities/AiUsage";
import { UsageSummaryRow, UsageTotals } from "@TenshiJS/ai/usage/UsageRepository";

/*
    What the AI routes answer (snake_case, like the rest of the API). Only these fields leave the
    server: no prompts, no system prompts, no internal ids of the provider. The steps of a run show
    the agent, the tools it called (names and how they ended) and the numbers, never the input of a
    step (it holds the prompt of the task).
*/

export function usageToResponse(usage: AIUsage) {
    return { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.totalTokens };
}

/** One step of a run (GET /ai/runs/:id and the events "step"). */
export function stepToResponse(step: RunStep) {
    return {
        index: step.index,
        agent: step.agent,
        kind: step.kind,
        round: step.round,
        status: step.status,
        summary: step.summary,
        duration_ms: step.durationMs,
        input_tokens: step.usage.inputTokens,
        output_tokens: step.usage.outputTokens,
        credits: step.credits,
        provider: step.provider,
        model: step.model,
        // The version of the registry of prompts of its agent (null: a fixed role, or not an agent)
        prompt: step.promptKey ? { key: step.promptKey, version: step.promptVersion ?? null } : null,
        tool_calls: step.toolCalls.map(record => ({ name: record.call.name, status: record.status, duration_ms: record.durationMs })),
    };
}

/** The pause of a run: why, the message for the user and what can be done (null when it is not paused). */
export function pauseToResponse(run: AiRun) {
    if (run.status !== "paused" || !run.pause_reason) return null;
    const reason = run.pause_reason as PauseReason;
    const detail = parseDetail(run.pause_detail);
    return { reason, message: pauseMessage(reason, detail), detail, actions: pauseActions(reason) };
}

/** A run without its steps (GET /ai/runs and the event "done"). */
export function runRowToResponse(run: AiRun) {
    return {
        id: run.id,
        name: run.name,
        status: run.status,
        user_id: run.user_id,
        conversation_id: run.conversation_id,
        pause: pauseToResponse(run),
        is_partial: Boolean(run.is_partial),
        close_reason: run.close_reason,
        cancel_requested: Boolean(run.cancel_requested),
        output: run.output,
        output_preview: run.output_preview,
        error_message: run.error_message,
        steps_count: run.steps,
        usage: { input_tokens: run.input_tokens, output_tokens: run.output_tokens, total_tokens: run.input_tokens + run.output_tokens },
        credits: run.credits,
        duration_ms: run.duration_ms,
        created_date: run.created_date,
        updated_date: run.updated_date,
        finished_date: run.finished_date,
    };
}

/** A run with its steps (POST /ai/runs, GET /ai/runs/:id, continue, close, cancel). */
export function runToResponse(stored: StoredRun) {
    return { ...runRowToResponse(stored.run), steps: stored.steps.map(stepToResponse) };
}

export function conversationToResponse(conversation: AiConversation, messages: AiMessage[]) {
    return {
        id: conversation.id,
        title: conversation.title,
        profile: conversation.profile,
        created_date: conversation.created_date,
        updated_date: conversation.updated_date,
        messages: messages.map(message => ({
            role: message.role,
            kind: message.kind,
            run_id: message.run_id,
            content: message.content,
            model: message.model,
            created_date: message.created_date,
        })),
    };
}

/**
 * What a reader may see of the usage. The platform sees everything; the customers (a user, an
 * organization) see the credits and the tokens, the provider and the model only when
 * AI.USAGE.CUSTOMERS_SEE is "models", and never the real cost in dollars.
 */
export interface UsageView {
    models: boolean;
    cost: boolean;
}

export function usageRowToResponse(row: AiUsage, view: UsageView) {
    return {
        id: row.id,
        user_id: row.user_id,
        organization_id: row.organization_id ?? null,
        purpose: row.purpose,
        operation: row.operation,
        ...(view.models ? { provider: row.provider, model: row.model } : {}),
        profile: row.profile,
        input_tokens: row.input_tokens,
        output_tokens: row.output_tokens,
        total_tokens: row.total_tokens,
        credits: row.credits ?? 0,
        ...(view.cost ? { cost_usd: row.cost_usd } : {}),
        latency_ms: row.latency_ms,
        status: row.status,
        error_code: row.error_code,
        run_id: row.run_id,
        // The version of the registry of prompts of the call, and what the guardrails did
        prompt_key: row.prompt_key ?? null,
        prompt_version: row.prompt_version ?? null,
        guardrails: row.guardrails ?? null,
        created_date: row.created_date,
    };
}

export function totalsToResponse(totals: UsageTotals, view: UsageView) {
    return {
        calls: totals.calls,
        errors: totals.errors,
        input_tokens: totals.inputTokens,
        output_tokens: totals.outputTokens,
        total_tokens: totals.totalTokens,
        credits: totals.credits,
        ...(view.cost ? { cost_usd: totals.costUsd } : {}),
    };
}

/** One group of GET /ai/usage/summary: its key, a readable label when it has one, and its totals. */
export function summaryRowToResponse(row: UsageSummaryRow, label: string | null, view: UsageView) {
    return { key: row.key, label, ...totalsToResponse(row, view) };
}

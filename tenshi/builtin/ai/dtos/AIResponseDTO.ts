import ConfigManager from "@TenshiJS/config/ConfigManager";
import { AIUsage } from "@TenshiJS/ai/AITypes";
import { StoredRun } from "@TenshiJS/ai/agents/RunRepository";
import { RunStep } from "@TenshiJS/ai/agents/RunStore";
import { PauseReason } from "@TenshiJS/ai/agents/RunErrors";
import { failMessage, pauseActions, pauseMessage } from "@TenshiJS/ai/agents/RunMessages";
import { parseDetail } from "@TenshiJS/ai/agents/AgentRunService";
import { operationOfTool } from "@TenshiJS/ai/agents/AppTools";
import { AiRun } from "@TenshiJS/ai/entities/AiRun";
import { isAnswering } from "@TenshiJS/ai/memory/OpenQuestions";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { AiMessage } from "@TenshiJS/ai/entities/AiMessage";
import type { AiFeedback } from "@TenshiJS/ai/entities/AiFeedback";
import type { FeedbackTotals } from "@TenshiJS/ai/feedback/FeedbackRepository";
import type { RagCitation } from "@TenshiJS/ai/rag/RagService";
import type { RagDocument } from "@TenshiJS/entity/RagDocument";
import { AiUsage } from "@TenshiJS/ai/entities/AiUsage";
import { UsageSummaryRow, UsageTotals } from "@TenshiJS/ai/usage/UsageRepository";
import { MarginReport } from "@TenshiJS/ai/margin/MarginService";
import { CreditRate } from "@TenshiJS/credits/CreditMath";
import { hostOf, WebResult } from "@TenshiJS/ai/web/WebSearch";
import type { ToolCard } from "@TenshiJS/modules/defineModule";
import type { TaskUsed } from "@TenshiJS/builtin/ai/services/AITaskService";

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
    // 3.1.22: an approval of a tool of the app says exactly which route it runs
    const operation = reason === "approval" && typeof detail.tool === "string" ? operationOfTool(detail.tool) : null;
    return { reason, message: pauseMessage(reason, detail), detail: operation ? { ...detail, operation } : detail, actions: pauseActions(reason, detail) };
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
        // 3.1.27: why it failed, for the person; what the error said stays in the server
        error: run.status === "failed" ? { code: run.error_code ?? "unexpected", message: failMessage(run.error_code) } : null,
        steps_count: run.steps,
        // 3.1.22: the cap of credits of the run (null: none of its own)
        max_credits: run.max_credits ?? null,
        // 3.1.27: what it may look in, the kinds that are on (null: the agent has no choice)
        knowledge: run.knowledge === null || run.knowledge === undefined ? null : run.knowledge.split(",").filter(kind => kind !== ""),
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

/** 3.1.7: one conversation of the list (GET /ai/conversations), without its messages. */
export function conversationRowToResponse(conversation: AiConversation) {
    return {
        id: conversation.id,
        title: conversation.title,
        // 3.1.11: who else reads it ("none", "organization" or "people")
        shared_with: conversation.shared_with ?? "none",
        // 3.1.27: an answer is being written in it now
        answering: isAnswering(conversation),
        created_date: conversation.created_date,
        updated_date: conversation.updated_date,
    };
}

/** The citations kept with a message (an empty list when it has none, or when the text is not a list). */
function citationsOf(stored: string | null | undefined): unknown[] {
    if (!stored) return [];
    try {
        const parsed = JSON.parse(stored);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/**
 * 3.2.3: the citations of an answer for who reads it. The attachments of a conversation are private to its owner, so another person gets
 * which file was cited and never its text.
 */
export function readableCitations<T>(citations: T[], mine: boolean): T[] {
    if (mine) return citations;
    return citations.map(citation => (citation as any)?.attachment === true ? { ...citation, excerpt: null } : citation);
}

/** 3.1.23: a tool of the app an answer used, and how it ended ("ok", "failed"...). */
export interface ToolUse {
    name: string;
    status: string;
}

/** 3.1.23: the tools of the app an answer used, as stored (JSON); [] when it used none. */
function toolsOf(stored: string | null | undefined): ToolUse[] {
    try {
        const tools = JSON.parse(stored ?? "[]");
        return Array.isArray(tools) ? toolsToResponse(tools) : [];
    } catch {
        return [];
    }
}

/** 3.1.25: the cards stored with an answer; [] when it has none. */
function cardsOf(stored: string | null | undefined): ToolCard[] {
    try {
        const cards = JSON.parse(stored ?? "[]");
        return Array.isArray(cards) ? cards : [];
    } catch {
        return [];
    }
}

/** 3.1.23: the tools of an answer without the values of their calls (those are only for the history of the model). */
export function toolsToResponse(tools: ToolUse[]): ToolUse[] {
    return tools.map(tool => ({ name: tool.name, status: tool.status }));
}

/** 3.1.19: the kinds of knowledge an answer used, as stored ("sources,general"), or null. */
function knowledgeOf(stored: string | null | undefined): string[] | null {
    if (!stored) return null;
    return stored.split(",").filter(kind => ["sources", "general", "web", "app"].includes(kind));
}

/** 3.1.9: an attachment of a conversation (a document of the RAG in the space of the conversation). */
export function attachmentToResponse(document: RagDocument) {
    return {
        id: document.id,
        source: document.source,
        title: document.title,
        status: document.status,
        char_count: document.char_count,
        chunk_count: document.chunk_count,
        error_message: document.error_message,
        extraction_id: document.extraction_id,
        indexed_date: document.indexed_date,
        created_date: document.created_date,
    };
}

/** 3.1.9: a citation of the chat as the API answers it (the same fields as POST /rag/ask). */
export function chatCitationToResponse(citation: RagCitation) {
    return {
        n: citation.n,
        document_id: citation.documentId,
        source: citation.source,
        title: citation.title,
        chunk_index: citation.chunkIndex,
        excerpt: citation.excerpt,
        from_agency: citation.fromAgency === true,
        attachment: citation.attachment === true,
        // 3.1.19: a result of the web (its link in url), not a file
        web: false,
        url: null as string | null,
    };
}

/** 3.1.19: the citation [n] of a result of the web: its title, its host as the source, its link and its text. */
export function webCitationToResponse(n: number, result: WebResult) {
    return {
        n,
        document_id: null,
        source: hostOf(result.url),
        title: result.title,
        chunk_index: null,
        excerpt: result.snippet,
        from_agency: false,
        attachment: false,
        web: true,
        url: result.url,
    };
}

/** 3.1.24: the task stored with a question, or null. */
function taskOf(value: string | null): TaskUsed | null {
    if (!value) return null;
    try {
        return JSON.parse(value) as TaskUsed;
    } catch {
        return null;
    }
}

/**
 * A conversation and its messages. 3.1.10: each message says its id and, for an answer, what the reader said of it
 * ([feedback], by message id; null when nothing). 3.1.11: [sharedBy] is the owner when another person reads it. 3.1.23:
 * [runs], the runs of its messages as they are now (a change that waits for an approval), only for its owner.
 */
export function conversationToResponse(conversation: AiConversation, messages: AiMessage[], feedback: Map<number, AiFeedback> = new Map(),
                                       sharedBy: { id: string | null; name: string | null } | null = null, runs: AiRun[] = [],
                                       kept: Map<number, Array<{ id: number; text: string }>> = new Map()) {
    // 3.2.3: what it cost and the text of the attachments are only for its owner
    const mine = sharedBy === null;
    return {
        id: conversation.id,
        title: conversation.title,
        profile: conversation.profile,
        // 3.1.11: a conversation of another person shared with me is read only (go on in a copy: POST /ai/conversations/:id/copy)
        shared_with: conversation.shared_with ?? "none",
        read_only: sharedBy !== null,
        owner: sharedBy,
        // 3.1.27: an answer is being written now (the question is there with the kind "asking"): read it again in a moment
        answering: isAnswering(conversation),
        created_date: conversation.created_date,
        updated_date: conversation.updated_date,
        // 3.1.18: the summary of the older messages: the model reads it instead of the messages up to until_message_id
        summary: summaryOf(conversation),
        messages: messages.map(message => ({
            id: message.id,
            role: message.role,
            kind: message.kind,
            run_id: message.run_id,
            content: message.content,
            model: message.model,
            // 3.1.15: the AI credits the answer was charged (0 for a question)
            credits: mine ? Number(message.credits ?? 0) : 0,
            // 3.1.16: what the model read and wrote for an answer, so a screen can say why it cost that (0 for a question)
            usage: {
                input_tokens: mine ? Number(message.input_tokens ?? 0) : 0,
                output_tokens: mine ? Number(message.output_tokens ?? 0) : 0,
                total_tokens: mine ? Number(message.input_tokens ?? 0) + Number(message.output_tokens ?? 0) : 0,
            },
            // 3.1.9: the citations of an answer that read sources or attachments (3.1.19: or the web)
            citations: readableCitations(citationsOf(message.citations), mine),
            // 3.1.19: what the answer used ("sources", "general", "web"); null for a question, or an answer before 3.1.19
            knowledge: knowledgeOf(message.knowledge),
            // 3.1.23: the tools of the app it used
            tools: toolsOf(message.tools),
            unconfirmed: Boolean(Number(message.unconfirmed ?? 0)),
            // 3.1.25: what the screen draws under it (the query of a report); for another person, nothing: it would be answered with
            // the permissions of who looks, next to words written with the ones of the owner
            cards: mine ? cardsOf(message.cards) : [],
            // 3.1.24: the task a question came from ({ id, title, values: [{ label, value }] }); null when the person wrote it
            task: taskOf(message.task),
            feedback: feedback.has(Number(message.id)) ? feedbackToResponse(feedback.get(Number(message.id))!) : null,
            // Phase 4: what the memory kept with this answer ([{ id, text }]), only for its owner
            remembered: mine ? (kept.get(Number(message.id)) ?? []) : [],
            created_date: message.created_date,
        })),
        runs: runs.map(runRowToResponse),
    };
}

/** 3.1.10: what a person said of an answer. */
export function feedbackToResponse(feedback: AiFeedback) {
    return {
        useful: Boolean(Number(feedback.useful)),
        reason: feedback.reason,
        comment: feedback.comment,
        updated_date: feedback.updated_date,
    };
}

/** 3.1.10: one row of GET /ai/feedback (the platform): the vote, its comment and what wrote the answer, never the answer. */
export function feedbackRowToResponse(feedback: AiFeedback) {
    return {
        id: feedback.id,
        message_id: feedback.message_id,
        conversation_id: feedback.conversation_id,
        user_id: feedback.user_id,
        organization_id: feedback.organization_id,
        ...feedbackToResponse(feedback),
        provider: feedback.provider,
        model: feedback.model,
        tier: feedback.tier,
        prompt_key: feedback.prompt_key,
        prompt_version: feedback.prompt_version,
        created_date: feedback.created_date,
    };
}

/** 3.1.10: the counts of a set of votes and the share of useful ones (a percent with one decimal; null without votes). */
export function feedbackTotalsToResponse(totals: FeedbackTotals) {
    return {
        total: totals.total,
        useful: totals.useful,
        not_useful: totals.notUseful,
        useful_percent: totals.total === 0 ? null : Math.round((totals.useful * 1000) / totals.total) / 10,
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
        tier: row.tier ?? null,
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
        // 3.2.3: how long an answer takes, for who runs the platform
        ...(view.cost ? { cost_usd: totals.costUsd, average_ms: totals.averageMs } : {}),
    };
}

/**
 * One group of GET /ai/usage/summary: its key, a readable label when it has one, and its totals. 3.2.5, [equivalent]: the
 * row of the platform's own use (key null, scope platform) says what it would cost in credits, though nobody pays them.
 */
export function summaryRowToResponse(row: UsageSummaryRow, label: string | null, view: UsageView, equivalent?: number | null) {
    return { key: row.key, label, ...totalsToResponse(row, view), ...(equivalent === undefined ? {} : { credits_equivalent: equivalent }) };
}

const roundTo = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals;
const rateToResponse = (rate: CreditRate | null) => rate === null ? null : {
    input_per_million: rate.inputPerMillion, output_per_million: rate.outputPerMillion, cached_input_per_million: rate.cachedInputPerMillion,
};

/** GET /ai/margins (3.1.2, the platform): the value of a credit, each model with its margin and each plan with its AI cost. */
export function marginReportToResponse(report: MarginReport) {
    return {
        credit_value_usd: report.creditValue.usdPerCredit,
        cheapest_source: report.creditValue.cheapest === null ? null
            : { kind: report.creditValue.cheapest.kind, id: report.creditValue.cheapest.id, name: report.creditValue.cheapest.name },
        unconverted_currencies: report.creditValue.unconverted,
        min_margin_percent: report.minPercent,
        plan_max_percent: report.planMaxPercent,
        worst_usd_per_credit: roundTo(report.worstUsdPerCredit, 8),
        worst_usd_per_credit_standard: roundTo(report.worstUsdPerCreditStandard, 8),
        // 3.1.3: what a free trial may cost in AI (the cost of getting a customer, apart from the margin)
        trial_budget_usd: ConfigManager.getInstance().getConfig().CREDITS.TRIAL_AI_BUDGET_USD,
        trial_credits_max: report.worstUsdPerCredit > 0
            ? Math.floor(ConfigManager.getInstance().getConfig().CREDITS.TRIAL_AI_BUDGET_USD / report.worstUsdPerCredit + 1e-9) : null,
        models: report.models.map(model => ({
            provider: model.provider,
            model: model.model,
            local: model.local,
            price: model.price === null ? null : {
                input_per_million: model.price.inputPerMillion, output_per_million: model.price.outputPerMillion,
                cached_input_per_million: model.price.cachedInputPerMillion, since: model.price.since,
            },
            price_stale: model.stale,
            rate: rateToResponse(model.rate),
            rate_source: model.rateSource,
            margin_percent: model.margin === null ? null : roundTo(model.margin * 100, 1),
            min_rate: rateToResponse(model.minRate),
            status: model.blocked ? "blocked" : "active",
            reason: model.reason,
        })),
        // 3.1.26: the search of the web, when its provider charges each one
        web_search: report.web === null ? null : {
            provider: report.web.provider, model: report.web.model, usd: report.web.usd === null ? null : roundTo(report.web.usd, 4),
            credits: report.web.credits, min_credits: report.web.minCredits, status: report.web.blocked ? "blocked" : "active", reason: report.web.reason,
        },
        plans: report.plans.map(plan => ({
            plan_id: plan.planId, code: plan.code, name: plan.name, price_id: plan.priceId, currency: plan.currency,
            lifetime: plan.lifetime, price_usd: plan.priceUsd === null ? null : roundTo(plan.priceUsd, 2), credits: plan.credits,
            max_ai_cost_usd: roundTo(plan.maxAiCostUsd, 4), percent: plan.percent === null ? null : roundTo(plan.percent, 1), ok: plan.ok,
            advanced_ai: plan.advanced, free_models_only: plan.freeOnly,
        })),
    };
}

/** 3.1.18: the summary of [conversation] as the API answers it (null while it has none). */
export function summaryOf(conversation: AiConversation) {
    if (!conversation.summary || conversation.summary_until_id === null || conversation.summary_until_id === undefined) return null;
    return {
        text: conversation.summary,
        until_message_id: Number(conversation.summary_until_id),
        credits: Number(conversation.summary_credits ?? 0),
        date: conversation.summarized_date,
    };
}

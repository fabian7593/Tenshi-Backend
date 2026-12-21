import { randomUUID } from "crypto";
import { In, LessThan, Like, Not, Between, MoreThan } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { likePattern } from "tenshi/generics/ListQuery";
import { withTransaction } from "tenshi/persistance/Transaction";
import { AIMessage, AIUsage } from "tenshi/ai/AITypes";
import { AiConversation } from "tenshi/ai/entities/AiConversation";
import { queueConversationIndexing, removeConversationVectors, SEARCHED_KINDS } from "tenshi/ai/search/ConversationIndex";
import { AiMessage, AiMessageKind } from "tenshi/ai/entities/AiMessage";
import ConfigManager from "tenshi/config/ConfigManager";
import { redactSensitive } from "tenshi/ai/guardrails/SensitiveData";

/*
    Chat memory: conversations (ai_conversations) and their messages (ai_messages), per user.

    Ownership is part of every read: findOwned() only returns a conversation of the viewer (or any
    conversation for the super admin), so an id of another user behaves exactly like an id that
    does not exist (404), and nobody learns which ids exist. Multi-tenant: a conversation belongs to
    the organization it was started in (the filter of GenericRepository).

    The runs of agents write in a conversation too (their input, their pauses, the decisions of
    the user and their answer, each one with its kind and run). Only the chat messages and the partial
    answers (of a run that was closed, or of a chat the person stopped: 3.1.6) are history for a model
    (history()); the rest is what the user sees (messagesOf()). 3.1.15: an answer the person asked again
    ("Another answer") stays as "replaced": neither history nor shown, only in the export of the account.

    3.2.5 (OWASP LLM02): with the guardrail sensitive_data on, a secret somebody pasted (a key, a token, a card number,
    and with PII the e-mails and phones) is kept as [REDACTED:<kind>]: in the history, in the title and in the search.
*/

/** [text] as it is kept: without the secrets the guardrail sensitive_data removes. */
export function keptText(text: string): string {
    const guard = ConfigManager.getInstance().getConfig().AI.GUARDRAILS;
    if (!guard.ENABLED || !guard.SENSITIVE_DATA.ENABLED) return text;
    return redactSensitive(text, { pii: guard.SENSITIVE_DATA.PII }).text;
}

/** Who is reading: the user of the token, and whether it is the super admin. */
export interface AIViewer {
    userId: string;
    isAdmin: boolean;
    /** The role of the token (the feature flag of an A/B test of a prompt may target it) */
    role?: string | null;
}

/** A message to store. */
export interface StoredMessageInput {
    role: "user" | "assistant";
    content: string;
    usage?: AIUsage;
    model?: string | null;
    /** What the message is (default "message") */
    kind?: AiMessageKind;
    /** The run of agents it belongs to */
    runId?: string | null;
    /** 3.1.9: the citations of an answer that read sources or attachments (kept as JSON, as the API answers them) */
    citations?: unknown[] | null;
    /** 3.1.10: the provider, the level of AI and the prompt (key and version) of an answer, for its feedback */
    provider?: string | null;
    tier?: string | null;
    prompt?: { key: string; version: number } | null;
    /** 3.1.15: the AI credits the answer was charged */
    credits?: number;
    /** 3.1.19: what the answer used ("sources", "general", "web"; 3.1.23: "app") */
    knowledge?: string[] | null;
    /** 3.1.23: the tools of the app it used and how each one ended; args goes back to the model as the history, never to the API */
    tools?: UsedTool[] | null;
    /** 3.1.23: the answer says that something was done in the app, and nothing was */
    unconfirmed?: boolean;
    /** 3.1.24: the task a question came from ({ id, title, values }, kept as JSON) */
    task?: unknown | null;
    /** 3.1.25: what the chat draws under the answer ([{ kind, data }], kept as JSON) */
    cards?: unknown[] | null;
}

/** 3.1.23: a tool of the app an answer used. */
export interface UsedTool {
    name: string;
    status: string;
    args?: Record<string, unknown>;
}

/** The longest value of an argument that is kept with an answer. */
const MAX_KEPT_VALUE = 200;

/** 3.1.23: what is kept of a tool call with its answer: its name, how it ended and its values (the long ones, cut). */
export function usedTool(record: { call: { name: string; arguments: Record<string, unknown> | null }; status: string }): UsedTool {
    const args = Object.fromEntries(Object.entries(record.call.arguments ?? {}).slice(0, 20).map(([key, value]) => {
        const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
        return [key, text.length > MAX_KEPT_VALUE ? `${text.slice(0, MAX_KEPT_VALUE)}…` : value];
    }));
    return { name: record.call.name, status: record.status, args };
}

/** What the model reads of a tool call of an earlier answer: how it ended (its result is in that answer; read again, it is the one of now). */
const EARLIER_RESULT: Record<string, string> = {
    ok: "Done. The answer that follows was written with its result.",
    rejected: "The person did not approve it: nothing was done.",
    changes: "The person asked for a change in it: this one was not done.",
};

/**
 * 3.1.23: the tool calls of an earlier answer as the model made them. Without them the history shows answers that say "I
 * invited Ana" with no call, and the model learns to say it without doing it.
 */
function earlierCalls(row: AiMessage): AIMessage[] {
    let used: UsedTool[] = [];
    try {
        used = JSON.parse(row.tools ?? "[]");
    } catch {
        return [];
    }
    // Without its values (a copy of the conversation of another person) a call would teach to call with nothing
    if (!Array.isArray(used) || used.length === 0 || used.some(tool => tool.args === undefined)) return [];
    const calls = used.map((tool, index) => ({ id: `m${row.id}_${index}`, name: tool.name, arguments: tool.args ?? {} }));
    return [
        { role: "assistant", content: "", toolCalls: calls },
        ...calls.map((call, index): AIMessage => ({
            role: "tool", toolCallId: call.id, toolName: call.name, content: EARLIER_RESULT[used[index].status] ?? "ERROR: it was not done.",
        })),
    ];
}

/** A message of the history: what was said, and the tool calls before it (3.1.23). */
export interface HistoryRow {
    id: number;
    message: AIMessage;
    calls: AIMessage[];
}

/** 3.1.15: the last question of a chat and its answer ("Another answer" asks it again). */
export interface LastExchange {
    question: AiMessage;
    answer: AiMessage;
}

/** The kinds a model receives as the history of a chat. */
export const HISTORY_KINDS: AiMessageKind[] = ["message", "stopped", "run_partial"];
/** 3.1.23: the moments of a run a model is told only while they are the last one of the run: it waits, or it failed. */
const OPEN_RUN_KINDS: AiMessageKind[] = ["run_pause", "run_error"];

export class ConversationStore {
    private readonly conversations = new GenericRepository(AiConversation);
    private readonly messages = new GenericRepository(AiMessage);

    /**
     * A new conversation of [userId]; its title is the beginning of the first message ([id]: chosen before,
     * so a streamed answer can say it before it ends).
     */
    async create(userId: string, firstMessage: string, profile: string, id: string = randomUUID()): Promise<AiConversation> {
        const conversation = Object.assign(new AiConversation(), {
            id,
            user_id: userId,
            title: keptText(firstMessage).replace(/\s+/g, " ").trim().slice(0, 200) || "Conversation",
            profile: profile.slice(0, 50),
        });
        return this.conversations.add(conversation);
    }

    /** The conversation [id] when the viewer may read it (owner or super admin), null otherwise. */
    async findOwned(id: string, viewer: AIViewer): Promise<AiConversation | null> {
        if (typeof id !== "string" || id.trim() === "") return null;
        const where: Record<string, unknown> = { id };
        if (!viewer.isAdmin) where.user_id = viewer.userId;
        return (await this.conversations.findByOptions(true, false, { where })) ?? null;
    }

    /**
     * 3.1.18: the chat messages after the message [afterId] (the last one a summary covers; null: from the first) and
     * before [beforeId] (when given), oldest first, with their ids. Every one: the chat never drops messages without
     * a word, it summarizes them (AIChatContext).
     */
    async historyRows(conversationId: string, afterId: number | null, beforeId: number | null = null): Promise<HistoryRow[]> {
        const where: Record<string, unknown> = { conversation_id: conversationId, kind: In([...HISTORY_KINDS, ...OPEN_RUN_KINDS]) };
        if (afterId !== null && beforeId !== null) where.id = Between(afterId + 1, beforeId - 1);
        else if (afterId !== null) where.id = MoreThan(afterId);
        else if (beforeId !== null) where.id = LessThan(beforeId);
        const found: AiMessage[] = await this.messages.findByOptions(false, true, { where, order: { id: "ASC" } });
        // 3.1.23: a change that still waits for the person is said to the model (else it would ask for it again)
        const rows = found.filter((row, index) => !(OPEN_RUN_KINDS as string[]).includes(row.kind) || !found.slice(index + 1).some(later => later.run_id === row.run_id));
        return rows.map(row => ({ id: Number(row.id), message: { role: row.role === "assistant" ? "assistant" : "user", content: row.content }, calls: earlierCalls(row) }));
    }

    /** 3.1.18: the messages of [historyRows], ready to send to a model (3.1.23: [withCalls], with the tools of the app each answer used). */
    async history(conversationId: string, afterId: number | null, beforeId: number | null = null, withCalls: boolean = false): Promise<AIMessage[]> {
        return (await this.historyRows(conversationId, afterId, beforeId)).flatMap(row => withCalls ? [...row.calls, row.message] : [row.message]);
    }

    /** 3.1.18: keeps [summary] as the summary of [conversation] up to the message [untilId], adding [credits] to what summaries cost. */
    async summarize(conversation: AiConversation, summary: string, untilId: number, credits: number): Promise<AiConversation> {
        const changes = {
            summary, summary_until_id: untilId, summarized_date: new Date(),
            summary_credits: Number(conversation.summary_credits ?? 0) + Math.max(0, Math.round(credits)),
        };
        await this.conversations.ready();
        await this.conversations.getRepository().update({ id: conversation.id }, changes);
        return Object.assign(conversation, changes);
    }

    /** Stores messages of a conversation (in order) and marks it as updated. */
    /** Adds [entries] to the conversation, in order; returns the id of each one (3.1.10: the answer is voted by its id). */
    async append(conversationId: string, entries: StoredMessageInput[]): Promise<number[]> {
        const ids: number[] = [];
        for (const entry of entries) {
            const saved: AiMessage = await this.messages.add(Object.assign(new AiMessage(), {
                conversation_id: conversationId,
                role: entry.role,
                kind: entry.kind ?? "message",
                run_id: entry.runId ?? null,
                content: keptText(entry.content),
                input_tokens: entry.usage?.inputTokens ?? 0,
                output_tokens: entry.usage?.outputTokens ?? 0,
                model: entry.model ? entry.model.slice(0, 150) : null,
                citations: entry.citations ? JSON.stringify(entry.citations) : null,
                provider: entry.provider ? entry.provider.slice(0, 50) : null,
                tier: entry.tier ? entry.tier.slice(0, 20) : null,
                prompt_key: entry.prompt ? entry.prompt.key.slice(0, 150) : null,
                prompt_version: entry.prompt ? entry.prompt.version : null,
                credits: Math.max(0, Math.round(entry.credits ?? 0)),
                knowledge: entry.knowledge ? entry.knowledge.join(",").slice(0, 40) : null,
                tools: entry.tools && entry.tools.length > 0 ? JSON.stringify(entry.tools) : null,
                unconfirmed: entry.unconfirmed === true,
                task: entry.task ? JSON.stringify(entry.task) : null,
                cards: entry.cards && entry.cards.length > 0 ? JSON.stringify(entry.cards) : null,
            }));
            ids.push(Number(saved.id));
        }
        await this.conversations.ready();
        await this.conversations.getRepository().update({ id: conversationId }, { updated_date: new Date() });
        // 3.1.13: the new questions and answers get their vectors for the search by meaning (a job; never fails here)
        if (entries.some(entry => SEARCHED_KINDS.includes(entry.kind ?? "message"))) {
            await queueConversationIndexing(conversationId, ids[ids.length - 1] ?? null);
        }
        return ids;
    }

    /**
     * 3.1.7: a page of the conversations of [userId] (in multi-tenant mode, of the organization of the
     * request), the last used first; [q]: a text in the title.
     */
    async page(userId: string, page: number, size: number, q: string | null): Promise<{ rows: AiConversation[]; total: number }> {
        const where: Record<string, unknown> = { user_id: userId };
        if (q !== null) where.title = Like(likePattern(q));
        const rows: AiConversation[] = await this.conversations.findByOptions(true, true,
            { where, order: { updated_date: "DESC", id: "ASC" }, skip: (page - 1) * size, take: size });
        const counted = await this.conversations.count(true, { where });
        return { rows, total: counted?.total ?? 0 };
    }

    /** 3.1.7: a new title; the conversation keeps its place in the list (updated_date does not move). */
    async rename(conversation: AiConversation, title: string): Promise<AiConversation> {
        await this.conversations.ready();
        await this.conversations.getRepository().update({ id: conversation.id }, { title, updated_date: conversation.updated_date });
        return Object.assign(new AiConversation(), conversation, { title });
    }

    /** 3.1.7: how many runs of agents still work in the conversation (queued, running or paused). */
    async activeRuns(conversationId: string): Promise<number> {
        await this.conversations.ready();
        const [row] = await this.conversations.getRepository().manager.query(
            "SELECT COUNT(*) AS total FROM ai_runs WHERE conversation_id = ? AND status IN ('queued', 'running', 'paused')", [conversationId]);
        return Number(row?.total ?? 0);
    }

    /**
     * 3.1.7: deletes the conversation and its messages for good (nothing to restore). The runs of agents
     * written in it keep their own record (GET /ai/runs) without the conversation.
     */
    async remove(conversationId: string): Promise<void> {
        await this.conversations.ready();
        await withTransaction(async (manager) => {
            // 3.1.10: what was said of its answers goes with them; 3.1.11: and who it was shared with
            await manager.query("DELETE FROM ai_feedback WHERE conversation_id = ?", [conversationId]);
            await manager.query("DELETE FROM ai_conversation_shares WHERE conversation_id = ?", [conversationId]);
            // 3.1.13: and the vectors of its messages
            await removeConversationVectors((sql, params) => manager.query(sql, params), conversationId);
            await manager.query("DELETE FROM ai_messages WHERE conversation_id = ?", [conversationId]);
            await manager.query("UPDATE ai_runs SET conversation_id = NULL WHERE conversation_id = ?", [conversationId]);
            await manager.query("DELETE FROM ai_conversations WHERE id = ?", [conversationId]);
        });
    }

    /** 3.1.10: the message [id] of the conversation [conversationId], or null. */
    async messageOf(conversationId: string, id: number): Promise<AiMessage | null> {
        return (await this.messages.findByOptions(false, false, { where: { id, conversation_id: conversationId } })) ?? null;
    }

    /** Every message of a conversation the person sees (3.1.15: not the replaced answers), oldest first (at most the [limit] newest: a long one opens at its end). */
    async messagesOf(conversationId: string, limit: number = 200): Promise<AiMessage[]> {
        const newest: AiMessage[] = await this.messages.findByOptions(false, true,
            { where: { conversation_id: conversationId, kind: Not("replaced") }, order: { id: "DESC" }, take: limit });
        return newest.reverse();
    }

    /**
     * 3.1.15: the last question of the chat and its answer, when the conversation ends with them (an answer of the chat,
     * also a stopped one; not a moment of a run of agents). null otherwise: there is nothing to answer again.
     */
    async lastExchange(conversationId: string): Promise<LastExchange | null> {
        const [answer, question]: AiMessage[] = await this.messages.findByOptions(false, true,
            { where: { conversation_id: conversationId, kind: Not("replaced") }, order: { id: "DESC" }, take: 2 });
        const ofChat = (message: AiMessage | undefined) => message !== undefined && (message.run_id ?? null) === null;
        if (!ofChat(answer) || !ofChat(question)) return null;
        if (answer.role !== "assistant" || !["message", "stopped"].includes(answer.kind)) return null;
        if (question.role !== "user" || question.kind !== "message") return null;
        return { question, answer };
    }

    /** 3.1.15: the answer [id] was asked again: it stays for the record only (not history, not shown). */
    async replace(conversationId: string, id: number): Promise<void> {
        await this.messages.ready();
        await this.messages.getRepository().update({ id, conversation_id: conversationId }, { kind: "replaced" });
    }
}

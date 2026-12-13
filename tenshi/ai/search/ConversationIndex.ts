import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { isModuleActive, isModuleLoaded } from "tenshi/modules/ModuleRegistry";
import { jobQueue, JobQueue } from "tenshi/queue/JobQueue";
import { runWithTenant } from "tenshi/tenancy/TenantContext";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { registerEmbeddingSource } from "tenshi/embeddings/EmbeddingSources";
import { EmbeddingVectorRepository } from "tenshi/embeddings/EmbeddingVectorRepository";

/*
    3.1.13: the vectors of the conversations, for the search by meaning (GET /ai/search).

    The messages of the chat (questions and answers, not the steps of the agents) are a source of the module embeddings
    ("ai_message"): after each answer a job embeds the messages of that conversation that have no vector of the active model
    yet (the job is idempotent: a retry or a second answer never embeds a message twice), and a re-indexing with a new model
    walks them all. Each vector is kept in the organization of its conversation and in the scope of its owner
    ("aiconv:<owner>"): the search reads the scope of the person and the ones of who shared with them, and only the
    conversations it may read.

    Without the module embeddings nothing is embedded and the search finds the conversations by their words. The vectors go
    with their conversation and with the account of its owner (ConversationStore.remove, AIPrivacy).
*/

/** The name of the messages in the module embeddings (embedding_vectors.source). */
export const AI_MESSAGE_SOURCE = "ai_message";

/** The job that embeds the messages of one conversation. */
export const AI_INDEX_MESSAGES_JOB = "ai.index_messages";

/** The kinds of message that are searched (the ones of the history; never the steps of a run). */
export const SEARCHED_KINDS = ["message", "stopped", "run_partial"];

/** The most of a message that is embedded (a long answer is found by its beginning and by its words). */
export const EMBEDDED_CHARS = 2000;

export interface IndexMessagesPayload {
    conversationId: string;
}

/** The scope of the vectors of the conversations of [ownerId]. */
export function conversationScopeKey(ownerId: string): string {
    return `aiconv:${ownerId}`;
}

/** Queues the embedding of the new messages of [conversationId]; never fails the chat (a problem is only logged). */
export async function queueConversationIndexing(conversationId: string, lastMessageId: number | null): Promise<void> {
    if (!isEmbeddingsActive() || !isModuleActive("queue")) return;
    try {
        await jobQueue.enqueue(AI_INDEX_MESSAGES_JOB, { conversationId } as IndexMessagesPayload,
            { idempotencyKey: `${AI_INDEX_MESSAGES_JOB}:${conversationId}:${lastMessageId ?? 0}`, queue: "ai" });
    } catch (error: any) {
        debuggingMessage(`The conversation ${conversationId} was not queued for its vectors: ${String(error?.message ?? error)}`);
    }
}

/** Embeds the messages of the conversation of [payload] that have no vector of the active model. */
export async function indexConversationMessages(payload: IndexMessagesPayload): Promise<number> {
    if (!isEmbeddingsActive()) return 0;
    const ds = await Database.getInstance();
    const [conversation] = await ds.query("SELECT id, user_id, tenant_id FROM ai_conversations WHERE id = ? AND is_deleted = 0", [payload.conversationId]);
    if (!conversation) return 0;
    const rows: Array<{ id: number; content: string }> = await ds.query(
        "SELECT id, content FROM ai_messages WHERE conversation_id = ? AND kind IN (?) AND role IN ('user', 'assistant') AND content <> '' ORDER BY id",
        [conversation.id, SEARCHED_KINDS]);
    if (rows.length === 0) return 0;
    const embedder = activeEmbedder();
    const ownerId = String(conversation.user_id);
    return runWithTenant(conversation.tenant_id ?? null, async () => {
        const vectors = new EmbeddingVectorRepository();
        const missing = new Set(await vectors.missing(AI_MESSAGE_SOURCE, embedder.modelKey, rows.map(row => String(row.id))));
        const todo = rows.filter(row => missing.has(String(row.id)));
        const batchSize = Math.max(1, ConfigManager.getInstance().getConfig().EMBEDDINGS.BATCH_SIZE);
        for (let start = 0; start < todo.length; start += batchSize) {
            const batch = todo.slice(start, start + batchSize);
            const embedded = await embedder.embed(batch.map(row => row.content.slice(0, EMBEDDED_CHARS)), "document",
                { purpose: "search:index", userId: ownerId });
            await vectors.save(batch.map((row, index) => ({
                source: AI_MESSAGE_SOURCE, sourceId: String(row.id), scopeKey: conversationScopeKey(ownerId), model: embedder.modelKey, vector: embedded[index],
            })));
        }
        return todo.length;
    });
}

/** Runs one SQL statement (the query of a transaction). */
type SqlRun = (sql: string, params: unknown[]) => Promise<unknown>;

/** Deletes the vectors of the messages of [conversationId] (when the table of the vectors exists), before its messages go. */
export async function removeConversationVectors(run: SqlRun, conversationId: string): Promise<void> {
    if (!isModuleLoaded("embeddings")) return;
    await run("DELETE FROM embedding_vectors WHERE source = ? AND source_id IN (SELECT CAST(id AS CHAR) FROM ai_messages WHERE conversation_id = ?)",
        [AI_MESSAGE_SOURCE, conversationId]);
}

/** Deletes the vectors of every conversation of [userId], in every organization (the erase of an account). */
export async function removeOwnerVectors(run: SqlRun, userId: string): Promise<void> {
    if (!isModuleLoaded("embeddings")) return;
    await run("DELETE FROM embedding_vectors WHERE source = ? AND scope_key = ?", [AI_MESSAGE_SOURCE, conversationScopeKey(userId)]);
}

/** The job, and the messages as a source of the re-indexing of the module embeddings (registered by the module ai). */
export function registerConversationIndex(queue: Pick<JobQueue, "register">): void {
    queue.register(AI_INDEX_MESSAGES_JOB, (payload: IndexMessagesPayload) => indexConversationMessages(payload).then(() => undefined), { queue: "ai" });
}

/** The messages as a source of the module embeddings (a new model embeds them all again). */
export function registerConversationEmbeddingSource(): void {
    registerEmbeddingSource({
        name: AI_MESSAGE_SOURCE,
        count: async () => {
            const ds = await Database.getInstance();
            const [row] = await ds.query(
                "SELECT COUNT(*) AS total FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id "
                + "WHERE c.is_deleted = 0 AND m.kind IN (?) AND m.role IN ('user', 'assistant') AND m.content <> ''", [SEARCHED_KINDS]);
            return Number(row?.total ?? 0);
        },
        page: async (afterId, limit) => {
            const ds = await Database.getInstance();
            const rows = await ds.query(
                "SELECT m.id, m.content, c.user_id, c.tenant_id FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id "
                + "WHERE m.id > ? AND c.is_deleted = 0 AND m.kind IN (?) AND m.role IN ('user', 'assistant') AND m.content <> '' ORDER BY m.id LIMIT ?",
                [afterId, SEARCHED_KINDS, limit]);
            return rows.map((row: any) => ({
                id: Number(row.id), text: String(row.content).slice(0, EMBEDDED_CHARS), scopeKey: conversationScopeKey(String(row.user_id)),
                tenantId: row.tenant_id ?? null, userId: String(row.user_id),
            }));
        },
    });
}

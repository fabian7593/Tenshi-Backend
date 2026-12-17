import { withTransaction } from "tenshi/persistance/Transaction";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { ConversationStore } from "tenshi/ai/memory/ConversationStore";
import { AiConversation } from "tenshi/ai/entities/AiConversation";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";

/*
    3.1.27: a question of the chat is kept from the moment it is asked, not when its answer ends. So a person who leaves and comes
    back finds it ("answering"), the answer is saved wherever they are, and the same question is never paid twice:

      - the question enters the conversation as "asking" (not history for a model), and a new conversation exists from then on;
      - ai_conversations.answering_since says that somebody writes its answer. One answer at a time: the claim is one UPDATE, so
        two requests at once never both win. Who writes it signs every BEAT_MS; without a sign for ABANDONED_MS (the process
        ended in the middle) the claim is over, the question stays without an answer and may be asked again;
      - "Stop" is a mark in the table (answering_stop) that who writes reads with each sign, and at once in the same process.

    When the answer is ready its question becomes a "message" (close). What was never answered to a person who was there (refused,
    out of bounds) leaves nothing behind (drop), as before.
*/

/** How often who writes an answer signs, and reads whether the person asked to stop it. */
const BEAT_MS = 2000;
/** Without a sign for this long nobody writes the answer any more. */
export const ABANDONED_MS = 30000;

const FREE = "UPDATE ai_conversations SET answering_since = NULL, answering_stop = 0, updated_date = updated_date WHERE id = ?";

/** Why a question was not taken. */
export type QuestionRefusal = "still_answering" | "same_question" | "conversation_exists";

export class OpenQuestionError extends Error {
    constructor(readonly reason: QuestionRefusal, readonly conversationId: string) {
        super(reason === "same_question" ? "The same question is being answered in another conversation"
            : reason === "still_answering" ? "The answer before this one is still being written" : "That conversation already exists");
        this.name = "OpenQuestionError";
    }
}

export interface QuestionToOpen {
    userId: string;
    /** The conversation it goes on, or the new one */
    conversation: AiConversation | { id: string; title: string; profile: string };
    isNew: boolean;
    /** The question, or null when it is there already ("Another answer") */
    message: string | null;
    task: unknown | null;
    /** Refuse it when the person has the same one being answered in another new conversation */
    once: boolean;
}

/** A question while its answer is written. */
export interface OpenQuestion {
    conversationId: string;
    isNew: boolean;
    messageId: number | null;
    /** Aborted when the person asks to stop the answer */
    stop: AbortSignal;
}

/** Whether somebody writes an answer in [conversation] now. */
export function isAnswering(conversation: Pick<AiConversation, "answering_since">, now: number = Date.now()): boolean {
    return conversation.answering_since != null && now - new Date(conversation.answering_since).getTime() < ABANDONED_MS;
}

export class OpenQuestions {
    /** The answers this process writes: conversation -> how to stop it and its timer */
    private readonly mine = new Map<string, { stopper: AbortController; timer: NodeJS.Timeout }>();
    private readonly conversations = new GenericRepository(AiConversation);

    constructor(private readonly store: ConversationStore = new ConversationStore()) {}

    private async query(sql: string, params: unknown[]): Promise<any> {
        await this.conversations.ready();
        return this.conversations.getRepository().manager.query(sql, params);
    }

    /** Keeps the question and claims its conversation (OpenQuestionError when it cannot). */
    async open(question: QuestionToOpen): Promise<OpenQuestion> {
        const { conversation, isNew } = question;
        const message = question.message;
        const alive = new Date(Date.now() - ABANDONED_MS);
        if (isNew) {
            if (question.once && message !== null) {
                const [same] = await this.query("SELECT c.id FROM ai_conversations c JOIN ai_messages m ON m.conversation_id = c.id AND m.kind = 'asking' "
                    + "WHERE c.user_id = ? AND c.answering_since > ? AND c.tenant_id <=> ? AND m.content = ? LIMIT 1",
                    [question.userId, alive, currentOrganizationId(), message]);
                if (same !== undefined) throw new OpenQuestionError("same_question", String(same.id));
            }
            const [taken] = await this.query("SELECT id FROM ai_conversations WHERE id = ?", [conversation.id]);
            if (taken !== undefined) throw new OpenQuestionError("conversation_exists", conversation.id);
        }
        let messageId: number | null = null;
        await withTransaction(async (manager) => {
            if (isNew) {
                const { title, profile } = conversation;
                await this.store.create(question.userId, title, profile, conversation.id);
            }
            const claimed = await manager.query("UPDATE ai_conversations SET answering_since = ?, answering_stop = 0 WHERE id = ? "
                + "AND (answering_since IS NULL OR answering_since < ?)", [new Date(), conversation.id, alive]);
            if (Number(claimed?.affectedRows ?? 0) === 0) throw new OpenQuestionError("still_answering", conversation.id);
            if (message === null) return;
            // The same question left without an answer (the process ended) is asked again: once on screen
            await manager.query("DELETE FROM ai_messages WHERE conversation_id = ? AND kind = 'asking' AND content = ?", [conversation.id, message]);
            [messageId] = await this.store.append(conversation.id, [{ role: "user", kind: "asking", content: message, task: question.task }]);
        });
        const stopper = new AbortController();
        const timer = setInterval(() => { void this.beat(conversation.id).catch(() => undefined); }, BEAT_MS);
        timer.unref();
        this.mine.set(conversation.id, { stopper, timer });
        return { conversationId: conversation.id, isNew, messageId, stop: stopper.signal };
    }

    /** The sign of life of an answer of this process, and the stop asked from another one. */
    private async beat(id: string): Promise<void> {
        await this.query("UPDATE ai_conversations SET answering_since = ?, updated_date = updated_date WHERE id = ? AND answering_since IS NOT NULL", [new Date(), id]);
        const [row] = await this.query("SELECT answering_stop FROM ai_conversations WHERE id = ?", [id]);
        // (a conversation deleted while it is answered stops too)
        if (row === undefined || Number(row.answering_stop) === 1) this.mine.get(id)?.stopper.abort();
    }

    /** Asks to stop the answer of [id]; false: nobody writes one. */
    async stop(id: string): Promise<boolean> {
        const changed = await this.query("UPDATE ai_conversations SET answering_stop = 1, updated_date = updated_date WHERE id = ? AND answering_since > ?",
            [id, new Date(Date.now() - ABANDONED_MS)]);
        this.mine.get(id)?.stopper.abort();
        return Number(changed?.affectedRows ?? 0) > 0;
    }

    /**
     * The answer is ready: its question becomes a message, [write] saves what follows it and the conversation is free again.
     * null: the person deleted the conversation meanwhile (nothing is saved).
     */
    async close<T>(question: OpenQuestion, write: () => Promise<T>): Promise<T | null> {
        this.forget(question);
        return withTransaction(async (manager) => {
            const [row] = await manager.query("SELECT id FROM ai_conversations WHERE id = ? FOR UPDATE", [question.conversationId]);
            if (row === undefined) return null;
            if (question.messageId !== null) await manager.query("UPDATE ai_messages SET kind = 'message' WHERE id = ? AND kind = 'asking'", [question.messageId]);
            const written = await write();
            await manager.query(FREE, [question.conversationId]);
            return written;
        });
    }

    /** Nothing was answered, and the person knows it: the question leaves no trace (nor the conversation it opened). */
    async drop(question: OpenQuestion): Promise<void> {
        this.forget(question);
        if (question.isNew) return this.store.remove(question.conversationId);
        if (question.messageId !== null) await this.query("DELETE FROM ai_messages WHERE id = ? AND kind = 'asking'", [question.messageId]);
        await this.query(FREE, [question.conversationId]);
    }

    private forget(question: OpenQuestion): void {
        const held = this.mine.get(question.conversationId);
        if (held === undefined || held.stopper.signal !== question.stop) return;
        clearInterval(held.timer);
        this.mine.delete(question.conversationId);
    }
}

let instance: OpenQuestions | null = null;

/** The open questions of this process (one, so "Stop" finds the answer it writes). */
export function openQuestions(): OpenQuestions {
    instance ??= new OpenQuestions();
    return instance;
}

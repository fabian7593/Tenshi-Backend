import { config } from "@TenshiJS/index";
import { AIViewer, ConversationStore, HISTORY_KINDS } from "@TenshiJS/ai/memory/ConversationStore";
import { AiMessage } from "@TenshiJS/ai/entities/AiMessage";
import { FeedbackFilter, FeedbackRepository } from "@TenshiJS/ai/feedback/FeedbackRepository";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { FeedbackInput, FeedbackListQuery, FeedbackSummaryQuery, nextDay, parseDay } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { feedbackRowToResponse, feedbackToResponse, feedbackTotalsToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { summaryOwnerOf, UsageReader, usageViewOf } from "@TenshiJS/builtin/ai/services/AIRecordsService";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import type { AiConversation } from "@TenshiJS/ai/entities/AiConversation";

/*
    3.1.10, useful / not useful. The owner of a conversation says of each answer of the AI whether it was
    useful; when it was not, why (a reason of AI.FEEDBACK.REASONS) and, always, a comment if they want. Saying
    it again changes it; DELETE takes it back. Each vote keeps what wrote the answer (provider, model, level,
    prompt and its version), so the evaluations and the A/B tests of the prompts compare them.

    Who reads the counts is the same as the usage (GET /ai/feedback/summary): mine, the organization (with
    ai.usage_organization) and the platform; the models only when the readers see them (AI.USAGE.CUSTOMERS_SEE),
    the versions of the prompts only the platform. The comments are read only by the platform (GET /ai/feedback),
    never with the question or the answer: those stay in the conversation of the person.
*/
export class AIFeedbackService {
    private store: ConversationStore | null = null;
    private repository: FeedbackRepository | null = null;

    /** GET /ai/feedback/options: the reasons a person may pick and the longest comment. */
    options() {
        return { reasons: [...config.AI.FEEDBACK.REASONS], max_comment_chars: config.AI.FEEDBACK.MAX_COMMENT_CHARS };
    }

    /** PUT /ai/conversations/:id/messages/:messageId/feedback (only the owner of the conversation). */
    async put(viewer: AIViewer, conversationId: string, messageId: number, input: FeedbackInput) {
        const answer = await this.answerOf(viewer, conversationId, messageId);
        const saved = await this.feedback().put({
            messageId: answer.id, conversationId: answer.conversation_id, userId: viewer.userId, organizationId: currentOrganizationId(),
            useful: input.useful, reason: input.reason, comment: input.comment,
            origin: { provider: answer.provider, model: answer.model, tier: answer.tier, prompt_key: answer.prompt_key, prompt_version: answer.prompt_version },
        });
        return { message_id: answer.id, conversation_id: answer.conversation_id, ...feedbackToResponse(saved) };
    }

    /** DELETE /ai/conversations/:id/messages/:messageId/feedback: takes it back (deleted false: there was none). */
    async take(viewer: AIViewer, conversationId: string, messageId: number) {
        const answer = await this.answerOf(viewer, conversationId, messageId);
        return { message_id: answer.id, deleted: await this.feedback().take(answer.id, viewer.userId) };
    }

    /** GET /ai/feedback/summary: the useful and the not useful answers of a period, grouped. */
    async summary(reader: UsageReader, query: FeedbackSummaryQuery) {
        const view = usageViewOf(query.scope);
        if (query.group === "model" && !view.models) {
            throw AIRequestError.forbidden("Only the platform sees the models (AI.USAGE.CUSTOMERS_SEE is \"tiers\")");
        }
        if ((query.group === "prompt" || query.promptKey !== null) && query.scope !== "platform") {
            throw AIRequestError.invalid("The versions of the prompts are only for the scope platform", query.group === "prompt" ? "group_by" : "prompt_key", "invalid");
        }
        const filter: FeedbackFilter = { ...summaryOwnerOf(reader, query), ...this.period(query), promptKey: query.promptKey };
        const repository = this.feedback();
        const [rows, totals] = await Promise.all([repository.summary(filter, query.group), repository.totals(filter)]);
        return {
            scope: query.scope,
            group_by: query.group,
            from: query.from,
            to: query.to,
            prompt_key: query.promptKey,
            totals: feedbackTotalsToResponse(totals),
            rows: rows.map(row => ({ key: row.key, ...feedbackTotalsToResponse(row) })),
        };
    }

    /** GET /ai/feedback: what people said, the newest first, with the comments (the platform only). */
    async page(reader: UsageReader, query: FeedbackListQuery, page: number, size: number) {
        if (!reader.isPlatform) {
            throw AIRequestError.forbidden("Only the platform (the super admin) reads what people said of the answers");
        }
        const filter: FeedbackFilter = { userId: null, organizationId: null, ...this.period(query), promptKey: query.promptKey, useful: query.useful,
                                         reason: query.reason };
        const { rows, total } = await this.feedback().page(filter, page, size);
        return { data: rows.map(feedbackRowToResponse), pagination: { total, page, size, total_pages: Math.ceil(total / size) } };
    }

    /** The answer [messageId] of the conversation [conversationId] of [viewer] (404 otherwise; 400 when it is not an answer of the AI). */
    private async answerOf(viewer: AIViewer, conversationId: string, messageId: number): Promise<AiMessage> {
        const store = this.conversations();
        const conversation: AiConversation | null = await store.findOwned(conversationId, { ...viewer, isAdmin: false });
        if (conversation === null) throw AIRequestError.notFound("Conversation");
        const message = await store.messageOf(conversation.id, messageId);
        if (message === null) throw AIRequestError.notFound("Message");
        if (message.role !== "assistant" || !(HISTORY_KINDS as string[]).includes(message.kind)) {
            throw AIRequestError.invalid("Only an answer of the AI can be useful or not", "messageId", "invalid");
        }
        return message;
    }

    /** The period of a query as dates: the last day is included (the filter ends at the start of the next one). */
    private period(query: { from: string; to: string }): Pick<FeedbackFilter, "from" | "to"> {
        return { from: parseDay(query.from), to: nextDay(parseDay(query.to)!) };
    }

    private conversations(): ConversationStore {
        this.store = this.store ?? new ConversationStore();
        return this.store;
    }

    private feedback(): FeedbackRepository {
        this.repository = this.repository ?? new FeedbackRepository();
        return this.repository;
    }
}

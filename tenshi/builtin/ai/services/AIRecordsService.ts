import { AIViewer, ConversationStore } from "@TenshiJS/ai/memory/ConversationStore";
import { UsageRepository } from "@TenshiJS/ai/usage/UsageRepository";
import { conversationToResponse, totalsToResponse, usageRowToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    Reads what the AI routes saved: conversations (with the runs of agents in them) and usage.
    A user reads only their own rows; the super admin reads every row. The runs are read by
    AIRunService (GET /ai/runs, GET /ai/runs/:id).
*/
export class AIRecordsService {
    private conversations: ConversationStore | null = null;
    private usage: UsageRepository | null = null;

    async conversation(viewer: AIViewer, id: string) {
        this.conversations = this.conversations ?? new ConversationStore();
        const conversation = await this.conversations.findOwned(id, viewer);
        if (conversation === null) {
            throw AIRequestError.notFound("Conversation");
        }
        return conversationToResponse(conversation, await this.conversations.messagesOf(conversation.id));
    }

    /**
     * A page of usage rows and the totals. A user sees their own; the super admin sees everybody,
     * or one user with [filterUserId].
     */
    async usagePage(viewer: AIViewer, page: number, size: number, filterUserId: string | null) {
        this.usage = this.usage ?? new UsageRepository();
        const userId = viewer.isAdmin ? filterUserId : viewer.userId;
        const [{ rows, total }, totals] = await Promise.all([this.usage.page(userId, page, size), this.usage.totals(userId)]);
        return {
            data: { scope: userId === null ? "all" : "user", totals: totalsToResponse(totals), rows: rows.map(usageRowToResponse) },
            pagination: { total, page, size, total_pages: Math.ceil(total / size) },
        };
    }
}

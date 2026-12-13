import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import type { AICallContext } from "@TenshiJS/ai/AIClient";
import { AIChatRequest, AIChatResult } from "@TenshiJS/ai/AITypes";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { AIViewer, ConversationStore } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { ChatInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { aiTierService, AITier } from "@TenshiJS/ai/AITiers";

/*
    The sample chat with memory (POST /ai/chat). Each message is stored in the conversation of the
    user; the last AI.CHAT.HISTORY_MESSAGES messages are sent to the model with the new one.

    A conversation can only be continued by its owner (not even the super admin writes in the chats
    of others); an id of another user answers 404, like an id that does not exist.
*/


/** The system prompt of the chat in the registry of prompts (tenshi/ai/prompts/seeds/ai.chat.md). */
export const CHAT_PROMPT = "ai.chat";

export class AIChatService {
    private storeInstance: ConversationStore | null = null;

    /** Created on first use (the database is connected by then). */
    private store(): ConversationStore {
        if (this.storeInstance === null) this.storeInstance = new ConversationStore();
        return this.storeInstance;
    }

    /** The conversation to continue (owned by the user), or null for a new one. */
    private async existingConversation(viewer: AIViewer, input: ChatInput): Promise<AiConversation | null> {
        if (input.conversationId === null) {
            return null;
        }
        const conversation = await this.store().findOwned(input.conversationId, { userId: viewer.userId, isAdmin: false });
        if (conversation === null) {
            throw AIRequestError.notFound("Conversation");
        }
        return conversation;
    }

    /**
     * The request for the model: the system prompt (the prompt "ai.chat" of the registry, F2b), the
     * history (if any) and the new message; and the context of the call, with the version it used.
     */
    private async requestFor(viewer: AIViewer, conversation: AiConversation | null, message: string, tier: AITier): Promise<{ request: AIChatRequest; context: AICallContext }> {
        const history = conversation ? await this.store().history(conversation.id, config.AI.CHAT.HISTORY_MESSAGES) : [];
        const prompt = await prompts.get(CHAT_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        return {
            request: prompt.toRequest([...history, { role: "user", content: message }]),
            context: { ...prompt.context({ purpose: "chat", userId: viewer.userId }), tier },
        };
    }

    /**
     * Stores the question and the answer, and returns what the route answers. A new conversation is
     * created only now, after the model answered: a failed first call leaves no empty conversation.
     */
    private async saveAndAnswer(viewer: AIViewer, existing: AiConversation | null, message: string, result: AIChatResult, profile: string,
                                newId?: string) {
        const conversation = existing ?? await this.store().create(viewer.userId, message, profile, newId);
        await this.store().append(conversation.id, [
            { role: "user", content: message },
            // 3.1.6: an answer the person stopped is kept as it came (and stays history for the model)
            { role: "assistant", content: result.text, usage: result.usage, model: result.model, kind: result.finishReason === "stopped" ? "stopped" : "message" },
        ]);
        return {
            conversation_id: conversation.id,
            answer: result.text,
            finish_reason: result.finishReason,
            usage: usageToResponse(result.usage),
            model: result.model,
            provider: result.provider,
            latency_ms: result.latencyMs,
        };
    }

    /** 3.1.4: the profile of a chat of [tier]: the first of AI.TIERS[tier] the plan of the owner may use and the margins do not block. */
    private async profileFor(viewer: AIViewer, tier: AITier): Promise<string> {
        const tiers = aiTierService();
        return tiers.profileFor(tier, await tiers.accessOfUser(viewer.userId));
    }

    /** GET /ai/tiers: the levels of AI the plan of the owner of [viewer] may use now (never the models). */
    async tiers(viewer: AIViewer) {
        const service = aiTierService();
        const access = await service.accessOfUser(viewer.userId);
        return { plan: access.plan, tiers: await service.tiersFor(access) };
    }

    async send(viewer: AIViewer, input: ChatInput) {
        const conversation = await this.existingConversation(viewer, input);
        const profile = await this.profileFor(viewer, input.tier);
        const { request, context } = await this.requestFor(viewer, conversation, input.message, input.tier);
        const result = await getAIClient(profile).chat(request, context);
        return this.saveAndAnswer(viewer, conversation, input.message, result, profile);
    }

    /**
     * The same, with the answer streamed piece by piece to [onDelta]. 3.1.6: [stop] ends it where it is (the
     * person pressed "Stop" or closed the page): what was generated is saved and only that is charged.
     */
    async sendStream(viewer: AIViewer, input: ChatInput, onDelta: (text: string, conversationId: string) => void, stop: AbortSignal | null = null) {
        const conversation = await this.existingConversation(viewer, input);
        // The id is known before the answer (a new conversation is still created only at the end): a client that
        // stops a new conversation goes on in it
        const conversationId = conversation?.id ?? randomUUID();
        const profile = await this.profileFor(viewer, input.tier);
        const { request, context } = await this.requestFor(viewer, conversation, input.message, input.tier);
        const result = await getAIClient(profile).chatStream(stop !== null ? { ...request, signal: stop } : request, context,
            text => onDelta(text, conversationId));
        return this.saveAndAnswer(viewer, conversation, input.message, result, profile, conversationId);
    }
}

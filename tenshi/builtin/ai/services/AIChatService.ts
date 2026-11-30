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

/*
    The sample chat with memory (POST /ai/chat). Each message is stored in the conversation of the
    user; the last AI.CHAT.HISTORY_MESSAGES messages are sent to the model with the new one.

    A conversation can only be continued by its owner (not even the super admin writes in the chats
    of others); an id of another user answers 404, like an id that does not exist.
*/

/** The profile of the chat. */
export const CHAT_PROFILE = "default";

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
    private async requestFor(viewer: AIViewer, conversation: AiConversation | null, message: string): Promise<{ request: AIChatRequest; context: AICallContext }> {
        const history = conversation ? await this.store().history(conversation.id, config.AI.CHAT.HISTORY_MESSAGES) : [];
        const prompt = await prompts.get(CHAT_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        return {
            request: prompt.toRequest([...history, { role: "user", content: message }]),
            context: prompt.context({ purpose: "chat", userId: viewer.userId }),
        };
    }

    /**
     * Stores the question and the answer, and returns what the route answers. A new conversation is
     * created only now, after the model answered: a failed first call leaves no empty conversation.
     */
    private async saveAndAnswer(viewer: AIViewer, existing: AiConversation | null, message: string, result: AIChatResult) {
        const conversation = existing ?? await this.store().create(viewer.userId, message, CHAT_PROFILE);
        await this.store().append(conversation.id, [
            { role: "user", content: message },
            { role: "assistant", content: result.text, usage: result.usage, model: result.model },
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

    async send(viewer: AIViewer, input: ChatInput) {
        const conversation = await this.existingConversation(viewer, input);
        const { request, context } = await this.requestFor(viewer, conversation, input.message);
        const result = await getAIClient(CHAT_PROFILE).chat(request, context);
        return this.saveAndAnswer(viewer, conversation, input.message, result);
    }

    /** The same, with the answer streamed piece by piece to [onDelta]. */
    async sendStream(viewer: AIViewer, input: ChatInput, onDelta: (text: string) => void) {
        const conversation = await this.existingConversation(viewer, input);
        const { request, context } = await this.requestFor(viewer, conversation, input.message);
        const result = await getAIClient(CHAT_PROFILE).chatStream(request, context, onDelta);
        return this.saveAndAnswer(viewer, conversation, input.message, result);
    }
}

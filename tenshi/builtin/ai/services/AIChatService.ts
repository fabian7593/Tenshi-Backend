import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import type { AICallContext } from "@TenshiJS/ai/AIClient";
import { AIChatRequest, AIChatResult, emptyUsage } from "@TenshiJS/ai/AITypes";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { AIViewer, ConversationStore } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { ChatInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { chatCitationToResponse, usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { aiTierService, AITier } from "@TenshiJS/ai/AITiers";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { citationOf, ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { extractCitations, groundedQuestion } from "@TenshiJS/ai/rag/GroundedPrompt";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { sharingAgencyOfRequest, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { conversationSpaceOf, ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";

/*
    The sample chat with memory (POST /ai/chat). Each message is stored in the conversation of the
    user; the last AI.CHAT.HISTORY_MESSAGES messages are sent to the model with the new one.

    A conversation can only be continued by its owner (not even the super admin writes in the chats
    of others); an id of another user answers 404, like an id that does not exist.

    3.1.9, sources and attachments (module rag): with sources: true the question also reads the sources of my
    space (and the ones my agency shares with my client workspace); the attachments of the conversation are
    read always. The model gets the chunks found as numbered sources (prompt ai.chat.grounded) and cites them
    ([1], [2]); the citations the code finds are answered and kept with the message. When nothing is found
    the model is not called and nothing more is charged: the answer says it (finish_reason "no_sources") and
    the conversation does not change, so the person can add a file or ask without sources.
*/


/** The system prompt of the chat in the registry of prompts (tenshi/ai/prompts/seeds/ai.chat.md). */
export const CHAT_PROMPT = "ai.chat";

/** 3.1.9: the system prompt of a chat that reads sources or attachments (tenshi/ai/prompts/seeds/ai.chat.grounded.md). */
export const GROUNDED_CHAT_PROMPT = "ai.chat.grounded";

/** 3.1.9: the answer when the sources and the attachments have nothing about the question (the model is not called). */
export const NO_SOURCES_ANSWER = "I could not find that in your sources.";

/** The collection of the sources and attachments the chat reads. */
export const CHAT_COLLECTION = "default";

/** 3.1.9: what a question read: the chunks given to the model (none: nothing was found). null: it read nothing. */
type Grounding = { hits: RagHit[] } | null;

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
     * 3.1.9: the chunks the question reads: of the sources of my space (and my agency) when [input].sources, and of the
     * attachments of the conversation when it has some. null when it reads nothing.
     */
    private async groundingFor(viewer: AIViewer, conversationId: string | null, input: ChatInput): Promise<Grounding> {
        if (!isModuleActive("rag")) {
            if (input.sources) throw AIRequestError.invalid(`"sources" needs the module rag (MODULES.rag)`, "sources", "invalid");
            return null;
        }
        const parts: RagSearchPart[] = [];
        if (input.sources) {
            parts.push({ scope: { space: spaceOfUser(viewer.userId), collection: CHAT_COLLECTION } });
            const agencyId = await sharingAgencyOfRequest();
            if (agencyId !== null) parts.push({ scope: { space: `${ORGANIZATION_SPACE_PREFIX}${agencyId}`, collection: CHAT_COLLECTION }, agencyId });
        }
        if (conversationId !== null) {
            const space = conversationSpaceOf(conversationId);
            if (await ragService().countInSpace(space) > 0) parts.push({ scope: { space, collection: CHAT_COLLECTION }, attachment: true });
        }
        if (parts.length === 0) return null;
        const found = await ragService().searchParts(parts, input.message, config.AI.RAG.TOP_K, { purpose: "chat:sources", userId: viewer.userId });
        return { hits: found.hits };
    }

    /**
     * The request for the model: the system prompt (the prompt "ai.chat" of the registry, F2b; "ai.chat.grounded" with
     * sources), the history (if any) and the new message (with the numbered sources, 3.1.9); and the context of the
     * call, with the version it used. The history keeps the plain messages.
     */
    private async requestFor(viewer: AIViewer, conversation: AiConversation | null, message: string, tier: AITier,
                             grounding: Grounding): Promise<{ request: AIChatRequest; context: AICallContext }> {
        const history = conversation ? await this.store().history(conversation.id, config.AI.CHAT.HISTORY_MESSAGES) : [];
        const grounded = grounding !== null && grounding.hits.length > 0;
        const prompt = await prompts.get(grounded ? GROUNDED_CHAT_PROMPT : CHAT_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        const content = grounded ? groundedQuestion(message, grounding!.hits) : message;
        return {
            request: prompt.toRequest([...history, { role: "user", content }]),
            context: { ...prompt.context({ purpose: "chat", userId: viewer.userId }), tier },
        };
    }

    /**
     * Stores the question and the answer, and returns what the route answers. A new conversation is
     * created only now, after the model answered: a failed first call leaves no empty conversation.
     */
    private async saveAndAnswer(viewer: AIViewer, existing: AiConversation | null, message: string, result: AIChatResult, profile: string,
                                grounding: Grounding, context: AICallContext, newId?: string) {
        // 3.1.9: only the citations of sources it was given count (an answer that cites none is not grounded)
        const citations = grounding === null ? null
            : extractCitations(result.text, grounding.hits.length).map(n => chatCitationToResponse(citationOf(n, grounding.hits[n - 1])));
        const conversation = existing ?? await this.store().create(viewer.userId, message, profile, newId);
        const [, answerId] = await this.store().append(conversation.id, [
            { role: "user", content: message },
            // 3.1.6: an answer the person stopped is kept as it came (and stays history for the model)
            // 3.1.10: with what wrote it (provider, level, prompt and version), for its feedback
            { role: "assistant", content: result.text, usage: result.usage, model: result.model, kind: result.finishReason === "stopped" ? "stopped" : "message",
              citations, provider: result.provider, tier: context.tier ?? null, prompt: context.prompt ?? null },
        ]);
        return {
            conversation_id: conversation.id,
            // 3.1.10: the answer, to say whether it was useful (PUT /ai/conversations/:id/messages/:messageId/feedback)
            message_id: answerId,
            answer: result.text,
            finish_reason: result.finishReason,
            usage: usageToResponse(result.usage),
            model: result.model,
            provider: result.provider,
            latency_ms: result.latencyMs,
            citations: citations ?? [],
            grounded: citations === null ? null : citations.length > 0,
        };
    }

    /** 3.1.9: the answer when the sources and the attachments have nothing about the question: no model, nothing stored. */
    private nothingFound(conversation: AiConversation | null) {
        return {
            conversation_id: conversation?.id ?? null,
            message_id: null,
            answer: NO_SOURCES_ANSWER,
            finish_reason: "no_sources",
            usage: usageToResponse(emptyUsage()),
            model: null,
            provider: null,
            latency_ms: 0,
            citations: [],
            grounded: false,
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
        const grounding = await this.groundingFor(viewer, conversation?.id ?? null, input);
        if (grounding !== null && grounding.hits.length === 0) return this.nothingFound(conversation);
        const { request, context } = await this.requestFor(viewer, conversation, input.message, input.tier, grounding);
        const result = await getAIClient(profile).chat(request, context);
        return this.saveAndAnswer(viewer, conversation, input.message, result, profile, grounding, context);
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
        const grounding = await this.groundingFor(viewer, conversation?.id ?? null, input);
        // Nothing found: no piece is sent, only "done" with this answer
        if (grounding !== null && grounding.hits.length === 0) return this.nothingFound(conversation);
        const { request, context } = await this.requestFor(viewer, conversation, input.message, input.tier, grounding);
        const result = await getAIClient(profile).chatStream(stop !== null ? { ...request, signal: stop } : request, context,
            text => onDelta(text, conversationId));
        return this.saveAndAnswer(viewer, conversation, input.message, result, profile, grounding, context, conversationId);
    }
}

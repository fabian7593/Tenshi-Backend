import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import type { AICallContext } from "@TenshiJS/ai/AIClient";
import { AIChatRequest, AIChatResult, emptyUsage } from "@TenshiJS/ai/AITypes";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { AIViewer, ConversationStore, LastExchange } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { ChatInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { chatCitationToResponse, summaryOf, usageToResponse, webCitationToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { aiTierService, AITier } from "@TenshiJS/ai/AITiers";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { isAIPieceUsable } from "@TenshiJS/ai/AIFeatures";
import { AIInstructionsService } from "@TenshiJS/builtin/ai/services/AIInstructionsService";
import { citationOf, ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { extractCitations, groundedQuestion } from "@TenshiJS/ai/rag/GroundedPrompt";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { sharingAgencyOfRequest, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { AIChatContext, SummaryMade, summaryBlock } from "@TenshiJS/builtin/ai/services/AIChatContext";
import { estimateTextTokens } from "@TenshiJS/ai/AIClient";
import { conversationSpaceOf, ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { webSearchProvider, WebResult, WebSearchError } from "@TenshiJS/ai/web/WebSearch";
import { aiKnowledgeService, Knowledge } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { aiRulesService, RulesCall } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { CompanyRules, Stop } from "@TenshiJS/builtin/ai/utils/CompanyRules";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";

/*
    The sample chat with memory (POST /ai/chat). Each message is stored in the conversation of the
    user. 3.1.18: every message since the last summary is sent to the model with the new one (no silent cut); near
    the window of the model the older ones become a summary first (AIChatContext, AI.CHAT.CONTEXT), and the answer
    says it (summary: the last message it covers and its credits).

    A conversation can only be continued by its owner (not even the super admin writes in the chats
    of others); an id of another user answers 404, like an id that does not exist.

    3.1.9, sources and attachments (module rag): with sources: true the question also reads the sources of my
    space (and the ones my agency shares with my client workspace); the attachments of the conversation are
    read always. The model gets the chunks found as numbered sources (prompt ai.chat.grounded) and cites them
    ([1], [2]); the citations the code finds are answered and kept with the message. When nothing is found
    the model is not called and nothing more is charged: the answer says it (finish_reason "no_sources") and
    the conversation does not change, so the person can add a file or ask without sources.

    3.1.15, "Another answer": with regenerate the last question of the conversation is asked again, with the history
    before it. The new answer takes the place of the old one, which stays only for the record (kind "replaced").
    Each answer says the AI credits it was charged (credits), and keeps them, so a conversation shows its cost again.

    3.1.17, instructions (AI.FEATURES.INSTRUCTIONS): the ones of the space and of the person go after the system prompt,
    each in its own block (AIInstructionsService), with every question. They are input tokens, paid in every message.

    3.1.19, what the question uses (d25, AIKnowledgeService): the sources (the files of the space when it has some, and
    always the attachments), the general knowledge of the model and the web. The chunks found by meaning need at least
    AI.RAG.MIN_SIMILARITY, so a question about something else adds no tokens. The files come first as numbered sources,
    then the results of the web (each one fenced as data). With the general knowledge off the answer uses only them
    ("ai.chat.grounded"; nothing found: no model, as 3.1.9); with it on the model answers what they do not cover and
    says so ("ai.chat.blended"), or answers alone when nothing was found. The answer says what it used (knowledge).
*/


/** The system prompt of the chat in the registry of prompts (tenshi/ai/prompts/seeds/ai.chat.md). */
export const CHAT_PROMPT = "ai.chat";

/** 3.1.9: the system prompt of a chat that reads sources or attachments (tenshi/ai/prompts/seeds/ai.chat.grounded.md). */
export const GROUNDED_CHAT_PROMPT = "ai.chat.grounded";

/** 3.1.19: the system prompt when the sources come first and the model may answer the rest (ai.chat.blended.md). */
export const BLENDED_CHAT_PROMPT = "ai.chat.blended";

/** 3.1.9: the answer when the sources and the attachments have nothing about the question (the model is not called). */
export const NO_SOURCES_ANSWER = "I could not find that in your sources.";

/** The collection of the sources and attachments the chat reads. */
export const CHAT_COLLECTION = "default";

/**
 * 3.1.9: what a question read: the chunks of the files given to the model and (3.1.19) the results of the web, whether
 * it searched files at all (sources of the space with documents, or attachments), and what it may use.
 */
interface Grounding {
    hits: RagHit[];
    web: WebResult[];
    files: boolean;
    knowledge: Knowledge;
}

/** 3.1.19: how many numbered sources the model gets (files first, then the web). */
function sourceCount(grounding: Grounding): number {
    return grounding.hits.length + grounding.web.length;
}

/** 3.1.19: whether the question looked for sources (files or the web): only then an answer says whether it is grounded. */
function searched(grounding: Grounding): boolean {
    return grounding.files || grounding.knowledge.web;
}

/** 3.1.19: what an answer used, as it is stored and answered ("sources", "general", "web"). */
function kindsUsed(grounding: Grounding): string[] {
    return [...(grounding.files ? ["sources"] : []), ...(grounding.knowledge.general ? ["general"] : []), ...(grounding.knowledge.web ? ["web"] : [])];
}

/** 3.1.15: what a call asks: a new question, or the last one again (and the answer it replaces). */
interface Question {
    message: string;
    replaces: LastExchange | null;
    /** 3.1.19: the price of a search of the web the controller reserved (0: none, or free) */
    webCredits: number;
    /** 3.1.21: the credits of the check of the rules before the model (0: none, or a model that costs nothing) */
    rulesCredits: number;
}

/** 3.1.21: the rules a question follows, the language of the person (for the texts the AI answers by itself) and the check. */
interface RulesOfQuestion {
    rules: CompanyRules;
    call: RulesCall;
}

/** 3.1.19: the credits of the search of the web of [grounding] (0 when it did not search the web). */
function webCreditsOf(grounding: Grounding, credits: number): number {
    return grounding.knowledge.web ? credits : 0;
}

export class AIChatService {
    private storeInstance: ConversationStore | null = null;
    private readonly instructions = new AIInstructionsService();
    private contextInstance: AIChatContext | null = null;

    /** 3.1.18: how full a conversation is, and its summaries. */
    context(): AIChatContext {
        if (this.contextInstance === null) this.contextInstance = new AIChatContext(this.store());
        return this.contextInstance;
    }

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

    /** 3.1.15: the question of [input]: its message, or for "Another answer" the last question of [conversation]. */
    private async questionOf(conversation: AiConversation | null, input: ChatInput): Promise<Question> {
        if (!input.regenerate) return { message: input.message, replaces: null, webCredits: input.webCredits, rulesCredits: 0 };
        const last = conversation === null ? null : await this.store().lastExchange(conversation.id);
        if (last === null) {
            throw AIRequestError.invalid("The conversation has no answer to give again", "regenerate", "invalid");
        }
        return { message: last.question.content, replaces: last, webCredits: input.webCredits, rulesCredits: 0 };
    }

    /** 3.1.19: what [input] uses: resolved by the controller (it charges the web first), or now. */
    private async knowledgeOf(viewer: AIViewer, input: ChatInput): Promise<Knowledge> {
        return input.knowledge ?? aiKnowledgeService().resolve(viewer, input.use);
    }

    /**
     * 3.1.9: the chunks the question reads: of the sources of my space (and my agency) when [knowledge].sources and the
     * space has documents, and of the attachments of the conversation when it has some, about [message]; only the ones
     * found by meaning with AI.RAG.MIN_SIMILARITY (3.1.19). And the results of the web when [knowledge].web.
     */
    private async groundingFor(viewer: AIViewer, conversationId: string | null, knowledge: Knowledge, message: string,
                               stop: AbortSignal | null = null): Promise<Grounding> {
        const parts: RagSearchPart[] = [];
        if (isModuleActive("rag")) {
            if (knowledge.sources) {
                const space = spaceOfUser(viewer.userId);
                if (await ragService().countInSpace(space) > 0) parts.push({ scope: { space, collection: CHAT_COLLECTION } });
                const agencyId = await sharingAgencyOfRequest();
                if (agencyId !== null) parts.push({ scope: { space: `${ORGANIZATION_SPACE_PREFIX}${agencyId}`, collection: CHAT_COLLECTION }, agencyId });
            }
            if (conversationId !== null) {
                const space = conversationSpaceOf(conversationId);
                if (await ragService().countInSpace(space) > 0) parts.push({ scope: { space, collection: CHAT_COLLECTION }, attachment: true });
            }
        }
        const hits = parts.length === 0 ? [] : (await ragService().searchParts(parts, message, config.AI.RAG.TOP_K,
            { purpose: "chat:sources", userId: viewer.userId }, { minSimilarity: config.AI.RAG.MIN_SIMILARITY })).hits;
        return { hits, web: knowledge.web ? await this.searchWeb(message, stop) : [], files: parts.length > 0, knowledge };
    }

    /** 3.1.19: the results of the web about [message] (a search that fails answers 503: the answer never goes on without it). */
    private async searchWeb(message: string, stop: AbortSignal | null): Promise<WebResult[]> {
        const provider = webSearchProvider();
        if (provider === null) throw new AIRequestError(ConstStatusJson.SERVICE_UNAVAILABLE, "The platform has no search of the web").with({ reason: "web_failed" });
        try {
            return await provider.search(message, config.AI.WEB.RESULTS, stop !== null ? { signal: stop } : {});
        } catch (error) {
            if (error instanceof WebSearchError) {
                throw new AIRequestError(ConstStatusJson.SERVICE_UNAVAILABLE, error.message).with({ reason: "web_failed" });
            }
            throw error;
        }
    }

    /**
     * The request for the model: the system prompt (the prompt "ai.chat" of the registry, F2b; "ai.chat.grounded" with
     * sources), the history (if any) and the new message (with the numbered sources, 3.1.9); and the context of the
     * call, with the version it used. The history keeps the plain messages. 3.1.18: the history is every message after
     * the summary (which goes in the system prompt); a question that would fill the room summarizes first (summary).
     */
    private async requestFor(viewer: AIViewer, conversation: AiConversation | null, question: Question, tier: AITier,
                             grounding: Grounding, profile: string, ruled: RulesOfQuestion): Promise<{ request: AIChatRequest; context: AICallContext; summary: SummaryMade | null }> {
        const message = question.message;
        const numbered = sourceCount(grounding) > 0;
        // 3.1.19: only the sources (grounded), the sources first and the model for the rest (blended), or the model alone
        const key = !numbered ? CHAT_PROMPT : grounding.knowledge.general ? BLENDED_CHAT_PROMPT : GROUNDED_CHAT_PROMPT;
        const prompt = await prompts.get(key).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        const content = numbered ? groundedQuestion(message, grounding.hits, grounding.web) : message;
        // 3.1.17: the instructions of the space and of the person go after the prompt of the chat; 3.1.21: the rules of the
        // company go last, which nothing before them can undo (they count with the instructions for the room of the context)
        const ownInstructions = await this.instructionsOf(viewer);
        const rulesText = await aiRulesService().systemBlock(ruled.rules, ruled.call.language);
        const instructions = [ownInstructions ?? "", rulesText].filter(part => part !== "").join("\n\n");
        const base = prompt.toRequest([]).system ?? "";
        // 3.1.18: near the window the older messages become a summary first (a question never cuts them without a word)
        const extra = estimateTextTokens(content) + 4;
        if (conversation === null) this.context().firstQuestion(profile, base, instructions, extra);
        const summary = conversation === null ? null
            : await this.context().beforeQuestion(viewer, conversation, profile, tier, base, instructions, extra);
        // 3.1.15: "Another answer" sends the history before the question it asks again
        const history = conversation
            ? await this.store().history(conversation.id, conversation.summary_until_id ?? null, question.replaces?.question.id ?? null) : [];
        const request = prompt.toRequest([...history, { role: "user", content }]);
        const system = [request.system ?? "", ownInstructions ?? "", summaryBlock(conversation?.summary ?? null), rulesText].filter(part => part !== "").join("\n\n");
        return {
            request: { ...request, system },
            context: { ...prompt.context({ purpose: "chat", userId: viewer.userId }), tier, maxInputChars: this.context().windowChars(profile),
                       language: ruled.call.language },
            summary,
        };
    }

    /** 3.1.17: the instructions of the space and of the person, as they go in the system prompt (null: none, or the piece is off). */
    private async instructionsOf(viewer: AIViewer): Promise<string | null> {
        return await isAIPieceUsable("instructions", viewer.userId) ? await this.instructions.systemAddition(viewer) : null;
    }

    /** 3.1.18: one of my conversations (only its owner: a shared one or another id answers 404). */
    private async ownConversation(viewer: AIViewer, id: string): Promise<AiConversation> {
        const conversation = await this.store().findOwned(id, { userId: viewer.userId, isAdmin: false });
        if (conversation === null) throw AIRequestError.notFound("Conversation");
        return conversation;
    }

    /**
     * 3.1.18, GET /ai/conversations/:id/context: how full one of my conversations is for the model of [tier], what fills
     * it, its summary and about what summarizing it now would cost.
     */
    async contextOf(viewer: AIViewer, id: string, tier: AITier) {
        const conversation = await this.ownConversation(viewer, id);
        const profile = await this.profileFor(viewer, tier);
        const prompt = await prompts.get(CHAT_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        // 3.1.21: the rules of the company go with every question, as the instructions
        const rules = await aiRulesService().systemBlock(await aiRulesService().effective(), await languageOfUser(viewer.userId));
        const instructions = [await this.instructionsOf(viewer) ?? "", rules].filter(part => part !== "").join("\n\n");
        const measure = await this.context().measure(conversation, profile, prompt.toRequest([]).system ?? "", instructions);
        const settings = config.AI.CHAT.CONTEXT;
        return {
            conversation_id: conversation.id,
            tier,
            window: measure.window,
            reserved: measure.reserved,
            room: measure.room,
            used: measure.used,
            percent: measure.percent,
            parts: measure.parts,
            messages: measure.messages,
            summarizable: measure.summarizable,
            summary_at: settings.SUMMARY_AT,
            auto_summary: settings.AUTO_SUMMARY,
            summary_credits_estimate: await this.context().summaryCredits(conversation, measure, profile),
            summary: summaryOf(conversation),
        };
    }

    /** 3.1.18, POST /ai/conversations/:id/summarize: "Summarize and go on" by hand; answers what it cost and the context after it. */
    async summarizeConversation(viewer: AIViewer, id: string, tier: AITier) {
        const conversation = await this.ownConversation(viewer, id);
        const made = await this.context().summarize(viewer, conversation, await this.profileFor(viewer, tier), tier);
        return { ...made, context: await this.contextOf(viewer, id, tier) };
    }

    /**
     * Stores the question and the answer, and returns what the route answers. A new conversation is
     * created only now, after the model answered: a failed first call leaves no empty conversation.
     */
    private async saveAndAnswer(viewer: AIViewer, existing: AiConversation | null, question: Question, result: AIChatResult, profile: string,
                                grounding: Grounding, context: AICallContext, summary: SummaryMade | null, broke: Stop | null, newId?: string) {
        const message = question.message;
        // 3.1.19: the answer costs its model calls and the search of the web (charged when the route answers); 3.1.21: and the check
        // of the rules before the model
        const webCredits = webCreditsOf(grounding, question.webCredits);
        const credits = (result.credits ?? 0) + webCredits + question.rulesCredits;
        // 3.1.9: only the citations of sources it was given count (an answer that cites none is not grounded); 3.1.19: the
        // files first, then the web
        const files = grounding.hits.length;
        const citations = !searched(grounding) ? null
            : extractCitations(result.text, sourceCount(grounding)).map(n => n <= files
                ? chatCitationToResponse(citationOf(n, grounding.hits[n - 1])) : webCitationToResponse(n, grounding.web[n - files - 1]));
        const conversation = existing ?? await this.store().create(viewer.userId, message, profile, newId);
        // 3.1.6: an answer the person stopped is kept as it came (and stays history for the model)
        // 3.1.10: with what wrote it (provider, level, prompt and version), for its feedback; 3.1.15: and what it cost
        const answer = { role: "assistant" as const, content: result.text, usage: result.usage, model: result.model,
                         kind: result.finishReason === "stopped" ? "stopped" as const : "message" as const,
                         citations, provider: result.provider, tier: context.tier ?? null, prompt: context.prompt ?? null, credits,
                         knowledge: kindsUsed(grounding) };
        let answerId: number;
        if (question.replaces !== null) {
            // 3.1.15: the new answer first, then the old one leaves the view (a failure in between shows both, never none)
            [answerId] = await this.store().append(conversation.id, [answer]);
            await this.store().replace(conversation.id, Number(question.replaces.answer.id));
        } else {
            [, answerId] = await this.store().append(conversation.id, [{ role: "user", content: message }, answer]);
        }
        return {
            conversation_id: conversation.id,
            // 3.1.10: the answer, to say whether it was useful (PUT /ai/conversations/:id/messages/:messageId/feedback)
            message_id: answerId,
            answer: result.text,
            // 3.1.21: an answer that broke the rules became the message for out of bounds
            finish_reason: broke !== null ? "out_of_bounds" : result.finishReason,
            usage: usageToResponse(result.usage),
            model: result.model,
            provider: result.provider,
            latency_ms: result.latencyMs,
            citations: citations ?? [],
            grounded: citations === null ? null : citations.length > 0,
            // 3.1.15: the AI credits this answer was charged (3.1.19: with its search of the web, also in web_credits)
            credits,
            web_credits: webCredits,
            // 3.1.18: the older messages were summarized before this answer (the last one it covers, and its credits)
            summary,
            // 3.1.19: what the answer used ("sources" when it searched files, "general", "web")
            knowledge: kindsUsed(grounding),
            // 3.1.21: what the check of the rules cost, and the rule the answer broke (null: none)
            rules_credits: question.rulesCredits,
            stopped: broke === null ? null : { rule: broke.rule, stage: broke.stage },
        };
    }

    /** 3.1.9: the answer when the sources and the attachments have nothing about the question: no model, nothing stored. */
    private nothingFound(conversation: AiConversation | null, grounding: Grounding, question: Question) {
        const webCredits = webCreditsOf(grounding, question.webCredits);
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
            // 3.1.19: a search of the web that found nothing was still made (3.1.21: and the check of the rules)
            credits: webCredits + question.rulesCredits,
            web_credits: webCredits,
            summary: null,
            knowledge: kindsUsed(grounding),
            rules_credits: question.rulesCredits,
            stopped: null,
        };
    }

    /**
     * 3.1.21: the answer to a question the rules stopped before the model: the message for out of bounds (finish_reason
     * "out_of_bounds"), without the model nor the sources; nothing is stored and only the check is charged. The stop is recorded
     * for the owner without the text.
     */
    private async outOfBounds(viewer: AIViewer, conversation: AiConversation | null, ruled: RulesOfQuestion, stop: Stop, credits: number) {
        await aiRulesService().record(viewer, stop);
        return {
            conversation_id: conversation?.id ?? null,
            message_id: null,
            answer: await aiRulesService().messageOf(ruled.rules, ruled.call.language),
            finish_reason: "out_of_bounds",
            usage: usageToResponse(emptyUsage()),
            model: null,
            provider: null,
            latency_ms: 0,
            citations: [],
            grounded: null,
            credits,
            web_credits: 0,
            summary: null,
            knowledge: [],
            rules_credits: credits,
            stopped: { rule: stop.rule, stage: stop.stage },
        };
    }

    /** 3.1.21: the rules [viewer] follows here, and what the checks need (the profile, the level and the language). */
    private async rulesOf(viewer: AIViewer, profile: string, tier: AITier): Promise<RulesOfQuestion> {
        const [rules, language] = await Promise.all([aiRulesService().effective(), languageOfUser(viewer.userId)]);
        return { rules, call: { profile, tier, language } };
    }

    /**
     * 3.1.21: [result] after the check of the rules: an answer with a blocked word or the name of a competitor becomes the message
     * for out of bounds (recorded for the owner). The model was called: its tokens are charged.
     */
    private async keepRules(viewer: AIViewer, ruled: RulesOfQuestion, result: AIChatResult): Promise<{ result: AIChatResult; broke: Stop | null }> {
        if (result.finishReason === "stopped" || result.text === "") return { result, broke: null };
        const broke = aiRulesService().checkAnswer(ruled.rules, result.text);
        if (broke === null) return { result, broke: null };
        await aiRulesService().record(viewer, broke);
        return { result: { ...result, text: await aiRulesService().messageOf(ruled.rules, ruled.call.language), toolCalls: [] }, broke };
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
        let question = await this.questionOf(conversation, input);
        const profile = await this.profileFor(viewer, input.tier);
        const knowledge = await this.knowledgeOf(viewer, input);
        // 3.1.21: the rules of the company first: a question out of bounds never reaches the sources nor the model
        const ruled = await this.rulesOf(viewer, profile, input.tier);
        const checked = await aiRulesService().checkQuestion(viewer, ruled.rules, question.message, ruled.call);
        if (checked.stop !== null) return this.outOfBounds(viewer, conversation, ruled, checked.stop, checked.credits);
        question = { ...question, rulesCredits: checked.credits };
        const grounding = await this.groundingFor(viewer, conversation?.id ?? null, knowledge, question.message);
        if (!knowledge.general && sourceCount(grounding) === 0) return this.nothingFound(conversation, grounding, question);
        const { request, context, summary } = await this.requestFor(viewer, conversation, question, input.tier, grounding, profile, ruled);
        const kept = await this.keepRules(viewer, ruled, await getAIClient(profile).chat(request, context));
        return this.saveAndAnswer(viewer, conversation, question, kept.result, profile, grounding, context, summary, kept.broke);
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
        let question = await this.questionOf(conversation, input);
        const profile = await this.profileFor(viewer, input.tier);
        const knowledge = await this.knowledgeOf(viewer, input);
        // 3.1.21: a question out of bounds: no piece is sent, only "done" with the message for out of bounds
        const ruled = await this.rulesOf(viewer, profile, input.tier);
        const checked = await aiRulesService().checkQuestion(viewer, ruled.rules, question.message, ruled.call);
        if (checked.stop !== null) return this.outOfBounds(viewer, conversation, ruled, checked.stop, checked.credits);
        question = { ...question, rulesCredits: checked.credits };
        const grounding = await this.groundingFor(viewer, conversation?.id ?? null, knowledge, question.message, stop);
        // Nothing found (with the general knowledge off): no piece is sent, only "done" with this answer
        if (!knowledge.general && sourceCount(grounding) === 0) return this.nothingFound(conversation, grounding, question);
        const { request, context, summary } = await this.requestFor(viewer, conversation, question, input.tier, grounding, profile, ruled);
        const result = await getAIClient(profile).chatStream(stop !== null ? { ...request, signal: stop } : request, context,
            text => onDelta(text, conversationId));
        // 3.1.21: the pieces already sent are replaced by "done" when the answer broke the rules
        const kept = await this.keepRules(viewer, ruled, result);
        return this.saveAndAnswer(viewer, conversation, question, kept.result, profile, grounding, context, summary, kept.broke, conversationId);
    }
}


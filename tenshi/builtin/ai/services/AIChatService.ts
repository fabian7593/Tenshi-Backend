import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { getAIClient } from "@TenshiJS/ai/AI";
import { callTextsOf } from "@TenshiJS/ai/agents/CallTexts";
import { approvalWarning } from "@TenshiJS/ai/guardrails/TextOrigin";
import type { AICallContext } from "@TenshiJS/ai/AIClient";
import { AIChatRequest, AIChatResult, emptyUsage } from "@TenshiJS/ai/AITypes";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { AIViewer, ConversationStore, LastExchange, UsedTool } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { AIPick, ChatInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { chatCitationToResponse, runToResponse, summaryOf, toolsToResponse, usageToResponse, webCitationToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { aiTierService, AITier } from "@TenshiJS/ai/AITiers";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { isAIPieceUsable } from "@TenshiJS/ai/AIFeatures";
import { AIInstructionsService } from "@TenshiJS/builtin/ai/services/AIInstructionsService";
import { citationOf, ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { withoutFences, withoutFencesLive } from "@TenshiJS/ai/guardrails/UntrustedContent";
import { extractCitations, withoutMisplacedCitations, groundedQuestion } from "@TenshiJS/ai/rag/GroundedPrompt";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { CHAT_COLLECTION, companyFileParts, searchFiles } from "@TenshiJS/builtin/ai/utils/CompanyFiles";
import { AIChatContext, SummaryMade, summaryBlock } from "@TenshiJS/builtin/ai/services/AIChatContext";
import { estimateTextTokens } from "@TenshiJS/ai/AIClient";
import { conversationSpaceOf } from "@TenshiJS/ai/rag/RagSpace";
import { webSearchProvider, WebResult, WebSearchError } from "@TenshiJS/ai/web/WebSearch";
import { aiKnowledgeService, Knowledge } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { aiRulesService, RulesCall } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { CompanyRules, Stop } from "@TenshiJS/builtin/ai/utils/CompanyRules";
import { isSupportedLanguage, type Language } from "@TenshiJS/i18n/Languages";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { AIAppLevel } from "@TenshiJS/config/ConfigManager";
import { AgentRunService } from "@TenshiJS/ai/agents/AgentRunService";
import { aiAppService, AppAccess, AppAnswer, CHAT_RUN, toolTokens } from "@TenshiJS/builtin/ai/services/AIAppService";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { AICreditsError } from "@TenshiJS/ai/AIErrors";
import { OpenQuestion, OpenQuestionError, openQuestions } from "@TenshiJS/ai/memory/OpenQuestions";
import { translate } from "@TenshiJS/i18n/Texts";
import { systemContext } from "@TenshiJS/events/EventContext";
import type { ToolCard } from "@TenshiJS/modules/defineModule";
import type { TaskUsed } from "@TenshiJS/builtin/ai/services/AITaskService";
import { aiMemoryService, isMemoryOn, MemoryTurn } from "@TenshiJS/builtin/ai/services/AIMemoryService";
import { MemoryOrder, memoryOrderOf } from "@TenshiJS/builtin/ai/utils/AIMemoryOrder";
import { isMemoryReply, memoryCard, memoryReply, refusedCard } from "@TenshiJS/builtin/ai/utils/AIMemoryReply";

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
    AI.RAG.MIN_SIMILARITY or the words of the question, so a question about something else adds no tokens. The files come first as numbered sources,
    then the results of the web (each one fenced as data). With the general knowledge off the answer uses only them
    ("ai.chat.grounded"; nothing found: no model, as 3.1.9); with it on the model answers what they do not cover and
    says so ("ai.chat.blended"), or answers alone when nothing was found. The answer says what it used (knowledge).

    3.1.23, the chat uses the app (d28, AIAppService): with the app on, the model of the agents answers with the tools of the
    app the person may use. What reads runs while the answer is made (the events "tool" of the stream; tools in the answer).
    What changes something does not run: the question becomes a run of agents ("chat", ChatRun.ts) that begins waiting for an
    approval, with what the model did so far as its first checkpoint (finish_reason "awaiting_approval", run). The person
    approves or rejects it in the chat or in the page of the runs; the worker goes on from there, and its answer enters the
    conversation. A question of the app is checked by the rules as a task: using the app is never off topic.

    3.1.27: the question is kept from the moment it is asked (tenshi/ai/memory/OpenQuestions.ts). A person who leaves finds it in the
    list, "answering", and its answer when it ends (AI.CHAT.ON_LEAVE "finish"; "stop" ends it when they leave). What could not be
    answered leaves a note for a person who left, and nothing for one who saw the refusal.
*/


/** The system prompt of the chat in the registry of prompts (tenshi/ai/prompts/seeds/ai.chat.md). */
export const CHAT_PROMPT = "ai.chat";

/** 3.1.9: the system prompt of a chat that reads sources or attachments (tenshi/ai/prompts/seeds/ai.chat.grounded.md). */
export const GROUNDED_CHAT_PROMPT = "ai.chat.grounded";

/** 3.1.19: the system prompt when the sources come first and the model may answer the rest (ai.chat.blended.md). */
export const BLENDED_CHAT_PROMPT = "ai.chat.blended";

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

/**
 * 3.2.5 (OWASP LLM07 Misinformation): with only the sources (the general knowledge off) and AI.RAG.REQUIRE_CITATIONS,
 * an answer that cites none of them is not given as a fact: it becomes "I could not confirm that in your sources", as the
 * answers of the RAG. A stopped answer stays as it came.
 */
function confirmedOnly(result: AIChatResult, grounding: Grounding, general: boolean, language: string): AIChatResult {
    const count = sourceCount(grounding);
    if (general || count === 0 || !config.AI.RAG.REQUIRE_CITATIONS || result.finishReason === "stopped" || result.text.trim() === "") return result;
    if (extractCitations(result.text, count).length > 0) return result;
    return { ...result, text: translate(isSupportedLanguage(language) ? language : "en", "ai", "chat.unconfirmedSources") };
}

/** 3.1.19: whether the question looked for sources (files or the web): only then an answer says whether it is grounded. */
function searched(grounding: Grounding): boolean {
    return grounding.files || grounding.knowledge.web;
}

/** 3.1.19: what an answer used, as it is stored and answered ("sources", "general", "web"; 3.1.23: "app" when it called a tool). */
function kindsUsed(grounding: Grounding, tools: UsedTool[] = []): string[] {
    return [...(grounding.files ? ["sources"] : []), ...(grounding.knowledge.general ? ["general"] : []), ...(grounding.knowledge.web ? ["web"] : []),
            ...(tools.length > 0 ? ["app"] : [])];
}

/** 3.1.23: who follows an answer while it is made (the stream of the chat). */
export interface ChatLive {
    onDelta: (text: string, conversationId: string) => void;
    /** A tool of the app starts ("running") or ends ("ok", "failed"...) */
    onTool?: (name: string, status: string, conversationId: string) => void;
    /** The pieces sent so far are not the answer: it is written again */
    onRestart?: (conversationId: string) => void;
    /** Ends the answer where it is */
    stop?: AbortSignal | null;
    /** 3.1.27: the person left (the answer goes on: AI.CHAT.ON_LEAVE) */
    gone?: () => boolean;
}

/** 3.1.23: the input of the run "chat": what is needed to go on with the answer (never its texts). */
export interface ChatRunInput {
    /** The profile of the model that began the answer */
    profile: string;
    level: AIAppLevel;
    /** The prompt of the chat it used ("ai.chat", "ai.chat.blended"...) */
    prompt: string;
    general: boolean;
    conversation_id: string;
}

/** What a question sends to the model, and the prompt of the chat it used. */
interface PreparedRequest {
    request: AIChatRequest;
    context: AICallContext;
    summary: SummaryMade | null;
    promptKey: string;
}

/** 3.1.15: what a call asks: a new question, or the last one again (and the answer it replaces). */
interface Question {
    message: string;
    replaces: LastExchange | null;
    /** 3.1.19: the price of a search of the web the controller reserved (0: none, or free) */
    webCredits: number;
    /** 3.1.21: the credits of the check of the rules before the model (0: none, or a model that costs nothing) */
    rulesCredits: number;
    /** 3.1.24: the task it came from (null: the person wrote it, or it is asked again) */
    task: TaskUsed | null;
    /** 3.1.26: the cap of the run that waits for an approval (a scheduled task), or null */
    maxCredits: number | null;
    /** Phase 4: the memory across conversations of this question (null: off) */
    memory?: MemoryTurn | null;
    /** Phase 4: what the model answers: [message] without "remember that…" when the memory kept it (undefined: all of [message]) */
    asks?: string;
}

/** The title of a new conversation: its first question, or the task with its values ("Invite a person: ana@example.com"). */
/** 3.2.2: what the AI of [input] is: its level, and the model of it the person picked. */
function pickOf(input: ChatInput): AIPick {
    return { tier: input.tier, model: input.model ?? null };
}

function titleOf(question: Question): string {
    if (question.task === null) return question.message;
    const values = question.task.values.map(item => item.value).join(", ");
    return values === "" ? question.task.title : `${question.task.title}: ${values}`;
}

/** 3.1.27: a question that was not taken, as the 409 of the route: why, and the conversation where the answer is being written. */
function refusedQuestion(error: unknown): unknown {
    if (!(error instanceof OpenQuestionError)) return error;
    return AIRequestError.conflict(error.message).with(error.reason === "conversation_exists" ? { reason: error.reason }
        : { reason: error.reason, conversation_id: error.conversationId });
}

/** 3.1.21: the rules a question follows, the language of the person (for the texts the AI answers by itself) and the check. */
interface RulesOfQuestion {
    rules: CompanyRules;
    call: RulesCall;
    /** 3.1.26: the check before the model said it is one of the topics the company allows */
    checked?: boolean;
}

/** 3.1.19: the credits of the search of the web of [grounding] (0 when it did not search the web). */
function webCreditsOf(grounding: Grounding, credits: number): number {
    return grounding.knowledge.web ? credits : 0;
}

export class AIChatService {
    private storeInstance: ConversationStore | null = null;
    private readonly instructions = new AIInstructionsService();
    private contextInstance: AIChatContext | null = null;
    private runsInstance: AgentRunService | null = null;
    private readonly questions = openQuestions();

    private runs(): AgentRunService {
        this.runsInstance ??= new AgentRunService();
        return this.runsInstance;
    }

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
        if (!input.regenerate) return { message: input.message, replaces: null, webCredits: input.webCredits, rulesCredits: 0, task: input.usedTask ?? null, maxCredits: input.maxCredits ?? null };
        const last = conversation === null ? null : await this.store().lastExchange(conversation.id);
        // Phase 4: a confirmation of the memory is not an answer of the model: there is no other one
        if (last === null || isMemoryReply(last.answer.cards)) {
            throw AIRequestError.invalid("The conversation has no answer to give again", "regenerate", "invalid");
        }
        return { message: last.question.content, replaces: last, webCredits: input.webCredits, rulesCredits: 0, task: null, maxCredits: null };
    }

    /** 3.1.19: what [input] uses: resolved by the controller (it charges the web first), or now. */
    private async knowledgeOf(viewer: AIViewer, input: ChatInput): Promise<Knowledge> {
        return input.knowledge ?? aiKnowledgeService().resolve(viewer, input.use, input.tier, input.model ?? null);
    }

    /**
     * 3.1.23: what the question takes to the app (null: the app is not used, or the role of the person has no tool of it).
     * The tools and how to use them fill half the room of the model at most, so the conversation keeps the other half: a
     * model with a small window gets the tools closest to the question, and with room for none it only talks.
     */
    private async appOf(viewer: AIViewer, knowledge: Knowledge, { tier, model }: AIPick, message: string, language: Language): Promise<AppAccess | null> {
        if (!knowledge.app) return null;
        const { policy } = await aiKnowledgeService().policy();
        const tools = await aiAppService().toolsFor(viewer.userId, policy.app.level, message);
        if (tools.length === 0) return null;
        const tiers = aiTierService();
        const profile = await tiers.agentProfileFor(tier, await tiers.accessOfUser(viewer.userId), model);
        const howTo = estimateTextTokens(await aiAppService().systemBlock(viewer, language, knowledge.general));
        const fitting = await aiAppService().fitting(tools, message, Math.floor(this.context().roomOf(profile).room / 2) - howTo);
        return fitting.length === 0 ? null : { profile, level: policy.app.level, tools: fitting };
    }

    /**
     * 3.1.9: the chunks the question reads: of the sources of my space (and my agency) when [knowledge].sources and the
     * space has documents, and of the attachments of the conversation when it has some, about [message]; only the ones
     * found by meaning with AI.RAG.MIN_SIMILARITY, or with the words of the question (3.1.19). And the results of the web when [knowledge].web.
     */
    private async groundingFor(viewer: AIViewer, conversationId: string | null, knowledge: Knowledge, message: string,
                               stop: AbortSignal | null = null): Promise<Grounding> {
        const parts: RagSearchPart[] = [];
        if (knowledge.sources) parts.push(...await companyFileParts(viewer.userId));
        if (isModuleActive("rag") && conversationId !== null) {
            const space = conversationSpaceOf(conversationId);
            if (await ragService().countInSpace(space) > 0) parts.push({ scope: { space, collection: CHAT_COLLECTION }, attachment: true });
        }
        const hits = await searchFiles(parts, message, viewer.userId, "chat:sources");
        return { hits, web: knowledge.web ? await this.searchWeb(viewer, message, stop) : [], files: parts.length > 0, knowledge };
    }

    /** 3.1.19: the results of the web about [message] (a search that fails answers 503: the answer never goes on without it). */
    private async searchWeb(viewer: AIViewer, message: string, stop: AbortSignal | null): Promise<WebResult[]> {
        const provider = webSearchProvider();
        if (provider === null) throw new AIRequestError(ConstStatusJson.SERVICE_UNAVAILABLE, "The platform has no search of the web").with({ reason: "web_failed" });
        try {
            return await provider.search(message, config.AI.WEB.RESULTS, {
                language: await languageOfUser(viewer.userId), userId: viewer.userId, ...(stop !== null ? { signal: stop } : {}),
            });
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
                             grounding: Grounding, profile: string, ruled: RulesOfQuestion, app: AppAccess | null): Promise<PreparedRequest> {
        const message = question.asks ?? question.message;
        const numbered = sourceCount(grounding) > 0;
        // 3.1.19: only the sources (grounded), the sources first and the model for the rest (blended), or the model alone
        const key = !numbered ? CHAT_PROMPT : grounding.knowledge.general ? BLENDED_CHAT_PROMPT : GROUNDED_CHAT_PROMPT;
        const prompt = await prompts.get(key).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        const content = numbered ? groundedQuestion(message, grounding.hits, grounding.web) : message;
        // 3.1.17: the instructions of the space and of the person go after the prompt of the chat; 3.1.21: the rules of the
        // company go last, which nothing before them can undo (they count with the instructions for the room of the context)
        const ownInstructions = await this.instructionsOf(viewer);
        const rulesText = await aiRulesService().systemBlock(ruled.rules, ruled.call.language, ruled.checked);
        // Phase 4: what the AI remembers about the person goes after the instructions and before the rules
        const memoryText = question.memory?.block ?? "";
        const instructions = [ownInstructions ?? "", memoryText, rulesText].filter(part => part !== "").join("\n\n");
        // 3.1.23: how to use the app, after the prompt of the chat
        const appText = app === null ? "" : await aiAppService().systemBlock(viewer, ruled.call.language, grounding.knowledge.general);
        const base = [prompt.toRequest([]).system ?? "", appText].filter(part => part !== "").join("\n\n");
        // 3.1.18: near the window the older messages become a summary first (a question never cuts them without a word);
        // 3.1.23: the tools of the app go with every call too
        const extra = estimateTextTokens(content) + 4 + (app === null ? 0 : toolTokens(app.tools));
        if (conversation === null) this.context().firstQuestion(profile, base, instructions, extra);
        const summary = conversation === null ? null
            : await this.context().beforeQuestion(viewer, conversation, profile, tier, base, instructions, extra);
        // 3.1.15: "Another answer" sends the history before the question it asks again
        const history = conversation
            ? await this.store().history(conversation.id, conversation.summary_until_id ?? null, question.replaces?.question.id ?? null, app !== null) : [];
        const request = prompt.toRequest([...history, { role: "user", content }]);
        const system = [base, ownInstructions ?? "", memoryText, summaryBlock(conversation?.summary ?? null), rulesText].filter(part => part !== "").join("\n\n");
        return {
            request: { ...request, system },
            context: { ...prompt.context({ purpose: "chat", userId: viewer.userId }), tier, maxInputChars: this.context().windowChars(profile),
                       language: ruled.call.language },
            summary,
            promptKey: key,
        };
    }

    /**
     * 3.1.23: the system prompt of the run "chat" when it goes on after a decision: the same parts as the question that
     * began it, read again now (they are never stored with the run). The rules of the company are added by the worker.
     */
    async systemOfRun(userId: string, input: ChatRunInput): Promise<string> {
        const viewer: AIViewer = { userId, isAdmin: false };
        const conversation = await this.store().findOwned(input.conversation_id, viewer);
        const prompt = await prompts.get(input.prompt).render({}, { userId, role: null });
        const appText = await aiAppService().systemBlock(viewer, await languageOfUser(userId), input.general);
        const memoryText = await aiMemoryService().blockFor(viewer, input.conversation_id) ?? "";
        return [prompt.toRequest([]).system ?? "", appText, await this.instructionsOf(viewer) ?? "", memoryText, summaryBlock(conversation?.summary ?? null)]
            .filter(part => part !== "").join("\n\n");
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
     * it, its summary and about what summarizing it now would cost. 3.1.27, GET /ai/context ([id] null): the same for a
     * chat not started yet, so the person sees what is left from the beginning.
     */
    async contextOf(viewer: AIViewer, id: string | null, pick: AIPick) {
        const conversation = id === null ? null : await this.ownConversation(viewer, id);
        const profile = await this.profileFor(viewer, pick);
        const prompt = await prompts.get(CHAT_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        // 3.1.21: the rules of the company go with every question, as the instructions
        const rules = await aiRulesService().systemBlock(await aiRulesService().effective(), await languageOfUser(viewer.userId));
        const memoryText = await aiMemoryService().blockFor(viewer, conversation?.id ?? null) ?? "";
        const instructions = [await this.instructionsOf(viewer) ?? "", memoryText, rules].filter(part => part !== "").join("\n\n");
        const measure = await this.context().measure(conversation, profile, prompt.toRequest([]).system ?? "", instructions);
        const settings = config.AI.CHAT.CONTEXT;
        return {
            conversation_id: conversation?.id ?? null,
            tier: pick.tier,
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
            summary_credits_estimate: conversation === null ? 0 : await this.context().summaryCredits(conversation, measure, profile),
            summary: conversation === null ? null : summaryOf(conversation),
        };
    }

    /** 3.1.18, POST /ai/conversations/:id/summarize: "Summarize and go on" by hand; answers what it cost and the context after it. */
    async summarizeConversation(viewer: AIViewer, id: string, pick: AIPick) {
        const conversation = await this.ownConversation(viewer, id);
        const made = await this.context().summarize(viewer, conversation, await this.profileFor(viewer, pick), pick.tier);
        return { ...made, context: await this.contextOf(viewer, id, pick) };
    }

    /**
     * Stores the answer after its question ([open] keeps it since it was asked), and returns what the route answers.
     */
    private async saveAndAnswer(open: OpenQuestion, question: Question, result: AIChatResult, grounding: Grounding, context: AICallContext,
                                summary: SummaryMade | null, broke: Stop | null, inTheApp: { tools: UsedTool[]; unconfirmed: boolean; cards: ToolCard[] }) {
        const { tools, unconfirmed, cards } = inTheApp;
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
        const conversationId = open.conversationId;
        // 3.1.6: an answer the person stopped is kept as it came (and stays history for the model)
        // 3.1.10: with what wrote it (provider, level, prompt and version), for its feedback; 3.1.15: and what it cost
        const answer = { role: "assistant" as const, content: result.text, usage: result.usage, model: result.model,
                         kind: result.finishReason === "stopped" ? "stopped" as const : "message" as const,
                         citations, provider: result.provider, tier: context.tier ?? null, prompt: context.prompt ?? null, credits,
                         knowledge: kindsUsed(grounding, tools), tools, unconfirmed, cards };
        // Stopped before its first word: there is nothing to keep (the question goes back to who asked it)
        const nothing = result.finishReason === "stopped" && result.text.trim() === "";
        // (null too: the person deleted the conversation while it was answered)
        const answerId = nothing ? null : await this.questions.close(open, async () => {
            const [id] = await this.store().append(conversationId, [answer]);
            // 3.1.15: the new answer first, then the old one leaves the view (a failure in between shows both, never none)
            if (question.replaces !== null) await this.store().replace(conversationId, Number(question.replaces.answer.id));
            return id;
        });
        return {
            conversation_id: nothing && open.isNew ? null : conversationId,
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
            // 3.1.19: what the answer used ("sources" when it searched files, "general", "web"; 3.1.23: "app")
            knowledge: kindsUsed(grounding, tools),
            // 3.1.23: the tools of the app it used; run: the change that waits for an approval (null: none); unconfirmed: the answer
            // says that something was done in the app, and nothing was (the screen says so)
            tools: toolsToResponse(tools),
            run: null,
            unconfirmed,
            // 3.1.25: what the screen draws under the answer, each kind with its data ({ kind: "report", data: { query } })
            cards,
            // 3.1.21: what the check of the rules cost, and the rule the answer broke (null: none)
            rules_credits: question.rulesCredits,
            stopped: broke === null ? null : { rule: broke.rule, stage: broke.stage },
        };
    }

    /** 3.1.9: the answer when the sources and the attachments have nothing about the question: no model, nothing stored. */
    private nothingFound(conversation: AiConversation | null, grounding: Grounding, question: Question, language: Language) {
        const webCredits = webCreditsOf(grounding, question.webCredits);
        return {
            conversation_id: conversation?.id ?? null,
            message_id: null,
            answer: translate(language, "ai", "chat.noSources"),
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
            tools: [],
            unconfirmed: false,
            cards: [],
            run: null,
            rules_credits: question.rulesCredits,
            stopped: null,
        };
    }

    /**
     * 3.1.23: the model wants to change something in the app: the question becomes the run "chat", which begins waiting for
     * the approval of the person ([app] did the rest). Nothing was changed.
     */
    private async waitForApproval(viewer: AIViewer, open: OpenQuestion, question: Question, asked: AppAnswer, app: AppAccess,
                                  grounding: Grounding, prepared: PreparedRequest, context: EventContext | null) {
        const { result, tools } = asked;
        const pending = asked.pending!;
        const call = pending.pendingCall!;
        const { conversationId } = open;
        const warning = approvalWarning(pending.state);
        const detail = { ...(warning ? { warning } : {}), step: 0, agent: CHAT_RUN, tool: call.name, arguments: call.arguments, ...await callTextsOf(call.name, call.arguments, viewer.userId) };
        const input: ChatRunInput = { profile: app.profile, level: app.level, prompt: prepared.promptKey, general: grounding.knowledge.general,
                                      conversation_id: conversationId };
        const stored = await this.questions.close(open, () => this.runs().startWaiting(viewer, {
            name: CHAT_RUN, input, replaces: question.replaces === null ? null : Number(question.replaces.answer.id), conversationId,
            // A person who asks has no cap of its own, like any answer of the chat: the caps of the month and the steps of the
            // loop bound it (the default cap of the agents would pause it right after the approval, for what it read before)
            maxCredits: question.maxCredits,
        }, {
            index: 0, agent: CHAT_RUN, kind: "agent", round: 1, status: "awaiting_approval", summary: `waiting for approval of the tool ${call.name}`,
            input: question.message, output: { loop: pending.state, extraSteps: 0, pause: detail }, toolCalls: pending.toolCalls, usage: pending.usage,
            credits: result.credits ?? 0, provider: result.provider, model: result.model, durationMs: result.latencyMs, promptKey: null, promptVersion: null,
        }, detail, context ?? systemContext()));
        // The person deleted the conversation meanwhile: nothing waits
        if (stored === null) throw AIRequestError.notFound("Conversation");
        const run = runToResponse(stored);
        const webCredits = webCreditsOf(grounding, question.webCredits);
        return {
            conversation_id: conversationId,
            message_id: null,
            answer: run.pause?.message ?? "",
            finish_reason: "awaiting_approval",
            usage: usageToResponse(result.usage),
            model: result.model,
            provider: result.provider,
            latency_ms: result.latencyMs,
            citations: [],
            grounded: null,
            credits: (result.credits ?? 0) + webCredits + question.rulesCredits,
            web_credits: webCredits,
            summary: prepared.summary,
            knowledge: kindsUsed(grounding, tools),
            tools: toolsToResponse(tools),
            unconfirmed: false,
            cards: [],
            run,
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
            tools: [],
            unconfirmed: false,
            cards: [],
            run: null,
            rules_credits: credits,
            stopped: { rule: stop.rule, stage: stop.stage },
        };
    }

    /**
     * Phase 4: a message that only asks to remember something ("Remember that I buy bread on Mondays") is answered by the code, in the
     * language it is written in: kept, or why not. No rules check of the model, no sources, no web, no credits (it works without any left).
     * It is stored like any exchange, so the conversation and the model after it know it; its card says what was kept, with "Undo".
     */
    private async rememberOnly(viewer: AIViewer, open: OpenQuestion, order: MemoryOrder, tier: AITier) {
        const memory = isMemoryOn() ? await aiMemoryService().keepOrder(viewer, open.conversationId, order, await aiRulesService().effective()) : null;
        const text = memoryReply(order, memory);
        const card = memoryCard(memory, true);
        const id = await this.questions.close(open, async () =>
            (await this.store().append(open.conversationId, [{ role: "assistant", content: text, kind: "message", tier: tier ?? null, credits: 0, cards: [card] }]))[0]);
        return {
            conversation_id: open.conversationId,
            message_id: id,
            answer: text,
            finish_reason: "memory",
            usage: usageToResponse(emptyUsage()),
            model: null,
            provider: null,
            latency_ms: 0,
            citations: [],
            grounded: null,
            credits: 0,
            web_credits: 0,
            summary: null,
            knowledge: [],
            tools: [],
            unconfirmed: false,
            cards: [card],
            run: null,
            rules_credits: 0,
            stopped: null,
            memory: await aiMemoryService().linkTo(memory, id),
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

    /** 3.1.4: the profile of a chat of the level: the first of AI.TIERS[tier] the plan of the owner may use and the margins do not block (3.2.2: or the model picked). */
    private async profileFor(viewer: AIViewer, { tier, model }: AIPick): Promise<string> {
        const tiers = aiTierService();
        return tiers.profileFor(tier, await tiers.accessOfUser(viewer.userId), model, true);
    }

    /** GET /ai/tiers: the levels of AI the plan of the owner of [viewer] may use now; 3.2.2: and, only with AI.CHAT.PICKER "models", the models. */
    async tiers(viewer: AIViewer) {
        const service = aiTierService();
        const access = await service.accessOfUser(viewer.userId);
        const picker = config.AI.CHAT.PICKER;
        const models = picker !== "models" ? null : await Promise.all((await service.modelsFor(access)).map(async model =>
            ({ ...model, app: await aiAppService().worksWith(viewer.userId, model.tier, model.id) })));
        return { plan: access.plan, tiers: await service.tiersFor(access), picker, models };
    }

    async send(viewer: AIViewer, input: ChatInput) {
        return this.answerTo(viewer, input, null);
    }

    /**
     * The same, with the answer streamed piece by piece. 3.1.6: [live].stop ends it where it is (the person pressed
     * "Stop" or closed the page): what was generated is saved and only that is charged.
     */
    async sendStream(viewer: AIViewer, input: ChatInput, live: ChatLive) {
        return this.answerTo(viewer, input, live);
    }

    private async answerTo(viewer: AIViewer, input: ChatInput, live: ChatLive | null) {
        const conversation = await this.existingConversation(viewer, input);
        const question = await this.questionOf(conversation, input);
        const profile = await this.profileFor(viewer, pickOf(input));
        const open = await this.questions.open({
            userId: viewer.userId, isNew: conversation === null, message: question.replaces === null ? question.message : null, task: question.task,
            conversation: conversation ?? { id: input.newId ?? randomUUID(), title: titleOf(question), profile }, once: input.once === true,
        }).catch((error: unknown) => { throw refusedQuestion(error); });
        try {
            const answered = await this.answerOpen(viewer, input, live, conversation, question, profile, open);
            if (answered.message_id === null && answered.run === null) await this.leaveNothing(viewer, open, live, answered.answer);
            return answered;
        } catch (error) {
            await this.leaveNothing(viewer, open, live, translate(await languageOfUser(viewer.userId), "ai",
                error instanceof AICreditsError ? "chat.noCredits" : "chat.notAnswered")).catch(() => undefined);
            throw error;
        }
    }

    /** 3.1.27: [open] got no answer: a person who saw why keeps nothing; one who left finds the question and [why]. */
    private async leaveNothing(viewer: AIViewer, open: OpenQuestion, live: ChatLive | null, why: string): Promise<void> {
        if (live?.gone?.() !== true || why === "") return this.questions.drop(open);
        await this.questions.close(open, () => this.store().append(open.conversationId, [{ role: "assistant", kind: "note", content: why }]));
    }

    /** 3.1.27: stops the answer that is written in my conversation [id]; what was written is kept, and only that is charged. */
    async stopAnswer(viewer: AIViewer, id: string) {
        const conversation = await this.ownConversation(viewer, id);
        return { id: conversation.id, stopped: await this.questions.stop(conversation.id) };
    }

    private async answerOpen(viewer: AIViewer, input: ChatInput, live: ChatLive | null, conversation: AiConversation | null, asked: Question, profile: string,
                             open: OpenQuestion) {
        const { conversationId } = open;
        // "Stop" (of this request, or of the conversation) ends the answer where it is
        const stop = live?.stop ? AbortSignal.any([live.stop, open.stop]) : open.stop;
        let question = asked;
        // Phase 4: "remember that…" in a message the person wrote (not a task nor "Another answer"); when it asks nothing else, the code answers
        const fresh = !input.regenerate && question.task === null && input.ownText !== true;
        const order = fresh ? memoryOrderOf(question.message) : null;
        if (order !== null && order.rest === "") return this.rememberOnly(viewer, open, order, input.tier);
        const knowledge = await this.knowledgeOf(viewer, input);
        // 3.1.21: the rules of the company first: a question out of bounds never reaches the sources nor the model (no piece
        // is sent, only "done" with the message for out of bounds). 3.1.23: to use the app is everyday work, not another topic
        const ruled = await this.rulesOf(viewer, profile, input.tier);
        // 3.1.25: a task of the company (or of the app) without blanks is a text somebody already approved: only the words are checked
        const checked = input.ownText === true && !input.regenerate
            ? { stop: await aiRulesService().checkWords(ruled.rules, question.message), credits: 0, checked: true }
            : await aiRulesService().checkQuestion(viewer, ruled.rules, question.message, knowledge.app ? { ...ruled.call, subject: "agent_task" } : ruled.call);
        if (checked.stop !== null) return this.outOfBounds(viewer, conversation, ruled, checked.stop, checked.credits);
        // Phase 4: what the person asks to remember is kept (the question passed the rules), and their memory goes with it
        const memory = await aiMemoryService().forQuestion(viewer, conversationId, order?.rest ?? question.message, fresh, order, ruled.rules);
        // What the model answers: the question alone when the memory kept the fact (it goes with it), else all the person wrote
        const asks = order !== null && memory !== null && memory.saved.length > 0 ? order.rest : question.message;
        question = { ...question, rulesCredits: checked.credits, memory, asks };
        ruled.checked = checked.checked;
        const grounding = await this.groundingFor(viewer, conversation?.id ?? null, knowledge, asks, stop);
        const app = await this.appOf(viewer, knowledge, pickOf(input), asks, ruled.call.language);
        // Nothing found (with the general knowledge and the app off): no piece is sent, only "done" with this answer
        if (!knowledge.general && sourceCount(grounding) === 0 && app === null) return { ...this.nothingFound(conversation, grounding, question, ruled.call.language), memory: aiMemoryService().answerOf(memory) };
        const usedProfile = app?.profile ?? profile;
        const prepared = await this.requestFor(viewer, conversation, question, input.tier, grounding, usedProfile, ruled, app);
        const request = { ...prepared.request, signal: stop };
        // 3.1.25: a small model may copy the block of data it read: it never reaches the person, live nor in the answer
        const onDelta = live === null ? undefined : withoutFencesLive(text => live.onDelta(text, conversationId));
        let result: AIChatResult;
        let tools: UsedTool[] = [];
        let unconfirmed = false;
        let cards: ToolCard[] = [];
        if (app !== null) {
            const answer = await aiAppService().ask(viewer, app, asks, request, prepared.context, {
                onDelta, onTool: (name, status) => live?.onTool?.(name, status, conversationId), onRestart: () => live?.onRestart?.(conversationId),
            });
            if (answer.pending !== null) {
                return { ...await this.waitForApproval(viewer, open, question, answer, app, grounding, prepared, input.eventContext ?? null), memory: aiMemoryService().answerOf(memory) };
            }
            ({ result, tools, unconfirmed, cards } = answer);
            // A fact of the app is not in the files: the model cites it anyway when it got both
            const sources = [...grounding.hits.map(hit => hit.content), ...grounding.web.map(page => `${page.title}\n${page.snippet}`)];
            result = { ...result, text: withoutMisplacedCitations(result.text, sources, answer.outputs) };
        } else {
            const client = getAIClient(profile);
            result = onDelta ? await client.chatStream(request, prepared.context, onDelta) : await client.chat(request, prepared.context);
        }
        result = { ...result, text: withoutFences(result.text) };
        // 3.1.21: the pieces already sent are replaced by "done" when the answer broke the rules
        const kept = await this.keepRules(viewer, ruled, result);
        if (app === null && kept.broke === null) kept.result = confirmedOnly(kept.result, grounding, knowledge.general, ruled.call.language);
        const answered = await this.saveAndAnswer(open, question, kept.result, grounding, prepared.context, prepared.summary, kept.broke,
            { tools, unconfirmed: unconfirmed && kept.broke === null, cards: [...(kept.broke === null ? cards : []), ...refusedCard(memory)] });
        // Phase 4: "Remembered: …" points to the answer, and the automatic mode looks at it (not at an answer out of bounds)
        const remembered = kept.broke === null ? await aiMemoryService().afterAnswer(memory, answered.message_id, { profile: usedProfile, tier: input.tier ?? null })
            : aiMemoryService().answerOf(memory);
        return { ...answered, memory: remembered };
    }
}

let instance: AIChatService | null = null;

/** The service of the chat (the controller and the run "chat" use the same one). */
export function aiChatService(): AIChatService {
    instance ??= new AIChatService();
    return instance;
}

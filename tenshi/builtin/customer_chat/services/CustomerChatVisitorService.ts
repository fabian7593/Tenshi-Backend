import { config } from "@TenshiJS/index";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { runWithTenant, withoutTenant } from "@TenshiJS/tenancy/TenantContext";
import { Language } from "@TenshiJS/i18n/Languages";
import { getAIClient } from "@TenshiJS/ai/AI";
import { AIError } from "@TenshiJS/ai/AIErrors";
import { aiTierService } from "@TenshiJS/ai/AITiers";
import { AIMessage } from "@TenshiJS/ai/AITypes";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { extractCitations, groundedQuestion } from "@TenshiJS/ai/rag/GroundedPrompt";
import { withoutFences } from "@TenshiJS/ai/guardrails/UntrustedContent";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { consumeNamedLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { eventBus } from "@TenshiJS/events/EventBus";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { CHAT_COLLECTION } from "@TenshiJS/builtin/ai/utils/CompanyFiles";
import {
    ChatSettingsRow, ConversationRow, customerChatStore, organizationOfSpace,
} from "@TenshiJS/builtin/customer_chat/services/CustomerChatStore";
import { callerOfSpace, effectiveLimit, monthStart, ownerOfSpace, planOfSpace } from "@TenshiJS/builtin/customer_chat/services/CustomerChatAccess";
import { tellMessageLeft } from "@TenshiJS/builtin/customer_chat/services/CustomerChatNotices";
import { CustomerChatError } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatErrors";
import {
    isPublicKey, isVisitorToken, newVisitorToken, originAllowed, sightingOriginOf, visitorHashOf, withSighting,
} from "@TenshiJS/builtin/customer_chat/utils/CustomerChatOrigins";

/*
    The public door of the chat for the customers (spec 130, 5.10, d21): a visitor with no account asks, and the chat answers only from
    the sources the company chose, with the rules of the company always on. Safe by default:

        the key       public; it opens only an open chat whose plan includes it, and a message only from a listed website (or the
                      page of its own, when the company keeps it on)
        the visitor   a random token its browser keeps (only its hash is stored); short messages, no files; limits per visitor
                      and per address; CUSTOMER_CHAT.MAX_MESSAGES_PER_CONVERSATION
        the AI        the sources of this company and nothing else: no tools, no app, no reports, no memory, no instructions of the
                      people of the company. Nothing found: no model. An answer that cites nothing is not given as a fact
        the money     the company pays with its credits; no plan, no month left or no credits: a polite message, nothing charged

    When it cannot answer, the visitor may leave an email: the company is told (bell and email) and customer_chat.message_left goes
    to its webhooks.
*/

/** The prompt of the registry for the answers (tenshi/ai/prompts/seeds/customer_chat.answer.md). */
export const CUSTOMER_CHAT_PROMPT = "customer_chat.answer";

/** What the chat did with a message (customer_chat_messages.kind of the answer). */
export type AnswerKind = "answer" | "unknown" | "out_of_bounds" | "unavailable" | "limit";

/** The messages of the same conversation the model reads before the new one (the conversation, never a memory of the visitor). */
const HISTORY_MESSAGES = 6;
/** The longest answer, in tokens of the model. */
const MAX_ANSWER_TOKENS = 600;
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** Who asks: the door of a company, the website it came from, and the token of the browser (null the first time). */
export interface VisitorRequest {
    key: unknown;
    origin: string | null;
    token: unknown;
}

interface Answered {
    kind: AnswerKind;
    text: string;
    credits: number;
}

/** What the visitor reads: [n] of the sources is for the company (its files are not shown to a visitor). */
/**
 * Whether the model said that the sources do not answer (the prompt asks for the word UNKNOWN). A model that apologizes around it, or
 * cites a source while saying so, still means it: the visitor is offered to leave an email, never a polite "we do not know" as a fact.
 */
export function saysUnknown(text: string): boolean {
    return /\bUNKNOWN\b/.test(text);
}

export function forVisitor(text: string): string {
    return text.replace(/\s?\[\d{1,3}\]/g, "").replace(/[ \t]+\n/g, "\n").trim();
}

export class CustomerChatVisitorService {
    private get settings() {
        return config.CUSTOMER_CHAT;
    }

    /**
     * The settings of an open chat: a key that does not exist, a chat that is off, a plan that does not include it, or a key of the other
     * kind of SaaS (a company key in single mode) all answer the same 404, so the door tells nothing about the companies.
     */
    private async openChat(key: unknown): Promise<ChatSettingsRow> {
        const missing = () => CustomerChatError.notFound("Chat").with({ reason: "not_found" });
        if (!isPublicKey(key)) throw missing();
        const settings = await withoutTenant("customer chat: the company of a public key", () => customerChatStore().settingsByKey(key));
        if (settings === null || !settings.enabled || (organizationOfSpace(settings.space) !== null) !== isMultiTenant()) throw missing();
        const plan = await runWithTenant(organizationOfSpace(settings.space), () => planOfSpace(settings.space));
        if (!plan.included) throw missing();
        return settings;
    }

    /** The chat of [request] when it may be used from where it came (403 origin_not_allowed). */
    private async allowedChat(request: VisitorRequest): Promise<ChatSettingsRow> {
        const settings = await this.openChat(request.key);
        if (!originAllowed(settings, request.origin)) {
            throw CustomerChatError.forbidden("This chat does not open on this website").with({ reason: "origin_not_allowed" });
        }
        return settings;
    }

    /**
     * The line of [key] was opened on [origin] (the web says it, with its API key). It is noted also when the chat does not show there
     * (a website that is not in the list, a chat that is off): the screen of the company says what is missing. Never an error: the door
     * tells nothing about the companies.
     */
    async noteOpened(key: unknown, origin: string | null): Promise<void> {
        const website = sightingOriginOf(origin);
        if (website === null || !isPublicKey(key)) return;
        await withoutTenant("customer chat: where the line of a public key was opened", async () => {
            const settings = await customerChatStore().settingsByKey(key);
            const seen = settings === null ? null : withSighting(settings.seen, website, settings.origins);
            if (settings !== null && seen !== null) await customerChatStore().keepSightings(settings.space, seen);
        });
    }

    /** One message more of the visitor of [hash] in the window (429 too_many). */
    private async countVisitor(hash: string): Promise<void> {
        const limit = this.settings.RATE_LIMIT.VISITOR;
        if (!limit.ENABLED) return;
        const wait = await consumeNamedLimit("customer-chat-visitor", hash, limit.MAX_REQUESTS, limit.WINDOW_SECONDS);
        if (wait !== null) {
            throw new CustomerChatError(ConstStatusJson.TOO_MANY_REQUESTS, "Too many messages: wait a moment").with({ reason: "too_many", retry_after: wait });
        }
    }

    /**
     * GET /customer-chat/public/:key: what the widget and the page need to open (the name of the company, the greeting, the color, the
     * longest message and the websites where it may open, for the frame-ancestors of the page). Nothing else of the company.
     */
    async publicConfig(key: unknown) {
        const settings = await this.openChat(key);
        const organizationId = organizationOfSpace(settings.space);
        let name: string | null = null;
        if (organizationId !== null) {
            const [row] = await (await Database.getInstance()).query("SELECT name FROM organizations WHERE id = ?", [organizationId]);
            name = row?.name ?? null;
        }
        return {
            name, greeting: settings.greeting, color: settings.color, max_message_chars: this.settings.MAX_MESSAGE_CHARS,
            hosted_page: settings.hosted_page, origins: settings.origins,
        };
    }

    /** GET /customer-chat/public/:key/messages: the conversation of the token (to show it again after a reload). */
    async history(request: VisitorRequest) {
        const settings = await this.allowedChat(request);
        const conversation = isVisitorToken(request.token) ? await customerChatStore().conversationOfVisitor(settings.space, visitorHashOf(request.token)) : null;
        if (conversation === null) return { messages: [], email_left: false };
        const messages = await customerChatStore().messages(settings.space, conversation.id);
        return {
            messages: messages.map(message => ({ role: message.role, kind: message.kind, content: message.content, created_date: message.created_date })),
            email_left: conversation.email !== null,
        };
    }

    /** POST /customer-chat/public/:key/messages { session, message, language }: the answer, and the token to keep. */
    async ask(request: VisitorRequest, rawMessage: unknown, language: Language) {
        const settings = await this.allowedChat(request);
        if (typeof rawMessage !== "string" || rawMessage.trim() === "") throw CustomerChatError.invalid('"message" is required', "message", "required");
        const message = rawMessage.trim();
        if (message.length > this.settings.MAX_MESSAGE_CHARS) {
            throw CustomerChatError.invalid(`"message" has more than ${this.settings.MAX_MESSAGE_CHARS} characters`, "message", "too_long", { max: this.settings.MAX_MESSAGE_CHARS });
        }
        const store = customerChatStore();
        const token = isVisitorToken(request.token) ? request.token : newVisitorToken();
        const hash = visitorHashOf(token);
        await this.countVisitor(hash);
        return runWithTenant(organizationOfSpace(settings.space), async () => {
            let conversation = await store.conversationOfVisitor(settings.space, hash);
            let counted = true;
            if (conversation === null) {
                const plan = await planOfSpace(settings.space);
                const limit = effectiveLimit(plan.planLimit, settings.monthly_limit);
                counted = limit === null || (await store.countSince(settings.space, monthStart())) < limit;
                conversation = await store.createConversation(settings.space, hash, language, request.origin, counted);
            }
            const reply = (answered: Answered) => ({
                session: token, kind: answered.kind, answer: answered.text === "" ? null : answered.text,
                offer_email: answered.kind === "unknown" || answered.kind === "unavailable" || answered.kind === "limit", email_left: conversation!.email !== null,
            });
            if (conversation.messages >= this.settings.MAX_MESSAGES_PER_CONVERSATION) return reply({ kind: "limit", text: "", credits: 0 });
            await store.addMessage(conversation, "visitor", "question", message);
            // The month of the company was used up when the conversation opened: only the offer to leave an email
            const answered = counted ? await this.answer(settings, conversation, message, language) : { kind: "unavailable" as const, text: "", credits: 0 };
            await store.addMessage(conversation, "assistant", answered.kind, answered.text, answered.credits);
            return reply(answered);
        });
    }

    /** POST /customer-chat/public/:key/email { session, email }: the company is told the first time (bell, email and webhook). */
    async leaveEmail(request: VisitorRequest, rawEmail: unknown, context: EventContext) {
        const settings = await this.allowedChat(request);
        const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
        if (email === "") throw CustomerChatError.invalid('"email" is required', "email", "required");
        if (email.length > 254 || !EMAIL.test(email)) throw CustomerChatError.invalid('"email" is not an email', "email", "format");
        const store = customerChatStore();
        const conversation = isVisitorToken(request.token) ? await store.conversationOfVisitor(settings.space, visitorHashOf(request.token)) : null;
        if (conversation === null) throw CustomerChatError.notFound("Conversation").with({ reason: "no_conversation" });
        await this.countVisitor(visitorHashOf(String(request.token)));
        const first = conversation.email === null;
        await store.leaveEmail(conversation, email);
        if (first) {
            const organizationId = organizationOfSpace(settings.space);
            await runWithTenant(organizationId, async () => {
                await tellMessageLeft(settings.space);
                await eventBus.publish("customer_chat.message_left", {
                    conversationId: conversation.id, organizationId, userId: organizationId === null ? settings.space : null, context,
                });
            });
        }
        return { saved: true };
    }

    /** The answer of the chat to [message] (the visitor message is already stored). Never throws for the AI: "unavailable". */
    private async answer(settings: ChatSettingsRow, conversation: ConversationRow, message: string, language: Language): Promise<Answered> {
        const caller = callerOfSpace(settings.space);
        // No person asks: in a company the calls carry no user (the company of the tenant pays), in single mode the account pays
        const viewer = { userId: caller, isAdmin: false, role: null } as unknown as AIViewer;
        const rules = aiRulesService();
        let credits = 0;
        try {
            const tiers = aiTierService();
            const profile = await tiers.profileFor("standard", await tiers.accessOf(ownerOfSpace(settings.space)), null, true);
            const companyRules = await rules.effective();
            const checked = await rules.checkQuestion(viewer, companyRules, message, { profile, tier: "standard", language });
            credits += checked.credits;
            if (checked.stop !== null) {
                await rules.record(viewer, checked.stop);
                return { kind: "out_of_bounds", text: await rules.messageOf(companyRules, language), credits };
            }
            const hits = await this.search(settings, message, caller);
            // Nothing found: the model is not called (nothing is charged for an answer)
            if (hits.length === 0) return { kind: "unknown", text: "", credits };
            const prompt = await prompts.get(CUSTOMER_CHAT_PROMPT).render({}, { userId: caller, role: null, subject: conversation.id });
            const history = await this.historyOf(settings.space, conversation.id);
            const request = prompt.toRequest([...history, { role: "user", content: groundedQuestion(message, hits) }]);
            const system = [request.system ?? "", await rules.systemBlock(companyRules, language, checked.checked)].filter(part => part !== "").join("\n\n");
            const result = await getAIClient(profile).chat({ ...request, system, maxTokens: MAX_ANSWER_TOKENS },
                { ...prompt.context({ purpose: "customer_chat", userId: caller }), tier: "standard", language });
            credits += result.credits ?? 0;
            const text = withoutFences(result.text).trim();
            const broke = text === "" ? null : rules.checkAnswer(companyRules, text);
            if (broke !== null) {
                await rules.record(viewer, broke);
                return { kind: "out_of_bounds", text: await rules.messageOf(companyRules, language), credits };
            }
            // An answer that cites none of the sources is not given as a fact (OWASP LLM09): the visitor may leave an email
            if (text === "" || saysUnknown(text) || extractCitations(text, hits.length).length === 0) return { kind: "unknown", text: "", credits };
            return { kind: "answer", text: forVisitor(text), credits };
        } catch (error) {
            if (!(error instanceof AIError)) throw error;
            if (error.code === "guardrail") {
                // A guardrail refused it (an attempt to change the instructions, in this message or an earlier one): not a failure of the
                // chat, so the visitor reads the message of the rules, like any question out of bounds, and is not told to try again later
                const text = await rules.effective().then(own => rules.messageOf(own, language)).catch(() => "");
                if (text !== "") return { kind: "out_of_bounds", text, credits };
            }
            // No plan, no credits, a model paused, a provider down: the visitor reads a polite message, the log says why
            await insertLogBackend("customer_chat", "CustomerChatVisitorService", `The chat for the customers could not answer (${error.code}): ${error.message}`.slice(0, 500),
                503, "WARN", null, null).catch(() => undefined);
            return { kind: "unavailable", text: "", credits };
        }
    }

    /** The sources of the company it may read about [message]: its own space only, and only the chosen documents when it chose. */
    private async search(settings: ChatSettingsRow, message: string, caller: string | null): Promise<RagHit[]> {
        if (!isModuleActive("rag")) return [];
        if (settings.sources === "chosen" && settings.source_ids.length === 0) return [];
        const k = config.AI.RAG.TOP_K;
        const chosen = settings.sources === "chosen" ? new Set(settings.source_ids) : null;
        const parts: RagSearchPart[] = [{ scope: { space: settings.space, collection: CHAT_COLLECTION } }];
        const { hits } = await ragService().searchParts(parts, message, chosen === null ? k : Math.min(50, k * 5),
            { purpose: "customer_chat:search", userId: caller }, { minSimilarity: config.AI.RAG.MIN_SIMILARITY });
        return hits.filter(hit => !hit.fromAgency && !hit.attachment && (chosen === null || chosen.has(hit.documentId))).slice(0, k);
    }

    /** The last messages of this conversation that were a question and its answer (the current question is not one of them yet). */
    private async historyOf(space: string, conversationId: string): Promise<AIMessage[]> {
        const messages = await customerChatStore().messages(space, conversationId, HISTORY_MESSAGES + 1);
        // The last one is the question being answered: it goes with its sources
        return messages.slice(0, -1)
            .filter(row => row.kind === "question" || row.kind === "answer")
            .map(row => ({ role: row.role === "visitor" ? "user" as const : "assistant" as const, content: row.content }));
    }
}

let instance: CustomerChatVisitorService | null = null;

export function customerChatVisitorService(): CustomerChatVisitorService {
    instance ??= new CustomerChatVisitorService();
    return instance;
}

import { AIConfig, AI_RULES_HARMFUL } from "@TenshiJS/config/ConfigManager";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { USAGE_GROUPS, UsageGroup } from "@TenshiJS/ai/usage/UsageRepository";
import { FEEDBACK_GROUPS, FeedbackGroup } from "@TenshiJS/ai/feedback/FeedbackRepository";
import { AI_TIERS, AITier, aiTierService, tierOf } from "@TenshiJS/ai/AITiers";
import type { Knowledge, KnowledgeRequest } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import type { RulesInput } from "@TenshiJS/builtin/ai/services/AIRulesService";
import type { EventContext } from "@TenshiJS/events/TenshiEvents";
import type { ContinueInput } from "@TenshiJS/ai/agents/AgentRunService";
import type { TaskUsed } from "@TenshiJS/builtin/ai/services/AITaskService";
import { TaskRequest, readTaskRequest } from "@TenshiJS/builtin/ai/dtos/AITaskDTO";
import { ForbiddenTopic, RULE_LIMITS } from "@TenshiJS/builtin/ai/utils/CompanyRules";

/*
    Reads and checks the bodies of the AI routes. Only the listed fields are read (nothing else of
    the body reaches a model or the database), each one with its type and size, so a controller
    always receives clean input. A problem throws AIRequestError (answered 400 with its message).
*/

export interface ChatInput {
    message: string;
    conversationId: string | null;
    /** 3.1.27: the id a client chose for the new conversation (it can show it before the answer) */
    newId?: string | null;
    /** 3.1.27: refuse the question while the same one is being answered in another new conversation (a person who asked it twice) */
    once?: boolean;
    stream: boolean;
    /** 3.1.4: the level of AI ("standard" when the body does not say) */
    tier: AITier;
    /** 3.2.2: the model the person picked (AI.CHAT.PICKER "models": a profile of AI.TIERS); null or missing = the one of the level */
    model?: string | null;
    /**
     * 3.1.19: what the person asks to use: the sources of my space (the attachments of the conversation are always
     * read), the general knowledge of the model, the web and (3.1.23) the app; null when not sent (the default of the company)
     */
    use: KnowledgeRequest;
    /** 3.1.19: what the question uses, once the controller resolved it against the policy (null: the service resolves it) */
    knowledge: Knowledge | null;
    /** 3.1.19: the price of the search of the web the controller reserved (0 when none) */
    webCredits: number;
    /** 3.1.15: "Another answer" (POST /ai/conversations/:id/regenerate): the last question of the conversation again, no message */
    regenerate: boolean;
    /** 3.1.23: who asks, for the audit of a change that waits for an approval (set by the controller) */
    eventContext?: EventContext | null;
    /** 3.1.24: the task the body asks for instead of a message ({ id, values }); the controller writes its question */
    task?: TaskRequest | null;
    /** 3.1.24: what the conversation keeps of that task (set by the controller) */
    usedTask?: TaskUsed | null;
    /** 3.1.25: the message is the text of a task of the app or of the company, nothing of the person (set by the controller) */
    ownText?: boolean;
    /** 3.1.26: the cap of credits of the run that waits for an approval, when this question has one (a scheduled task) */
    maxCredits?: number | null;
}

/** 3.1.9: POST /ai/conversations/:id/attachments { source, text } | { extraction_id }, title? */
export interface AttachmentInput {
    extractionId: number | null;
    source: string | null;
    text: string | null;
    title: string | null;
}

export interface EmbedInput {
    texts: string[];
}

export interface AgentRunInput {
    text: string;
    maxWords: number;
    keywords: string[];
    useCritic: boolean;
}

/** A required text of at most [maxChars] characters (trimmed). */
export function requiredText(body: any, field: string, maxChars: number): string {
    const value = body?.[field];
    if (typeof value !== "string" || value.trim() === "") {
        throw AIRequestError.invalid(`"${field}" is required and must be a text`, field, value === undefined || value === null || (typeof value === "string" && value.trim() === "") ? "required" : "invalid");
    }
    if (value.length > maxChars) {
        throw AIRequestError.invalid(`"${field}" is longer than ${maxChars} characters`, field, "too_long", { max: maxChars });
    }
    return value.trim();
}

/** 3.1.7: the new title of a conversation (1 to 200 characters; the spaces in a row become one). */
export function readConversationTitle(body: any): string {
    return requiredText(body, "title", 200).replace(/\s+/g, " ");
}

/** An optional text (default when missing), at most [maxChars] characters. */
export function optionalText(body: any, field: string, maxChars: number, fallback: string): string {
    const value = body?.[field];
    if (value === undefined || value === null || value === "") return fallback;
    if (typeof value !== "string") throw AIRequestError.invalid(`"${field}" must be a text`, field, "invalid");
    if (value.length > maxChars) throw AIRequestError.invalid(`"${field}" is longer than ${maxChars} characters`, field, "too_long", { max: maxChars });
    return value.trim();
}

/** An optional integer between [min] and [max] (null when missing). */
export function optionalInteger(body: any, field: string, min: number, max: number): number | null {
    const value = body?.[field];
    if (value === undefined || value === null || value === "") return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
        throw AIRequestError.invalid(`"${field}" must be an integer between ${min} and ${max}`, field, "out_of_range", { min, max });
    }
    return number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function readChatInput(body: any, ai: AIConfig): ChatInput {
    const conversationId = optionalText(body, "conversation_id", 36, "");
    const newId = optionalText(body, "new_conversation_id", 36, "").toLowerCase();
    if (newId !== "" && (conversationId !== "" || !UUID.test(newId))) {
        throw AIRequestError.invalid(`"new_conversation_id" is a UUID of your own for a new conversation (without "conversation_id")`, "new_conversation_id", "invalid");
    }
    const task = readTaskRequest(body);
    return {
        newId: newId === "" ? null : newId,
        once: true,
        message: task === null ? requiredText(body, "message", ai.LIMITS.MAX_INPUT_CHARS) : "",
        task,
        conversationId: conversationId === "" ? null : conversationId,
        stream: body?.stream === true,
        ...readPick(body, ai),
        use: readKnowledgeRequest(body),
        knowledge: null,
        webCredits: 0,
        regenerate: false,
    };
}

/**
 * 3.1.15: POST /ai/conversations/:id/regenerate { stream?, tier?, model?, sources?, general?, web? }, "Another answer": the last question of the
 * conversation [conversationId] again. It has no message: the question is the one already asked.
 */
export function readRegenerateInput(body: any, conversationId: string, ai: AIConfig): ChatInput {
    return {
        message: "",
        conversationId,
        stream: body?.stream === true,
        ...readPick(body, ai),
        use: readKnowledgeRequest(body),
        knowledge: null,
        webCredits: 0,
        regenerate: true,
    };
}

/** 3.1.19: sources, general, web and (3.1.23) app of the body: true, false, or null when missing (the default of the company). */
function readKnowledgeRequest(body: any): KnowledgeRequest {
    const read = (field: string): boolean | null => body?.[field] === undefined || body?.[field] === null ? null : optionalBoolean(body, field, false);
    return { sources: read("sources"), general: read("general"), web: read("web"), app: read("app") };
}

/** An optional boolean (default when missing); anything else than true or false is refused. */
function optionalBoolean(body: any, field: string, fallback: boolean): boolean {
    const value = body?.[field];
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "boolean") throw AIRequestError.invalid(`"${field}" must be true or false`, field, "invalid");
    return value;
}

/** 3.1.9: the file of an attachment: a text with its name, or a finished text extraction (module uploads). */
export function readAttachmentInput(body: any, ai: AIConfig): AttachmentInput {
    const extractionId = optionalInteger(body, "extraction_id", 1, 2_147_483_647);
    const title = optionalText(body, "title", 250, "");
    if (extractionId !== null) {
        if (body?.text !== undefined) throw AIRequestError.invalid(`send "text" or "extraction_id", not both`, "text", "invalid");
        return { extractionId, source: null, text: null, title: title === "" ? null : title };
    }
    return { extractionId: null, source: requiredText(body, "source", 350), text: requiredText(body, "text", ai.LIMITS.MAX_DOCUMENT_CHARS),
             title: title === "" ? null : title };
}

/** 3.1.9: POST /ai/conversations { title? }: the title of a new empty conversation ("Conversation" when missing). */
export function readNewConversationTitle(body: any): string {
    return optionalText(body, "title", 200, "Conversation").replace(/\s+/g, " ") || "Conversation";
}

/** 3.1.4: the level of AI of a request ("standard" when missing). */
export function readTier(body: any): AITier {
    const tier = tierOf(body?.tier);
    if (tier === null) throw AIRequestError.invalid(`"tier" must be one of ${AI_TIERS.join(", ")}`, "tier", "invalid", { allowed: AI_TIERS.join(", ") });
    return tier;
}

/** 3.2.2: what the AI of a question of the chat is: a level, and the model of it the person picked (null: the one of the level). */
export interface AIPick {
    tier: AITier;
    model: string | null;
}

/**
 * 3.2.2: the level or the model of a question. A model may only be picked with AI.CHAT.PICKER "models", and only one of
 * AI.TIERS: a name of any other profile never reaches a model (its level is the one that lists it, whatever "tier" says).
 */
export function readPick(body: any, ai: AIConfig): AIPick {
    const model = optionalText(body, "model", 100, "");
    if (model === "") return { tier: readTier(body), model: null };
    const tier = ai.CHAT.PICKER === "models" ? aiTierService().tierOfModel(model) : null;
    if (tier === null) {
        throw AIRequestError.invalid(ai.CHAT.PICKER === "models" ? `"model" must be one of the models of GET /ai/tiers`
            : `The model is not picked here (AI.CHAT.PICKER is "tiers"): send "tier"`, "model", "invalid");
    }
    return { tier, model };
}

export function readEmbedInput(body: any, ai: AIConfig): EmbedInput {
    const texts = body?.texts;
    if (!Array.isArray(texts) || texts.length === 0) {
        throw AIRequestError.invalid(`"texts" is required and must be a list of texts`, "texts", texts === undefined ? "required" : "invalid");
    }
    if (texts.length > ai.LIMITS.MAX_EMBED_TEXTS) {
        throw AIRequestError.invalid(`"texts" has more than ${ai.LIMITS.MAX_EMBED_TEXTS} items (AI.LIMITS.MAX_EMBED_TEXTS)`, "texts", "too_long", { max: ai.LIMITS.MAX_EMBED_TEXTS });
    }
    return { texts: texts.map((_, index) => requiredText(texts, String(index), ai.LIMITS.MAX_INPUT_CHARS)) };
}

/** POST /ai/runs { agent, input, conversation_id? }: which agent run, its input (its own checks read it) and the conversation. */
export interface RunStartInput {
    agent: string;
    input: unknown;
    conversationId: string | null;
    /** 3.1.22: the cap of credits of the run (null: none) */
    maxCredits: number | null;
    /** 3.1.27: start it although the same work is being done now */
    again: boolean;
    /** 3.1.27: what it may look in: sources, general and web as in the chat (a missing one takes the default of the company) */
    use: KnowledgeRequest;
}

/** 3.1.22: "max_credits" of [body]: a whole number from 1 to [max] (absent: [fallback], where 0 means none). */
function readMaxCredits(body: any, fallback: number, max: number, required: boolean): number | null {
    const raw = body?.max_credits;
    if (raw === undefined || raw === null) {
        if (required) throw AIRequestError.invalid(`"max_credits" is required`, "max_credits", "required");
        return fallback > 0 ? Math.min(fallback, max) : null;
    }
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > max) {
        throw AIRequestError.invalid(`"max_credits" must be a whole number from 1 to ${max}`, "max_credits", "invalid");
    }
    return raw;
}

export function readRunStartInput(body: any, agents: { DEFAULT_MAX_CREDITS: number; MAX_CREDITS: number }): RunStartInput {
    const agent = requiredText(body, "agent", 100);
    const input = body?.input ?? {};
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
        throw AIRequestError.invalid(`"input" must be an object with the input of the agent run`, "input", "invalid");
    }
    const conversationId = optionalText(body, "conversation_id", 36, "");
    return { agent, input, conversationId: conversationId === "" ? null : conversationId,
             maxCredits: readMaxCredits(body, agents.DEFAULT_MAX_CREDITS, agents.MAX_CREDITS, false), again: body?.again === true,
             // The app is not a choice here: an agent that works in it always does
             use: { ...readKnowledgeRequest(body), app: null } };
}

/** POST /ai/runs/:id/continue { approve?, changes?, answer? } (the service says which one the pause needs). */
export function readContinueInput(body: any, maxCredits: number = 100000): ContinueInput {
    const input: ContinueInput = {};
    // 3.1.22: a pause at the cap of the run goes on with a higher one
    if (body?.max_credits !== undefined) input.maxCredits = readMaxCredits(body, 0, maxCredits, true) as number;
    if (body?.approve !== undefined) {
        if (typeof body.approve !== "boolean") throw AIRequestError.invalid(`"approve" must be true or false`, "approve", "invalid");
        input.approve = body.approve;
    }
    if (body?.changes !== undefined) {
        if (typeof body.changes !== "string") throw AIRequestError.invalid(`"changes" must be a text`, "changes", "invalid");
        input.changes = body.changes;
    }
    if (body?.answer !== undefined) {
        if (typeof body.answer !== "string") throw AIRequestError.invalid(`"answer" must be a text`, "answer", "invalid");
        input.answer = body.answer;
    }
    return input;
}

export function readAgentRunInput(body: any, ai: AIConfig): AgentRunInput {
    const keywords = body?.keywords ?? [];
    if (!Array.isArray(keywords) || keywords.length > 10 || keywords.some(k => typeof k !== "string" || k.trim() === "" || k.length > 50)) {
        throw AIRequestError.invalid(`"keywords" must be a list of at most 10 short texts`, "keywords", "invalid");
    }
    return {
        text: requiredText(body, "text", ai.LIMITS.MAX_INPUT_CHARS),
        maxWords: optionalInteger(body, "max_words", 10, 400) ?? 80,
        keywords: keywords.map((keyword: string) => keyword.trim()),
        useCritic: body?.use_critic === true,
    };
}

//*************************************** */
//   GET /ai/usage/summary
//*************************************** */

/** Whose usage a summary reads: my own, my active organization, or the whole platform. */
export const USAGE_SCOPES = ["mine", "organization", "platform"] as const;
export type UsageScope = typeof USAGE_SCOPES[number];

/** The longest period of one summary, in days (a year, leap years included). */
export const USAGE_SUMMARY_MAX_DAYS = 366;

export interface UsageSummaryQuery {
    scope: UsageScope;
    group: UsageGroup;
    /**
     * The first and the last day of the period (both included), as YYYY-MM-DD. They are days of the
     * clock of the server, the same clock that writes created_date (a server in UTC: days in UTC).
     */
    from: string;
    to: string;
    /** Only this person (the scopes organization and platform) */
    userId: string | null;
}

const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of the day [text] (YYYY-MM-DD) on the clock of the server, or null when it is not a real day ("2026-02-30"). */
export function parseDay(text: string): Date | null {
    if (!DAY_FORMAT.test(text)) return null;
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/** The start of the day after [date] (a calendar day, also on the days the clock changes). */
export function nextDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

/** [date] as YYYY-MM-DD on the clock of the server. */
export function dayOf(date: Date): string {
    const twoDigits = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** How many days go from [from] to [to], both included (counted on the calendar, never in hours). */
function daysBetween(from: string, to: string): number {
    const calendarDay = (text: string) => {
        const [year, month, day] = text.split("-").map(Number);
        return Date.UTC(year, month - 1, day) / DAY_MS;
    };
    return calendarDay(to) - calendarDay(from) + 1;
}

/** One of [allowed], or [fallback] when the query does not have it; anything else is a 400. */
function oneOf<T extends string>(query: any, field: string, allowed: readonly T[], fallback: T): T {
    const value = query?.[field];
    if (value === undefined || value === "") return fallback;
    if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
        throw AIRequestError.invalid(`${field} must be one of ${allowed.join(", ")}`, field, "invalid", { allowed: allowed.join(",") });
    }
    return value as T;
}

/**
 * The query of GET /ai/usage/summary. Without dates it is this month until today. The period
 * is at most USAGE_SUMMARY_MAX_DAYS long; [today] is a parameter so the tests can fix it.
 */
export function readUsageSummaryQuery(query: any, today: Date = new Date()): UsageSummaryQuery {
    return { ...readSummaryPeriod(query, today), group: oneOf(query, "group_by", USAGE_GROUPS, "day") };
}

/** The scope, the period and the person of a summary (GET /ai/usage/summary, GET /ai/feedback/summary). */
function readSummaryPeriod(query: any, today: Date): Omit<UsageSummaryQuery, "group"> {
    const scope = oneOf(query, "scope", USAGE_SCOPES, "mine");
    const todayText = dayOf(today);
    const from = readDay(query, "from", `${todayText.slice(0, 8)}01`);
    const to = readDay(query, "to", todayText);
    const days = daysBetween(from, to);
    if (days < 1) {
        throw AIRequestError.invalid("from must be the same day as to or before it", "from", "invalid");
    }
    if (days > USAGE_SUMMARY_MAX_DAYS) {
        throw AIRequestError.invalid(`The period is at most ${USAGE_SUMMARY_MAX_DAYS} days`, "to", "out_of_range", { max: USAGE_SUMMARY_MAX_DAYS });
    }
    const userId = typeof query?.user_id === "string" && query.user_id.trim() !== "" ? query.user_id.trim().slice(0, 100) : null;
    return { scope, from, to, userId };
}

/** 3.1.13: what the search by meaning looks for, and how many of each kind (sources, conversations). */
export interface SearchQuery {
    q: string;
    limit: number;
}

/** 3.1.13: the most a query of the search may say, and the most hits of each kind. */
export const SEARCH_QUERY_MAX_CHARS = 300;
export const SEARCH_MAX_LIMIT = 20;

/** 3.1.13: the query of GET /ai/search (?q=&limit=; 5 of each kind by default). */
export function readSearchQuery(query: any): SearchQuery {
    const limit = optionalInteger(query, "limit", 1, SEARCH_MAX_LIMIT);
    return { q: requiredText(query, "q", SEARCH_QUERY_MAX_CHARS).replace(/\s+/g, " "), limit: limit ?? 5 };
}

/** 3.1.12: what fills a form with AI: what the person describes, the values already written and the level of AI. */
export interface FormCompleteInput {
    description: string;
    values: Record<string, unknown> | null;
    tier: AITier;
}

/** 3.1.12: the most a description of a form may say. */
export const FORM_DESCRIPTION_MAX_CHARS = 4000;

/** 3.1.12: the body of POST /ai/forms/:id/complete. */
export function readFormCompleteInput(body: any): FormCompleteInput {
    const values = body?.values;
    if (values !== undefined && values !== null && (typeof values !== "object" || Array.isArray(values))) {
        throw AIRequestError.invalid('"values" must be an object: the values already written, by field', "values", "invalid");
    }
    return { description: requiredText(body, "description", FORM_DESCRIPTION_MAX_CHARS), values: values ?? null, tier: readTier(body) };
}

/** 3.1.11: who reads a conversation besides its owner, and the people when it is "people". */
export interface ShareInput {
    audience: "none" | "organization" | "people";
    userIds: string[];
}

/** 3.1.11: the body of PUT /ai/conversations/:id/share. user_ids only (and required) for "people". */
export function readShareInput(body: any): ShareInput {
    const audience = oneOf(body, "audience", ["none", "organization", "people"] as const, "none");
    if (body?.audience === undefined || body?.audience === "") {
        throw AIRequestError.invalid('"audience" is required: none, organization or people', "audience", "required");
    }
    const raw = body?.user_ids;
    if (audience !== "people") {
        if (raw !== undefined && raw !== null && !(Array.isArray(raw) && raw.length === 0)) {
            throw AIRequestError.invalid('"user_ids" is only for the audience people', "user_ids", "invalid");
        }
        return { audience, userIds: [] };
    }
    if (!Array.isArray(raw) || raw.length === 0) {
        throw AIRequestError.invalid('"user_ids" is required for the audience people: the members to share with', "user_ids", "required");
    }
    if (raw.some(id => (typeof id !== "string" && typeof id !== "number") || String(id).trim() === "" || String(id).length > 100)) {
        throw AIRequestError.invalid('"user_ids" must be a list of user ids', "user_ids", "invalid");
    }
    return { audience, userIds: raw.map(id => String(id).trim()) };
}

/** 3.1.17, PUT /ai/instructions: whose instructions, their text (empty removes them) and whether an agency shares them. */
export interface InstructionsInput {
    scope: "space" | "person";
    text: string;
    /** An agency only: whether its client workspaces follow them (null: as it was) */
    sharedWithClients: boolean | null;
}

/** The body of PUT /ai/instructions. The length of the text is checked by the service, against the limit of its scope. */
export function readInstructionsInput(body: any): InstructionsInput {
    if (body?.scope === undefined || body?.scope === null || body?.scope === "") {
        throw AIRequestError.invalid('"scope" is required: space or person', "scope", "required");
    }
    const scope = oneOf(body, "scope", ["space", "person"] as const, "person");
    const raw = body?.text;
    if (raw === undefined || raw === null) throw AIRequestError.invalid('"text" is required (empty removes the instructions)', "text", "required");
    if (typeof raw !== "string") throw AIRequestError.invalid('"text" must be a text', "text", "invalid");
    const sharedWithClients = body?.shared_with_clients === undefined || body?.shared_with_clients === null
        ? null : optionalBoolean(body, "shared_with_clients", false);
    if (scope === "person" && sharedWithClients !== null) {
        throw AIRequestError.invalid('"shared_with_clients" is only for the instructions of a space', "shared_with_clients", "invalid");
    }
    return { scope, text: raw.replace(/\r\n/g, "\n").trim(), sharedWithClients };
}

/** 3.1.10: what a person says of an answer: useful or not, why (only when it was not) and a comment. */
export interface FeedbackInput {
    useful: boolean;
    reason: string | null;
    comment: string | null;
}

/** 3.1.10: the body of PUT /ai/conversations/:id/messages/:messageId/feedback. The reason is one of AI.FEEDBACK.REASONS. */
export function readFeedbackInput(body: any, ai: AIConfig): FeedbackInput {
    const useful = body?.useful;
    if (typeof useful !== "boolean") {
        throw AIRequestError.invalid('"useful" is required and must be true or false', "useful", useful === undefined || useful === null ? "required" : "invalid");
    }
    const reason = optionalText(body, "reason", 30, "");
    if (reason !== "" && useful) {
        throw AIRequestError.invalid('"reason" is only for an answer that was not useful', "reason", "invalid");
    }
    if (reason !== "" && !ai.FEEDBACK.REASONS.includes(reason)) {
        throw AIRequestError.invalid(`"reason" must be one of ${ai.FEEDBACK.REASONS.join(", ")}`, "reason", "invalid", { allowed: ai.FEEDBACK.REASONS.join(",") });
    }
    const comment = optionalText(body, "comment", ai.FEEDBACK.MAX_COMMENT_CHARS, "");
    return { useful, reason: reason === "" ? null : reason, comment: comment === "" ? null : comment };
}

/** 3.1.10: the query of GET /ai/feedback/summary: the scope and the period of the usage, a group and one prompt. */
export interface FeedbackSummaryQuery extends Omit<UsageSummaryQuery, "group"> {
    group: FeedbackGroup;
    /** Only the answers of this prompt (prompt_key), every version */
    promptKey: string | null;
}

export function readFeedbackSummaryQuery(query: any, today: Date = new Date()): FeedbackSummaryQuery {
    return { ...readSummaryPeriod(query, today), group: oneOf(query, "group_by", FEEDBACK_GROUPS, "day"), promptKey: readPromptKey(query) };
}

/** 3.1.10: the filters of GET /ai/feedback (the platform): the period, useful or not, a reason, a prompt. */
export interface FeedbackListQuery {
    from: string;
    to: string;
    useful: boolean | null;
    reason: string | null;
    promptKey: string | null;
}

export function readFeedbackListQuery(query: any, today: Date = new Date()): FeedbackListQuery {
    const { from, to } = readSummaryPeriod(query, today);
    const useful = oneOf(query, "useful", ["true", "false", "any"] as const, "any");
    const reason = typeof query?.reason === "string" && query.reason.trim() !== "" ? query.reason.trim().slice(0, 30) : null;
    return { from, to, useful: useful === "any" ? null : useful === "true", reason, promptKey: readPromptKey(query) };
}

function readPromptKey(query: any): string | null {
    return typeof query?.prompt_key === "string" && query.prompt_key.trim() !== "" ? query.prompt_key.trim().slice(0, 150) : null;
}

function readDay(query: any, field: string, fallback: string): string {
    const value = query?.[field];
    if (value === undefined || value === "") return fallback;
    if (typeof value !== "string" || parseDay(value) === null) {
        throw AIRequestError.invalid(`${field} must be a day written YYYY-MM-DD`, field, "format", { format: "YYYY-MM-DD" });
    }
    return value;
}

/** 3.1.21: a list of short texts of PUT /ai/rules: each one trimmed and one line, without empty ones nor repeats (case aside). */
function textListOf(body: any, field: string, maxItems: number, maxChars: number): string[] {
    const value = body?.[field];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw AIRequestError.invalid(`"${field}" must be a list of texts`, field, "invalid");
    const seen = new Set<string>();
    const list: string[] = [];
    for (const [index, item] of value.entries()) {
        if (typeof item !== "string") throw AIRequestError.invalid(`"${field}" must be a list of texts`, `${field}.${index}`, "invalid");
        const text = item.replace(/\s+/g, " ").trim();
        if (text.length > maxChars) {
            throw AIRequestError.invalid(`An item of "${field}" is longer than ${maxChars} characters`, `${field}.${index}`, "too_long", { max: maxChars });
        }
        if (text === "" || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        list.push(text);
    }
    if (list.length > maxItems) throw AIRequestError.invalid(`"${field}" has more than ${maxItems} items`, field, "too_long", { max: maxItems });
    return list;
}

/** 3.1.21: one line of PUT /ai/rules (the spaces and the new lines become one space). */
function lineOf(body: any, field: string, maxChars: number): string {
    const value = body?.[field];
    if (value !== undefined && value !== null && typeof value !== "string") throw AIRequestError.invalid(`"${field}" must be a text`, field, "invalid");
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    if (text.length > maxChars) throw AIRequestError.invalid(`"${field}" is longer than ${maxChars} characters`, field, "too_long", { max: maxChars });
    return text;
}

/** 3.1.21: the body of PUT /ai/rules (every rule is sent: a missing one is empty, or off for a switch). */
export function readRulesInput(body: any): RulesInput {
    const topicsRaw = body?.forbidden_topics;
    if (topicsRaw !== undefined && topicsRaw !== null && !Array.isArray(topicsRaw)) {
        throw AIRequestError.invalid('"forbidden_topics" must be a list of { name, example }', "forbidden_topics", "invalid");
    }
    const topics: ForbiddenTopic[] = [];
    const names = new Set<string>();
    for (const [index, topic] of (Array.isArray(topicsRaw) ? topicsRaw : []).entries()) {
        if (topic === null || typeof topic !== "object") {
            throw AIRequestError.invalid('"forbidden_topics" must be a list of { name, example }', `forbidden_topics.${index}`, "invalid");
        }
        const name = lineOf(topic, "name", RULE_LIMITS.TOPIC_NAME_CHARS);
        const example = lineOf(topic, "example", RULE_LIMITS.TOPIC_EXAMPLE_CHARS);
        if (name === "") {
            if (example === "") continue;
            throw AIRequestError.invalid("A forbidden topic needs its name", `forbidden_topics.${index}.name`, "required");
        }
        if (names.has(name.toLowerCase())) continue;
        names.add(name.toLowerCase());
        topics.push({ name, example });
    }
    if (topics.length > RULE_LIMITS.TOPICS) {
        throw AIRequestError.invalid(`"forbidden_topics" has more than ${RULE_LIMITS.TOPICS} items`, "forbidden_topics", "too_long", { max: RULE_LIMITS.TOPICS });
    }
    const harmful = body?.harmful === undefined || body?.harmful === null || body?.harmful === "" ? "standard" : body.harmful;
    if (!(AI_RULES_HARMFUL as readonly string[]).includes(harmful)) {
        throw AIRequestError.invalid(`"harmful" must be one of ${AI_RULES_HARMFUL.join(", ")}`, "harmful", "invalid");
    }
    const sharedWithClients = body?.shared_with_clients === undefined || body?.shared_with_clients === null
        ? null : optionalBoolean(body, "shared_with_clients", false);
    return {
        rules: {
            business: lineOf(body, "business", RULE_LIMITS.BUSINESS_CHARS),
            // Left out, it is on: the AI of a company never opens to any topic by mistake
            onlyWork: optionalBoolean(body, "only_work", true),
            competitors: textListOf(body, "competitors", RULE_LIMITS.COMPETITORS, RULE_LIMITS.COMPETITOR_CHARS),
            speakWell: optionalBoolean(body, "speak_well", false),
            forbiddenTopics: topics,
            blockedWords: textListOf(body, "blocked_words", RULE_LIMITS.WORDS, RULE_LIMITS.WORD_CHARS),
            noPromises: optionalBoolean(body, "no_promises", false),
            harmful,
            message: lineOf(body, "message", RULE_LIMITS.MESSAGE_CHARS),
        },
        sharedWithClients,
    };
}

/** 3.1.21: the query of GET /ai/rules/stopped: the last days (1 to 365, 30 by default) and a page (limit 1 to 200, 50 by default). */
export function readStoppedQuery(query: any): { days: number; limit: number; offset: number } {
    return {
        days: optionalInteger(query, "days", 1, 365) ?? 30,
        limit: optionalInteger(query, "limit", 1, 200) ?? 50,
        offset: optionalInteger(query, "offset", 0, 1_000_000) ?? 0,
    };
}

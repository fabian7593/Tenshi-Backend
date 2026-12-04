import { AIConfig } from "@TenshiJS/config/ConfigManager";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    Reads and checks the bodies of the AI routes. Only the listed fields are read (nothing else of
    the body reaches a model or the database), each one with its type and size, so a controller
    always receives clean input. A problem throws AIRequestError (answered 400 with its message).
*/

export interface ChatInput {
    message: string;
    conversationId: string | null;
    stream: boolean;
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

export function readChatInput(body: any, ai: AIConfig): ChatInput {
    const conversationId = optionalText(body, "conversation_id", 36, "");
    return {
        message: requiredText(body, "message", ai.LIMITS.MAX_INPUT_CHARS),
        conversationId: conversationId === "" ? null : conversationId,
        stream: body?.stream === true,
    };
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
}

export function readRunStartInput(body: any): RunStartInput {
    const agent = requiredText(body, "agent", 100);
    const input = body?.input ?? {};
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
        throw AIRequestError.invalid(`"input" must be an object with the input of the agent run`, "input", "invalid");
    }
    const conversationId = optionalText(body, "conversation_id", 36, "");
    return { agent, input, conversationId: conversationId === "" ? null : conversationId };
}

/** POST /ai/runs/:id/continue { approve?, answer? } (the service says which one the pause needs). */
export function readContinueInput(body: any): { approve?: boolean; answer?: string } {
    const input: { approve?: boolean; answer?: string } = {};
    if (body?.approve !== undefined) {
        if (typeof body.approve !== "boolean") throw AIRequestError.invalid(`"approve" must be true or false`, "approve", "invalid");
        input.approve = body.approve;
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

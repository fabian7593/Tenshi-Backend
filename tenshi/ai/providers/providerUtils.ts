import { randomUUID } from "crypto";
import { AIError } from "tenshi/ai/AIErrors";
import { AIFinishReason, AIToolCall } from "tenshi/ai/AITypes";

/*
    Small helpers shared by the adapters.
*/

/** An id for a tool call when the provider does not give one (Ollama, Gemini). */
export function newToolCallId(): string {
    return `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

/**
 * The arguments of a tool call as an object. OpenAI sends them as a JSON text, Ollama and
 * Anthropic as an object. A text that is not valid JSON gives {}: the tool loop then reports the
 * missing arguments to the model, which can try again.
 */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
    }
    if (typeof raw === "string" && raw.trim() !== "") {
        try {
            const parsed = JSON.parse(raw);
            return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }
    return {};
}

/** The text of a content that may be a string or a list of parts ([{ type: "text", text }]). */
export function contentText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content.map(part => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : "")).join("");
    }
    return "";
}

/** When the model asked for tools, the finish reason is "tool_calls" whatever the provider said. */
export function finishWithTools(reason: AIFinishReason, toolCalls: AIToolCall[]): AIFinishReason {
    return toolCalls.length > 0 ? "tool_calls" : reason;
}

/** An answer that does not have the shape the API documents. */
export function invalidResponse(provider: string, what: string): AIError {
    return new AIError("invalid_response", `The AI provider "${provider}" answered without ${what}.`, { provider });
}

/** Milliseconds since [started]. */
export function elapsed(started: number): number {
    return Math.max(0, Date.now() - started);
}

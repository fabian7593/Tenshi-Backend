import type { AIConfig, AIGuardrailsConfig } from "tenshi/config/ConfigManager";
import type { AIChatRequest, AIChatResult, AIToolCall } from "tenshi/ai/AITypes";
import type { AITool, AIToolContext, ToolCallRecord } from "tenshi/ai/tools/ToolLoop";

/*
    The types of the guardrails of the AI layer. A guardrail is a step of a call that looks
    at one stage and may change it, refuse it (AIGuardrailError) or only record what it found:

      input        the request before it is sent to the model
      output       the answer before the code gets it
      tool_call    a tool the model asked for, before it runs
      tool_result  what a tool answered, before the model reads it

    Every guardrail says which entry of the OWASP Top 10 for LLM Applications (2026) it defends.
*/

/** The OWASP Top 10 for LLM Applications, 2026 edition (published in August 2026; 3.2.5 moved Tenshi to it). */
export const OWASP_LLM_TOP_10_2026 = Object.freeze({
    LLM01: "Prompt Injection",
    LLM02: "Sensitive Information Disclosure",
    LLM03: "Excessive Agency",
    LLM04: "Supply Chain",
    LLM05: "Data and Model Poisoning",
    LLM06: "Unbounded Consumption",
    LLM07: "Misinformation",
    LLM08: "Hidden Context Exposure",
    LLM09: "Vector and Embedding Weaknesses",
    LLM10: "Improper Output Handling",
});

export type OwaspLlmRisk = keyof typeof OWASP_LLM_TOP_10_2026;

export type GuardrailStage = "input" | "output" | "tool_call" | "tool_result";

/** What a guardrail did: refused the call, changed a part of it, or only recorded it. */
export type GuardrailAction = "blocked" | "redacted" | "removed" | "fenced" | "flagged" | "limited" | "replaced" | "refused";

/** One thing a guardrail found or did (never the text itself: only names). */
export interface GuardrailFinding {
    guard: string;
    risk: OwaspLlmRisk;
    stage: GuardrailStage;
    action: GuardrailAction;
    /** A short explanation without the text of the call ("api_key", "ignore_instructions"...) */
    detail: string;
}

/** What every step of a guardrail receives. */
export interface GuardrailContext {
    call: AIToolContext;
    settings: AIGuardrailsConfig;
    limits: AIConfig["LIMITS"];
    /** The max_tokens of the AI profile of the call (what a request without max_tokens may answer) */
    defaultMaxTokens: number | null;
    /** What the guardrails of this call found so far (a step adds its own) */
    findings: GuardrailFinding[];
}

/** A tool call as the guardrails see it: the calls of the same loop that ran before it. */
export interface ToolGuardContext extends GuardrailContext {
    previous: ToolCallRecord[];
}

/**
 * A guardrail: a name, the risks it defends, whether it is on, and the stages it looks at. A stage
 * that refuses throws AIGuardrailError (input) or answers a refusal text (tool_call: the model reads it).
 */
export interface Guardrail {
    readonly name: string;
    readonly risks: OwaspLlmRisk[];
    isOn(settings: AIGuardrailsConfig): boolean;
    input?(request: AIChatRequest, context: GuardrailContext): AIChatRequest | Promise<AIChatRequest>;
    output?(result: AIChatResult, request: AIChatRequest, context: GuardrailContext): AIChatResult;
    toolCall?(call: AIToolCall, tool: AITool, context: ToolGuardContext): string | null | Promise<string | null>;
    toolResult?(text: string, call: AIToolCall, context: GuardrailContext): string;
}

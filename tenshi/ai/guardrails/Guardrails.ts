import ConfigManager from "tenshi/config/ConfigManager";
import { AIChatRequest, AIChatResult, AIToolCall } from "tenshi/ai/AITypes";
import type { AITool, AIToolContext, ToolCallRecord } from "tenshi/ai/tools/ToolLoop";
import { BUILT_IN_GUARDRAILS } from "tenshi/ai/guardrails/BuiltInGuardrails";
import { Guardrail, GuardrailContext, GuardrailFinding, OwaspLlmRisk } from "tenshi/ai/guardrails/GuardrailTypes";

/*
    The guardrails of every AI call: steps of the AI layer at the input, the output and the
    tools, configured in AI.GUARDRAILS and all on by default. AIClient runs the input and output steps of
    every chat call (also the structured ones and the ones of the tool loop); the tool loop runs the
    tool steps. A call of the code can skip one by name (context.guardrails.skip: an eval that must see
    the raw answer); an application adds its own with registerGuardrail().

    How each entry of the OWASP Top 10 for LLM Applications (2026) is covered:

      LLM01 Prompt Injection                prompt_injection (input, direct, in five languages, invisible
                                            and tag characters removed) and untrusted_content (tool results
                                            and RAG sources fenced as data; a flagged result makes every
                                            tool with side effects wait for a person). What the patterns
                                            do not know (another language, other words) is stopped by
                                            where the text came from, not by what it says (TextOrigin.ts)
      LLM02 Sensitive Information Disclosure sensitive_data (input and output) and the history: a secret
                                            somebody pasted is kept redacted (ConversationStore.keptText)
      LLM03 Excessive Agency                tool_policy (permission of the tool, calls per tool) and the
                                            approval of a person for tools with side effects, and for
                                            what would take data of the app out after a text from outside
      LLM04 Supply Chain                    a design rule: the lockfile pins every package with its hash
                                            from the npm registry, the licenses are allowed, the heavy
                                            native packages are optional peers, only known AI providers
                                            (test/unit/OwaspLlmTop10.test.ts checks it; SupplyChain.ts)
      LLM05 Data and Model Poisoning        the registry of prompts: a published version never changes,
                                            the seeds never replace one, and a version whose row was
                                            changed outside Tenshi is refused (its hash)
      LLM06 Unbounded Consumption           consumption (max tokens, messages), AI.LIMITS, AI.RATE_LIMIT,
                                            the credits and the bounded tool loop
      LLM07 Misinformation                  the RAG and the chat with only the sources answer only with real
                                            citations (AI.RAG.REQUIRE_CITATIONS), the prompts of the chat
                                            never fill a gap with a guess, the exam of the chat, and the
                                            evals' judge must quote the answer it judges
      LLM08 Hidden Context Exposure         system_prompt_leak (output) and no secrets in prompts
      LLM09 Vector and Embedding Weaknesses the RAG: every search keeps to its owner, collection and
                                            organization, vectors of one model only, sources fenced
      LLM10 Improper Output Handling        output_handling (output: hosts, links, bidi and invisible
                                            characters, terminal control sequences) and structured output
                                            validated
*/

/** The guardrails an application added (after the ones of Tenshi). */
const custom: Guardrail[] = [];

/** Adds a guardrail of the application (a name already used is replaced). */
export function registerGuardrail(guard: Guardrail): void {
    unregisterGuardrail(guard.name);
    custom.push(guard);
}

export function unregisterGuardrail(name: string): void {
    const index = custom.findIndex(guard => guard.name === name);
    if (index >= 0) custom.splice(index, 1);
}

/** The guardrails that run for a call with [call]: on in the configuration and not skipped by the call. */
export function activeGuardrails(call: AIToolContext): Guardrail[] {
    const settings = ConfigManager.getInstance().getConfig().AI.GUARDRAILS;
    if (!settings.ENABLED) return [];
    const skip = new Set(call.guardrails?.skip ?? []);
    return [...BUILT_IN_GUARDRAILS, ...custom].filter(guard => !skip.has(guard.name) && guard.isOn(settings));
}

/** The context the steps of one call share. */
export function guardrailContext(call: AIToolContext, defaultMaxTokens: number | null = null, findings: GuardrailFinding[] = []): GuardrailContext {
    const ai = ConfigManager.getInstance().getConfig().AI;
    return { call, settings: ai.GUARDRAILS, limits: ai.LIMITS, defaultMaxTokens, findings };
}

/** The request after every input step (a step that refuses throws AIGuardrailError or AILimitError). */
export async function guardRequest(request: AIChatRequest, call: AIToolContext, defaultMaxTokens: number | null = null): Promise<{ request: AIChatRequest; findings: GuardrailFinding[] }> {
    const context = guardrailContext(call, defaultMaxTokens);
    let guarded = request;
    for (const guard of activeGuardrails(call)) {
        if (guard.input) guarded = await guard.input(guarded, context);
    }
    return { request: guarded, findings: context.findings };
}

/** The answer after every output step, with what the guardrails of the call did (result.guardrails). */
export function guardResult(result: AIChatResult, request: AIChatRequest, call: AIToolContext, findings: GuardrailFinding[] = []): AIChatResult {
    const context = guardrailContext(call, null, [...findings]);
    let guarded = result;
    for (const guard of activeGuardrails(call)) {
        if (guard.output) guarded = guard.output(guarded, request, context);
    }
    return context.findings.length > 0 ? { ...guarded, guardrails: context.findings } : guarded;
}

/** The refusal of a tool call by a tool step (null: it may run). */
export async function guardToolCall(call: AIToolCall, tool: AITool, context: AIToolContext, previous: ToolCallRecord[]): Promise<{ refusal: string | null; findings: GuardrailFinding[] }> {
    const guardContext = { ...guardrailContext(context), previous };
    for (const guard of activeGuardrails(context)) {
        const refusal = guard.toolCall ? await guard.toolCall(call, tool, guardContext) : null;
        if (refusal !== null) return { refusal, findings: guardContext.findings };
    }
    return { refusal: null, findings: guardContext.findings };
}

/** What a tool answered, as the model receives it (fenced), and whether a step found an injection inside. */
export function guardToolResult(text: string, call: AIToolCall, context: AIToolContext): { text: string; findings: GuardrailFinding[]; tainted: boolean } {
    const guardContext = guardrailContext(context);
    let guarded = text;
    for (const guard of activeGuardrails(context)) {
        if (guard.toolResult) guarded = guard.toolResult(guarded, call, guardContext);
    }
    return { text: guarded, findings: guardContext.findings, tainted: guardContext.findings.some(item => item.action === "flagged") };
}

/** What the guardrails of a call did, for ai_usage ("sensitive_data:redacted,output_handling:removed"; at most 255 characters). */
export function summarizeFindings(findings: GuardrailFinding[] | undefined): string | null {
    if (!findings || findings.length === 0) return null;
    return [...new Set(findings.map(item => `${item.guard}:${item.action}`))].join(",").slice(0, 255);
}

/** The risks the guardrails of Tenshi defend with a step (the rest are design rules: see the table above). */
export function risksWithSteps(): OwaspLlmRisk[] {
    return [...new Set(BUILT_IN_GUARDRAILS.flatMap(guard => guard.risks))].sort();
}

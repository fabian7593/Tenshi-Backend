import { addUsage, AIChatRequest, AIChatResult, AIMessage, AIToolCall, AIToolDefinition, AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { guardToolCall, guardToolResult } from "tenshi/ai/guardrails/Guardrails";
import type { AICacheOptions } from "tenshi/ai/AICache";

/*
    Tool calling with a bounded loop:

        model → asks for tools → the code runs them → their results go back to the model → ...

    until the model answers without asking for tools, or [maxSteps] model calls were made (so a
    model that keeps asking for tools can never loop forever, nor spend without limit).

    Safety rules of the loop:
     - the arguments are validated against the tool's JSON schema before running it; a problem is
       sent back to the model as the tool result, so it can correct itself;
     - a tool with sideEffects (it sends, pays, deletes, writes outside) only runs when the approval
       hook says yes. Without a hook, or when it says no, the loop pauses with status
       "awaiting_approval" and returns the pending call: a human decides, never the model;
     - F2b, the guardrails of the tools (tenshi/ai/guardrails): a tool with a permission runs only for a
       user who has it, one tool runs a bounded number of times, and every result goes to the model
       fenced as data; after a result with an injection inside, only a person approves a tool with
       side effects (the hook is not asked).

    F1, a loop that goes on where it stopped: the loop keeps its whole state (the messages, the calls
    of the last answer still to run, the tokens) in a ToolLoopState and reports it after every model
    call and every tool (onProgress). Given that state again (options.state) it goes on from there: a
    run of agents saves it as the checkpoint of its step, so after a pause for an approval (with the
    decision of the person) or a crash of its worker nothing that was done is done again. Each tool
    call gets an idempotency key that is the same every time that call runs (context.idempotencyKey):
    a tool that changes something outside passes it on, so running it twice after a crash is harmless.
*/

/** The context of the call that runs the tools (the user, the purpose...). */
export interface AIToolContext {
    purpose: string;
    userId?: string | null;
    runId?: string | null;
    /** Opt-in cache of the answers of this call (see tenshi/ai/AICache.ts) */
    cache?: AICacheOptions;
    /** The checkpoint the tool calls belong to ("<run>:<step>"); their idempotency keys start with it */
    stepKey?: string | null;
    /** The key of THIS tool call (given to execute(); the same every time the call runs) */
    idempotencyKey?: string | null;
    /** Told the credits each model call was charged (module credits), so a run adds them to its step */
    onCredits?: (credits: number) => void;
    /** The prompt of the registry this call uses (recorded in ai_usage; set by RenderedPrompt.context()) */
    prompt?: { key: string; version: number } | null;
    /** 3.1.4: the level of AI the call was made for ("standard", "advanced"; recorded in ai_usage) */
    tier?: string | null;
    /** 3.1.21: the language of the person of the call ("es"...): the texts the guardrails answer by themselves use it */
    language?: string | null;
    /** Guardrails this call of the code skips by name (an eval that must see the raw answer); use it rarely */
    guardrails?: { skip?: string[] };
    /** Whether the user of the call has a permission (the tools with a permission need it: OWASP LLM06) */
    can?: (permission: string) => boolean | Promise<boolean>;
    /**
     * 3.1.18: the most characters of the whole request of this call, instead of AI.LIMITS.MAX_INPUT_CHARS. Only for a
     * request the server built and measured against the window of the model itself (the chat with its history and
     * its summary): what a person writes is still bound by MAX_INPUT_CHARS when it comes in.
     */
    maxInputChars?: number;
}

export interface AITool<Args = Record<string, any>> {
    definition: AIToolDefinition;
    /** true = it changes something outside the conversation: it needs a human approval first */
    sideEffects?: boolean;
    /** A permission ("orders.refund") the user of the call must have (context.can), or the tool is refused */
    permission?: string;
    /** Runs the tool. Its result (any JSON value) is sent back to the model. */
    execute(args: Args, context: AIToolContext): Promise<unknown> | unknown;
}

/** Decides whether a tool with side effects may run (a human approval, a rule...). */
export type ApprovalHook = (call: AIToolCall, tool: AITool) => boolean | Promise<boolean>;

/** What a person decided about the call that waits for an approval. */
export type ToolDecision = "approved" | "rejected";

/** Everything a loop needs to go on where it stopped (JSON: it is saved as a checkpoint). */
export interface ToolLoopState {
    /** The conversation so far: the request, the answers with tool calls and the tool results */
    messages: AIMessage[];
    /** What happened with each tool call that ran */
    toolCalls: ToolCallRecord[];
    usage: AIUsage;
    modelCalls: number;
    /** The tool calls of the last answer that did not run yet (the first one may wait for an approval) */
    pending: AIToolCall[];
    /** The last answer of the model */
    last: AIChatResult | null;
    /**
     * A tool result had an injection inside (guardrail untrusted_content): from then on every tool
     * with side effects waits for a person, even when an approval hook would let it run (OWASP LLM01/LLM06)
     */
    tainted?: boolean;
}

export interface ToolLoopOptions {
    /** The most model calls of the loop (default 5) */
    maxSteps?: number;
    approve?: ApprovalHook;
    /** Longest tool result sent to the model (default 4000 characters) */
    maxResultChars?: number;
    /** Go on from this state (a checkpoint) instead of starting */
    state?: ToolLoopState | null;
    /** The decision of a person about the first pending call (it only applies to that call) */
    decision?: ToolDecision | null;
    /** Called with the state after every model call and every tool that ran (to save a checkpoint) */
    onProgress?: (state: ToolLoopState) => Promise<void> | void;
}

/** What happened with one tool call. */
export interface ToolCallRecord {
    call: AIToolCall;
    /** Refused = a guardrail did not let it run (its permission, too many calls) */
    status: "ok" | "invalid_arguments" | "unknown_tool" | "failed" | "rejected" | "awaiting_approval" | "refused";
    /** What the tool answered (or the error); the model receives a result fenced as data (guardrail untrusted_content) */
    output: string;
    durationMs: number;
}

export interface ToolLoopResult {
    /** completed = the model answered; max_steps = the bound was reached; awaiting_approval = paused */
    status: "completed" | "max_steps" | "awaiting_approval";
    /** The last answer of the model */
    text: string;
    result: AIChatResult;
    /** The whole conversation, with the tool calls and their results */
    messages: AIMessage[];
    toolCalls: ToolCallRecord[];
    usage: AIUsage;
    modelCalls: number;
    /** The call that waits for an approval (status awaiting_approval) */
    pendingCall: AIToolCall | null;
    /** The state to go on from (after an approval, or with more steps after max_steps) */
    state: ToolLoopState;
}

/** A tool result as text for the model (JSON when possible), never longer than [maxChars]. */
function resultText(value: unknown, maxChars: number): string {
    const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
    return text.length > maxChars ? `${text.slice(0, maxChars)}…(truncated)` : text;
}

/** The idempotency key of a tool call inside a checkpoint (null outside a run). */
export function toolCallKey(context: AIToolContext, call: AIToolCall): string | null {
    return context.stepKey ? `${context.stepKey}:${call.id}`.slice(0, 150) : null;
}

/** Runs the tool loop with [chat] (AIClient.chat, so every model call is accounted). */
export async function runToolLoop(chat: (request: AIChatRequest) => Promise<AIChatResult>,
                                  request: AIChatRequest,
                                  tools: AITool[],
                                  context: AIToolContext,
                                  options: ToolLoopOptions = {}): Promise<ToolLoopResult> {
    const maxSteps = Math.max(1, options.maxSteps ?? 5);
    const maxResultChars = options.maxResultChars ?? 4000;
    const byName = new Map(tools.map(tool => [tool.definition.name, tool]));
    const state: ToolLoopState = options.state
        ? { ...options.state, messages: [...options.state.messages], toolCalls: [...options.state.toolCalls], pending: [...options.state.pending] }
        : { messages: [...request.messages], toolCalls: [], usage: emptyUsage(), modelCalls: 0, pending: [], last: null };
    let decision = options.decision ?? null;
    const progress = async () => { await options.onProgress?.(state); };
    const resultOf = (status: ToolLoopResult["status"], pendingCall: AIToolCall | null = null): ToolLoopResult => ({
        status, text: state.last!.text, result: state.last!, messages: state.messages, toolCalls: state.toolCalls,
        usage: state.usage, modelCalls: state.modelCalls, pendingCall, state,
    });

    while (true) {
        // The calls of the last answer (after an approval or a crash, the ones that did not run yet)
        while (state.pending.length > 0) {
            const call = state.pending[0];
            const record = await runOneTool(call, byName.get(call.name), context, state, options.approve, maxResultChars, decision);
            if (record.status === "awaiting_approval") {
                return resultOf("awaiting_approval", call);
            }
            // A decision is for the call that waited: the next ones need their own
            decision = null;
            state.toolCalls.push(record);
            state.messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: modelTextOf(record, context, state) });
            state.pending.shift();
            await progress();
        }
        if (state.last !== null && state.last.toolCalls.length === 0) {
            return resultOf("completed");
        }
        if (state.modelCalls >= maxSteps) {
            return resultOf("max_steps");
        }

        const last = await chat({ ...request, messages: [...state.messages], tools: tools.map(tool => tool.definition) });
        state.modelCalls++;
        state.usage = addUsage(state.usage, last.usage);
        state.last = last;
        if (last.toolCalls.length > 0) {
            state.messages.push({ role: "assistant", content: last.text, toolCalls: last.toolCalls });
            state.pending = [...last.toolCalls];
        }
        await progress();
    }
}

/**
 * What the model reads of a tool call: a result the tool gave goes fenced as data (F2b, guardrail
 * untrusted_content), and a result with an injection inside marks the loop (state.tainted). The errors
 * are texts of Tenshi and go as they are.
 */
function modelTextOf(record: ToolCallRecord, context: AIToolContext, state: ToolLoopState): string {
    if (record.status !== "ok") return record.output;
    const guarded = guardToolResult(record.output, record.call, context);
    if (guarded.tainted) state.tainted = true;
    return guarded.text;
}

async function runOneTool(call: AIToolCall, tool: AITool | undefined, context: AIToolContext, state: ToolLoopState, approve: ApprovalHook | undefined,
                          maxResultChars: number, decision: ToolDecision | null): Promise<ToolCallRecord> {
    const started = Date.now();
    const done = (status: ToolCallRecord["status"], output: string): ToolCallRecord =>
        ({ call, status, output, durationMs: Date.now() - started });

    if (!tool) {
        return done("unknown_tool", `ERROR: there is no tool named "${call.name}"`);
    }
    const problems = validateJsonSchema(call.arguments, tool.definition.parameters);
    if (problems.length > 0) {
        return done("invalid_arguments", `ERROR: invalid arguments: ${problems.join("; ")}`);
    }
    // The permission of the tool and the calls of one tool (guardrail tool_policy, OWASP LLM06)
    const { refusal } = await guardToolCall(call, tool, context, state.toolCalls);
    if (refusal !== null) {
        return done("refused", refusal);
    }
    if (tool.sideEffects) {
        // A person decided (the run went on after its pause), else the hook decides, else it waits.
        // After a tool result with an injection inside, only a person decides
        const hook = state.tainted ? undefined : approve;
        const allowed = decision !== null ? decision === "approved" : hook ? await hook(call, tool) : null;
        if (allowed === null) {
            return done("awaiting_approval", "Waiting for a human approval");
        }
        if (!allowed) {
            return done("rejected", "ERROR: a human did not approve this action. Do not try it again.");
        }
    }
    try {
        return done("ok", resultText(await tool.execute(call.arguments as any, { ...context, idempotencyKey: toolCallKey(context, call) }), maxResultChars));
    } catch (error: any) {
        // The model gets the message (masked), so it can explain or try something else
        return done("failed", `ERROR: ${maskSecretsForLog(String(error?.message ?? error)).slice(0, 300)}`);
    }
}

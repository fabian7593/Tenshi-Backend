import { addUsage, AIChatRequest, AIChatResult, AIMessage, AIToolCall, AIToolDefinition, AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { guardToolCall, guardToolResult } from "tenshi/ai/guardrails/Guardrails";
import { claimsAChange, NOTHING_WAS_DONE } from "tenshi/ai/tools/DoneClaims";
import { hasBlanks, IT_HAS_BLANKS, nothingWasRead, NOTHING_WAS_READ, withoutNulls } from "tenshi/ai/tools/AnswerChecks";
import { changedCall, changeRequest } from "tenshi/ai/tools/ChangedCall";
import { withoutFences } from "tenshi/ai/guardrails/UntrustedContent";
import { hookMayDecide, mergeRead, readOfMessages, readOfTool, takesDataOut, TextRead } from "tenshi/ai/guardrails/TextOrigin";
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
       side effects (the hook is not asked);
     - 3.2.6: the hook is not asked either after the model read any text somebody else wrote, whatever its words or its
       language, and nothing leaves the app by itself after it read text from outside and data of the app (TextOrigin.ts);
     - 3.1.23: an answer that says something was done when no tool changed anything goes back to the model once
       (DoneClaims.ts); if it says it again, the result is marked (unconfirmed);
     - 3.1.25: an answer without a word and without a tool (a small model, now and then) is asked again, once;
     - 3.1.26: an answer after calls that all failed, or with blanks instead of the data, goes back once too (AnswerChecks.ts).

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
    /**
     * 3.1.25: this call charges no credits: nothing is held and its tokens are only measured (ai_usage). The plan, the margin of the
     * model and a monthly cap of 0 still refuse it. For two cases only:
     *   the price of an action already pays it   free: coveredByAction(res), or credits > 0 in spendCreditsFor (tenshi/credits/SpendCredits.ts)
     *   the platform pays it                     a short call of the app itself, with its own limit (the check of the rules of a
     *                                            company: AI.RULES.CHECK.FREE_PER_DAY)
     */
    free?: boolean;
    /**
     * 3.2.3: a call of the platform for itself, from one of its own screens (the texts of a notice): no plan, credits nor cap of a
     * company is asked, and its usage belongs to no company. Only a model the margins paused still refuses it.
     */
    platform?: boolean;
    /** The prompt of the registry this call uses (recorded in ai_usage; set by RenderedPrompt.context()) */
    prompt?: { key: string; version: number } | null;
    /** 3.1.4: the level of AI the call was made for ("standard", "advanced"; recorded in ai_usage) */
    tier?: string | null;
    /** 3.1.21: the language of the person of the call ("es"...): the texts the guardrails answer by themselves use it */
    language?: string | null;
    /** Guardrails this call of the code skips by name (an eval that must see the raw answer); use it rarely */
    guardrails?: { skip?: string[] };
    /** Whether the user of the call has a permission (the tools with a permission need it: OWASP LLM03) */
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
    /** 3.2.6: true = nobody but the code of the app writes what it answers (a number, a state): an approval hook may still decide after it */
    trusted?: boolean;
    /** 3.2.6: true = what it answers comes from outside the app (the web, another service) */
    outside?: boolean;
    /** 3.2.6: true = what it is given leaves the app for a service somebody else runs */
    sends?: boolean;
    /** Runs the tool. Its result (any JSON value) is sent back to the model. */
    execute(args: Args, context: AIToolContext): Promise<unknown> | unknown;
}

/** Decides whether a tool with side effects may run (a human approval, a rule...). */
export type ApprovalHook = (call: AIToolCall, tool: AITool) => boolean | Promise<boolean>;

/** What a person decided about the call that waits for an approval. 3.1.27: "changes" = not like this; what to change goes with it. */
export type ToolDecision = "approved" | "rejected" | "changes";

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
     * with side effects waits for a person, even when an approval hook would let it run (OWASP LLM01/LLM03)
     */
    tainted?: boolean;
    /** 3.2.6: where the text the model read came from (TextOrigin.ts) */
    read?: TextRead;
    /** 3.1.23: the model was told that its answer said something nobody did (only once) */
    corrected?: boolean;
    /** 3.1.25: the model answered nothing and was asked again (only once) */
    askedAgain?: boolean;
    /** 3.1.27: the change a person asked for and that was not proposed again yet (gone once its values were asked for) */
    change?: string;
}

export interface ToolLoopOptions {
    /** The most model calls of the loop (default 5) */
    maxSteps?: number;
    approve?: ApprovalHook;
    /** Longest tool result sent to the model (default 4000 characters) */
    maxResultChars?: number;
    /** Go on from this state (a checkpoint) instead of starting */
    state?: ToolLoopState | null;
    /** 3.2.6: what was read before this loop (by another agent whose answer is in the request) */
    read?: TextRead;
    /** The decision of a person about the first pending call (it only applies to that call) */
    decision?: ToolDecision | null;
    /** 3.1.27: what the person asked to change in that call (decision "changes") */
    changes?: string;
    /** Called with the state after every model call and every tool that ran (to save a checkpoint) */
    onProgress?: (state: ToolLoopState) => Promise<void> | void;
    /** 3.1.23: told when a tool starts ("running") and how it ended, for a screen that follows the answer */
    onTool?: (name: string, status: "running" | ToolCallRecord["status"]) => void;
    /** 3.1.23: the pieces of text of each answer of the model (a provider that streams); AIClient.runTools uses it */
    onDelta?: (text: string) => void;
    /** 3.1.23: the pieces sent so far are not the answer: the model writes it again */
    onRestart?: () => void;
    /** 3.1.23: what the person asked, when the last message carries more than that (its sources) */
    asked?: string;
}

/** What happened with one tool call. */
export interface ToolCallRecord {
    call: AIToolCall;
    /** Refused = a guardrail did not let it run (its permission, too many calls) */
    status: "ok" | "invalid_arguments" | "unknown_tool" | "failed" | "rejected" | "changes" | "awaiting_approval" | "refused";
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
    /**
     * 3.1.23: the answer says that something was done, and no tool of the loop changed anything. 3.1.27: also when a person asked for
     * an action with a change and the model answered instead of proposing it again
     */
    unconfirmed: boolean;
}

/** A tool result as text for the model (JSON when possible), never longer than [maxChars]. */
function resultText(value: unknown, maxChars: number): string {
    const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
    return text.length > maxChars ? `${text.slice(0, maxChars)}…(truncated)` : text;
}

/** What the model is told when it answered without a word and without a tool. */
const NOTHING_WAS_SAID = "(Note of the application, not of the person.) Your answer came empty. Answer the last request of the person now: call the tool "
    + "it needs, or write the answer. Do not mention this note.";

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
        : { messages: [...request.messages], toolCalls: [], usage: emptyUsage(), modelCalls: 0, pending: [], last: null,
            read: mergeRead(options.read, readOfMessages(request.messages, new Set(tools.filter(tool => tool.trusted).map(tool => tool.definition.name)))) };
    let decision = options.decision ?? null;
    const progress = async () => { await options.onProgress?.(state); };
    const asked = options.asked ?? [...request.messages].reverse().find(message => message.role === "user")?.content ?? "";
    // Only where the model could have changed something: without those tools, "I sent" is a story it tells
    const canChange = tools.some(tool => tool.sideEffects);
    const saysWhatNobodyDid = () => canChange && state.last !== null
        && !state.toolCalls.some(record => record.status === "ok" && byName.get(record.call.name)?.sideEffects)
        && claimsAChange(state.last.text, asked);
    /**
     * The action a person asked to change and that nobody proposed again: whatever the answer says, it was not done. A call the tool
     * could not read (a value it does not have) is not a proposal: the person never saw it
     */
    const changeThatWaits = (): AIToolCall | null => {
        const at = state.toolCalls.map(record => record.status).lastIndexOf("changes");
        const later = state.toolCalls.slice(at + 1).some(record => byName.get(record.call.name)?.sideEffects && record.status !== "invalid_arguments");
        return at === -1 || later ? null : state.toolCalls[at].call;
    };
    /** What the model is told about its answer, or null when it stands. */
    const noteFor = (text: string): string | null => {
        if (state.corrected) return null;
        if (saysWhatNobodyDid()) return NOTHING_WAS_DONE;
        if (nothingWasRead(state.toolCalls)) return NOTHING_WAS_READ;
        return state.toolCalls.some(record => record.status === "ok") && hasBlanks(text) && !hasBlanks(asked) ? IT_HAS_BLANKS : null;
    };
    /** Asks only for the values of [call] after [change] (ChangedCall.ts): true when the action waits for the person again. */
    const proposeAgain = async (call: AIToolCall, change: string): Promise<boolean> => {
        delete state.change;
        const tool = byName.get(call.name);
        if (tool === undefined) return false;
        const said = await chat(changeRequest(call, tool, change, asked));
        state.modelCalls++;
        state.usage = addUsage(state.usage, said.usage);
        const next = changedCall(call, tool, said);
        if (next === null) return false;
        options.onRestart?.();
        state.last = { ...said, text: "", toolCalls: [next] };
        state.messages.push({ role: "assistant", content: "", toolCalls: [next] });
        state.pending = [next];
        return true;
    };
    const resultOf = (status: ToolLoopResult["status"], pendingCall: AIToolCall | null = null): ToolLoopResult => ({
        status, text: state.last!.text, result: state.last!, messages: state.messages, toolCalls: state.toolCalls,
        usage: state.usage, modelCalls: state.modelCalls, pendingCall, state, unconfirmed: status === "completed" && (changeThatWaits() !== null || saysWhatNobodyDid()),
    });

    while (true) {
        // The calls of the last answer (after an approval or a crash, the ones that did not run yet)
        while (state.pending.length > 0) {
            const call = state.pending[0];
            options.onTool?.(call.name, "running");
            const record = await runOneTool(call, byName.get(call.name), context, state, options.approve, maxResultChars, decision, options.changes ?? "");
            options.onTool?.(call.name, record.status);
            if (record.status === "awaiting_approval") {
                return resultOf("awaiting_approval", call);
            }
            // A decision is for the call that waited: the next ones need their own
            decision = null;
            if (record.status === "changes") state.change = options.changes ?? "";
            state.toolCalls.push(record);
            state.messages.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: modelTextOf(record, context, state) });
            const ran = byName.get(call.name);
            if (ran !== undefined && record.status === "ok") state.read = mergeRead(state.read, readOfTool(ran));
            state.pending.shift();
            await progress();
        }
        if (state.last !== null && state.last.toolCalls.length === 0) {
            if (state.last.text.trim() === "" && !state.askedAgain && state.last.finishReason !== "stopped" && state.modelCalls < maxSteps) {
                state.askedAgain = true;
                state.messages.push({ role: "user", content: NOTHING_WAS_SAID });
            } else {
                const waits = changeThatWaits();
                const over = state.last.finishReason === "stopped" || state.modelCalls >= maxSteps;
                if (waits !== null) {
                    if (over || state.change === undefined || !(await proposeAgain(waits, state.change))) return resultOf("completed");
                    await progress();
                    continue;
                }
                const note = over ? null : noteFor(state.last.text);
                if (note === null) return resultOf("completed");
                state.corrected = true;
                state.messages.push({ role: "assistant", content: state.last.text }, { role: "user", content: note });
                options.onRestart?.();
            }
        }
        if (state.modelCalls >= maxSteps) {
            return resultOf("max_steps");
        }

        const said = await chat({ ...request, messages: [...state.messages], tools: tools.map(tool => tool.definition) });
        // The blocks of data it copied from a tool are not an answer (3.1.25)
        const last = { ...said, text: withoutFences(said.text) };
        state.modelCalls++;
        state.usage = addUsage(state.usage, last.usage);
        state.last = last;
        if (last.toolCalls.length > 0) {
            // An optional argument that came as null was not given: what runs, and what a person approves, is the call without it
            const calls = last.toolCalls.map(call => ({ ...call, arguments: withoutNulls(call.arguments, byName.get(call.name)?.definition.parameters ?? {}) }));
            state.messages.push({ role: "assistant", content: last.text, toolCalls: calls });
            state.pending = [...calls];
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
                          maxResultChars: number, decision: ToolDecision | null, changes: string): Promise<ToolCallRecord> {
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
    // The permission of the tool and the calls of one tool (guardrail tool_policy, OWASP LLM03)
    const { refusal } = await guardToolCall(call, tool, context, state.toolCalls);
    if (refusal !== null) {
        return done("refused", refusal);
    }
    if (tool.sideEffects || takesDataOut(tool, state.read, context)) {
        // A person decided (the run went on after its pause), else the hook decides, else it waits. After a tool result with an
        // injection inside, or any text somebody else wrote, only a person decides
        const hook = state.tainted || !hookMayDecide(state.read, context) ? undefined : approve;
        const allowed = decision !== null ? decision === "approved" : hook ? await hook(call, tool) : null;
        if (allowed === null) {
            return done("awaiting_approval", "Waiting for a human approval");
        }
        if (decision === "changes") {
            return done("changes", "NOT DONE YET: the person wants this action with a change, in their words: \""
                + `${changes.replace(/\s+/g, " ").trim()}". Call ${call.name} again now with that change and the rest as it was: `
                + `${resultText(call.arguments, 1000)}. They will see it and decide again. If the change cannot be done with this tool, say so.`);
        }
        if (!allowed) {
            return done("rejected", "NOT DONE: the person did not approve this action, so nothing was changed. It is their decision, not an "
                + "error: say that it was not done because they did not approve it, and do not try it again.");
        }
    }
    try {
        return done("ok", resultText(await tool.execute(call.arguments as any, { ...context, idempotencyKey: toolCallKey(context, call) }), maxResultChars));
    } catch (error: any) {
        // The model gets the message (masked), so it can explain or try something else
        return done("failed", `ERROR: ${maskSecretsForLog(String(error?.message ?? error)).slice(0, 300)}`);
    }
}

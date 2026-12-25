import { AIClient, AICallContext } from "tenshi/ai/AIClient";
import ConfigManager from "tenshi/config/ConfigManager";
import { windowCharsOf } from "tenshi/ai/AIConfig";
import { AIToolCall, AIUsage } from "tenshi/ai/AITypes";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import type { TextRead } from "tenshi/ai/guardrails/TextOrigin";
import { AITool, ApprovalHook, ToolCallRecord, ToolLoopOptions, ToolLoopState } from "tenshi/ai/tools/ToolLoop";
import { prompts, PromptUse } from "tenshi/ai/prompts/PromptRegistry";
import { PromptValues } from "tenshi/ai/prompts/PromptTemplate";

/*
    An agent is only a definition: a name, ONE task (its system prompt), the profile of the model it
    uses, and optionally tools or an output schema. No agent framework: runAgent() calls the AIClient
    of its profile with the right helper (chat, structured or the tool loop).

    Keep each agent to one small task. Several small agents whose outputs the code verifies are more
    reliable than one big prompt that asks for everything at once (see Orchestrator.ts).
*/

export interface AgentDefinition {
    /** A short name for the trace ("drafter", "reviewer"...) */
    name: string;
    /** The system prompt: what this agent does, as one task (or [prompt], a prompt of the registry) */
    role?: string;
    /**
     * The system prompt from the registry of prompts (tenshi/ai/prompts) with its values. Its
     * model, temperature and schema apply when the agent does not set them; its version is recorded in
     * ai_usage and in the step of the run (a run that goes on uses the same version again).
     */
    prompt?: { key: string; values?: PromptValues };
    /** 3.1.27: more lines for this run, after its role or its prompt (how to use the tools it got this time) */
    instructions?: string;
    /** The AI profile ("fast", "smart"...); empty = the default profile */
    profile?: string;
    /** Tools it may call (a bounded tool loop) */
    tools?: AITool[];
    /** When set, the agent answers JSON that follows it (validated, with retries) */
    outputSchema?: JsonSchema;
    temperature?: number;
    maxTokens?: number;
    /** The most model calls of its tool loop (default AI.AGENTS.MAX_TOOL_STEPS) */
    maxToolSteps?: number;
}

/** What an agent needs to run: the clients of the profiles and who it runs for. */
export interface AgentContext {
    clientFor(profile?: string): AIClient;
    call: AICallContext;
    /** Decides the tools with side effects (none = they pause the run) */
    approve?: ApprovalHook;
    maxToolSteps?: number;
    /**
     * Where a tool loop goes on from (a checkpoint), the decision of a person, where it reports
     * its progress, and its bound when a person gave it more steps (it replaces the one of the agent)
     */
    toolLoop?: Pick<ToolLoopOptions, "state" | "decision" | "changes" | "onProgress" | "maxSteps">;
    /** 3.2.6: what the agents before this one read (their answers are in its input) */
    read?: TextRead;
    /** The version of the prompt of the agent to use (a run that goes on keeps the one it started with) */
    promptVersion?: number | null;
    /** 3.1.22: added at the end of the system prompt (the rules of the company of the run) */
    systemSuffix?: string;
}

export interface AgentOutput {
    agent: string;
    /** completed, or paused waiting for an approval, or stopped at the tool step limit */
    status: "completed" | "awaiting_approval" | "max_steps";
    /** The text the model answered (the JSON text for structured agents) */
    text: string;
    /** The parsed object for structured agents, the text otherwise */
    value: unknown;
    usage: AIUsage;
    model: string;
    provider: string;
    durationMs: number;
    /** The tool call waiting for an approval */
    pendingCall: AIToolCall | null;
    /** The tools it called (agents with tools) */
    toolCalls: ToolCallRecord[];
    /** The state of its tool loop to go on from (awaiting_approval and max_steps) */
    loop: ToolLoopState | null;
    /** The version of the registry of prompts it used (null: a fixed role) */
    prompt?: { key: string; version: number } | null;
    /** 3.1.27: the answer may say that something was done, and nothing was (ToolLoopResult.unconfirmed) */
    unconfirmed?: boolean;
    /** 3.2.6: where the text it read came from, with what the agents before it read (guardrails/TextOrigin.ts) */
    read?: TextRead;
}

/** The version of the prompt of [agent] for a call of [context] (the run keeps one choice of the A/B test). */
export async function agentPromptUse(agent: AgentDefinition, context: AgentContext, version: number | null = null): Promise<PromptUse | null> {
    if (!agent.prompt) return null;
    const { use } = await prompts.get(agent.prompt.key).resolve({ userId: context.call.userId, subject: context.call.runId ?? null, version });
    return use;
}

/** Runs one agent on [input] (the user message it receives). */
export async function runAgent(agent: AgentDefinition, input: string, context: AgentContext): Promise<AgentOutput> {
    const started = Date.now();
    const client = context.clientFor(agent.profile);
    const prompt = agent.prompt
        ? await prompts.get(agent.prompt.key).render(agent.prompt.values ?? {},
            { userId: context.call.userId, subject: context.call.runId ?? null, version: context.promptVersion ?? null })
        : null;
    const base = prompt?.text ?? agent.role;
    if (!base) {
        throw new Error(`The agent "${agent.name}" needs a role or a prompt of the registry`);
    }
    const system = [base, agent.instructions, context.systemSuffix].filter(Boolean).join("\n\n");
    const used = prompt ? { key: prompt.key, version: prompt.version } : null;
    const call: AICallContext = { ...context.call, purpose: `agent:${agent.name}`, ...(used ? { prompt: used } : {}) };
    const request = {
        system,
        messages: [{ role: "user" as const, content: input }],
        temperature: agent.temperature ?? prompt?.temperature ?? undefined,
        maxTokens: agent.maxTokens,
        ...(prompt?.model ? { model: prompt.model } : {}),
    };
    const outputSchema = agent.outputSchema ?? prompt?.outputSchema ?? null;

    if (outputSchema) {
        const structured = await client.structured(request, outputSchema, call);
        return {
            agent: agent.name, status: "completed", text: structured.result.text, value: structured.value, usage: structured.usage,
            model: structured.result.model, provider: structured.result.provider, durationMs: Date.now() - started,
            pendingCall: null, toolCalls: [], loop: null, prompt: used,
        };
    }

    if (agent.tools && agent.tools.length > 0) {
        const resume = context.toolLoop ?? {};
        // What its tools answer goes back to the model: those requests are bound by its window, not by what a person may write
        const bounds = { ...call, maxInputChars: call.maxInputChars ?? windowCharsOf(ConfigManager.getInstance().getConfig().AI, agent.profile) };
        const loop = await client.runTools(request, agent.tools, bounds, {
            maxSteps: resume.maxSteps ?? agent.maxToolSteps ?? context.maxToolSteps, approve: context.approve,
            state: resume.state, decision: resume.decision, changes: resume.changes, onProgress: resume.onProgress, read: context.read,
        });
        return {
            agent: agent.name, status: loop.status, text: loop.text, value: loop.text, usage: loop.usage,
            model: loop.result.model, provider: loop.result.provider, durationMs: Date.now() - started, pendingCall: loop.pendingCall,
            toolCalls: loop.toolCalls, loop: loop.status === "completed" ? null : loop.state, prompt: used,
            ...(loop.unconfirmed ? { unconfirmed: true } : {}), read: loop.state.read,
        };
    }

    const result = await client.chat(request, call);
    return {
        agent: agent.name, status: "completed", text: result.text, value: result.text, usage: result.usage,
        model: result.model, provider: result.provider, durationMs: Date.now() - started, pendingCall: null, toolCalls: [], loop: null, prompt: used,
    };
}

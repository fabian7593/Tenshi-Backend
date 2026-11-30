import { Orchestrator } from "tenshi/ai/agents/Orchestrator";
import { RunStep } from "tenshi/ai/agents/RunStore";

/*
    The agent runs an application offers: POST /ai/runs { agent, input } starts the one
    named [agent]. Each module registers its own when it loads (onLoad of defineModule):

        registerAgentRun({
            name: "support-reply",
            readInput: (body) => ({ question: requiredText(body, "question") }),   // throw to answer 400
            describeInput: (input) => input.question,                              // the user message of the conversation
            run: async (orchestrator, input) => {
                const reply = await orchestrator.reviseUntilApproved({ writer, input: input.question, verifiers });
                return reply.output;
            },
        });

    run() is the orchestration: it must be DETERMINISTIC given the outputs of its steps, because a
    run that goes on (after a pause, after a crash of its worker) runs it again from the start and
    every step that was done gives its checkpoint (see Orchestrator.ts). Every process of a cluster
    registers the same runs (the worker of a run may be another process).
*/

export interface AgentRunDefinition<Input = any> {
    /** Lowercase letters, digits, "-" and "_" (ai_runs.name; the "agent" of POST /ai/runs) */
    name: string;
    description?: string;
    /** Reads and checks the input of POST /ai/runs (throw an error with a message for the client). It is saved as JSON */
    readInput(body: unknown): Input;
    /** The text of the input that the conversation keeps as the user message (default: the input as JSON) */
    describeInput?(input: Input): string;
    /** The orchestration: answers the final output */
    run(orchestrator: Orchestrator, input: Input): Promise<string>;
    /** What a run closed or canceled before its end keeps (default: the last answer of an agent) */
    partial?(steps: RunStep[]): string;
}

/** The name of an agent run. */
export const AGENT_RUN_NAME = /^[a-z][a-z0-9_-]{0,99}$/;

const definitions = new Map<string, AgentRunDefinition>();

/** Registers (or replaces) an agent run. Safe to call again with the same name. */
export function registerAgentRun<Input>(definition: AgentRunDefinition<Input>): void {
    if (!definition || !AGENT_RUN_NAME.test(String(definition.name ?? ""))) {
        throw new Error("An agent run needs a name of lowercase letters, digits, \"-\" or \"_\" (e.g. \"support-reply\")");
    }
    if (typeof definition.readInput !== "function" || typeof definition.run !== "function") {
        throw new Error(`The agent run "${definition.name}" needs readInput() and run()`);
    }
    definitions.set(definition.name, definition as AgentRunDefinition);
}

/** The agent run [name], or null. */
export function agentRunDefinition(name: string): AgentRunDefinition | null {
    return definitions.get(name) ?? null;
}

/** The names of the registered agent runs (sorted). */
export function registeredAgentRuns(): string[] {
    return [...definitions.keys()].sort();
}

/** Tests only: forget a registered run. */
export function unregisterAgentRun(name: string): void {
    definitions.delete(name);
}

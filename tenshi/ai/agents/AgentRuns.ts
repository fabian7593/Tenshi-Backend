import { Orchestrator } from "tenshi/ai/agents/Orchestrator";
import { RunKnowledgeKind } from "tenshi/ai/agents/RunKnowledge";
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

/** 3.1.22: one field of the form of an agent (GET /ai/agents; the web draws the form from it). */
export interface AgentField {
    /** The key of the value in the input ("task") */
    name: string;
    /** text: one line; long_text: a box; number; choice: one of [choices] */
    kind: "text" | "long_text" | "number" | "choice";
    required?: boolean;
    /** The most characters of a text (default 2000), or the highest number */
    max?: number;
    /** The lowest number (default 0) */
    min?: number;
    choices?: string[];
}

/**
 * 3.1.22: how the catalog shows an agent run (GET /ai/agents). Its title, description and the label of each
 * field are texts of the area "ai" (agents.<name>.title, agents.<name>.description, agents.<name>.fields.<field>),
 * in the language of the person; these English ones are the fallback. A run without it still starts by its name.
 */
export interface AgentCatalogEntry {
    title: string;
    description: string;
    fields: AgentField[];
    /** About how many credits a run costs (shown as "About N credits") */
    estimateCredits: number;
    /** It uses the tools of the app (appToolsFor): what changes something waits for an approval */
    usesApp?: boolean;
    /** It may pause for an approval (true when it uses the app) */
    asksApproval?: boolean;
    /** 3.1.27: what the person may let it look in: the files of the company, the web, what the model knows (default: none of them) */
    knowledge?: readonly RunKnowledgeKind[];
    /** The permission the person needs to see and start it (besides the agents being on) */
    permission?: string;
}

export interface AgentRunDefinition<Input = any> {
    /** Lowercase letters, digits, "-" and "_" (ai_runs.name; the "agent" of POST /ai/runs) */
    name: string;
    description?: string;
    /** 3.1.22: listed by GET /ai/agents (without it the run is only for the code and the API) */
    catalog?: AgentCatalogEntry;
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

/** 3.1.22: the registered runs that the catalog lists, by name. */
export function cataloguedAgentRuns(): AgentRunDefinition[] {
    return [...definitions.values()].filter(definition => definition.catalog !== undefined).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 3.1.22: the values of [fields] read from [body] (the input of POST /ai/runs): texts trimmed and within their limit,
 * numbers within theirs, a choice among its choices; a required one must be there. Throws a message for the client.
 */
export function readAgentFields(fields: AgentField[], body: unknown): Record<string, string | number> {
    const source = body !== null && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const values: Record<string, string | number> = {};
    for (const field of fields) {
        const raw = source[field.name];
        const empty = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
        if (empty) {
            if (field.required) throw new Error(`"${field.name}" is required`);
            continue;
        }
        if (field.kind === "number") {
            const number = typeof raw === "number" ? raw : Number(String(raw).trim());
            if (!Number.isFinite(number) || number < (field.min ?? 0) || (field.max !== undefined && number > field.max)) {
                throw new Error(`"${field.name}" must be a number from ${field.min ?? 0}${field.max !== undefined ? ` to ${field.max}` : ""}`);
            }
            values[field.name] = number;
            continue;
        }
        if (typeof raw !== "string") throw new Error(`"${field.name}" must be a text`);
        const text = raw.trim();
        if (field.kind === "choice") {
            if (!(field.choices ?? []).includes(text)) throw new Error(`"${field.name}" must be one of ${(field.choices ?? []).join(", ")}`);
        } else if (text.length > (field.max ?? 2000)) {
            throw new Error(`"${field.name}" must have at most ${field.max ?? 2000} characters`);
        }
        values[field.name] = text;
    }
    return values;
}

/** Tests only: forget a registered run. */
export function unregisterAgentRun(name: string): void {
    definitions.delete(name);
}

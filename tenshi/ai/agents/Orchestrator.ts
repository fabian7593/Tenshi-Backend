import { randomUUID } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { getAIClient } from "tenshi/ai/AI";
import { agentProfileOf } from "tenshi/ai/AIConfig";
import { AIClient } from "tenshi/ai/AIClient";
import { addUsage, AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { AgentContext, AgentDefinition, AgentOutput, agentPromptUse, runAgent } from "tenshi/ai/agents/Agent";
import { Verifier, VerifierResult } from "tenshi/ai/agents/Verifiers";
import { IRunStore, MemoryRunStore, RunStep, RunTotals, StepKind, StepStatus, summarize } from "tenshi/ai/agents/RunStore";
import { callTextsOf } from "tenshi/ai/agents/CallTexts";
import { approvalWarning, mergeRead, TextRead } from "tenshi/ai/guardrails/TextOrigin";
import { RunPausedError, RunReplayError, RunStoppedError } from "tenshi/ai/agents/RunErrors";
import { RunKnowledge } from "tenshi/ai/agents/RunKnowledge";
import { ApprovalHook, ToolDecision, ToolLoopState } from "tenshi/ai/tools/ToolLoop";
import { fenceUntrusted } from "tenshi/ai/guardrails/UntrustedContent";

/*
    Orchestration of agents in plain code (no agent framework). Primitives:

      runAgent()             one agent, recorded as a step
      pipeline()             agents in sequence: each one receives the output of the previous one
      route()                picks the agent for an input: a rule of code first, an LLM classifier
                             only when the rule does not decide, and a fallback route
      reviseUntilApproved()  writer ⇄ reviewer loop with a maximum of rounds: deterministic code
                             verifiers first, an LLM critic only when the code found nothing
      askUser()              the run pauses with a question and goes on with the answer of the user
      approval               a tool with side effects pauses the run until a human approves it

    THE LESSON BEHIND THIS DESIGN: small single-task agents whose outputs the code verifies beat one
    giant prompt. On a 7B local model, one monolithic prompt that had to do everything passed the
    review 1 time out of 5; the same work split into small tasks, each one checked by code, passed
    7 times out of 8. Give each agent ONE job, check every output with code when it can be checked,
    and feed the concrete problems back to the writer.

    F1, a run that never stays half done: every step is a CHECKPOINT (IRunStore) saved as soon as it
    ends, with its input, output, tools, tokens and credits. A run goes on by running its code again
    from the start with the checkpoints it has: each primitive gives the saved output of a step that
    was done (no model call, no tool, no credits) and only does the steps that were not. So the code
    of an orchestration must be deterministic given the outputs of its steps (no Date.now() nor
    random choices outside the steps). A step that needs a person (an approval, more rounds after the
    limit, an answer) saves its state and throws RunPausedError; when the person decides (POST
    /ai/runs/:id/continue) the run goes on from there. The runs of the application are jobs of the
    durable queue (AgentRunExecutor.ts); an orchestrator with the memory store is for tests and scripts.
*/

/** One step of a pipeline: an agent, and optionally how to build its input. */
export interface PipelineStep {
    agent: AgentDefinition;
    /** Its input from the previous output (and the original input). Default: the previous text */
    input?: (previous: AgentOutput | null, original: string) => string;
}

/** How route() picks an agent. */
export interface RouterOptions {
    /** A rule of code: the route name, or null when it cannot decide */
    rule?: (input: string) => string | null;
    /** An LLM classifier used when the rule does not decide: a description of each route */
    classifier?: { profile?: string; descriptions: Record<string, string> };
    /** The route when nobody decides (it must be one of the routes) */
    fallback: string;
}

export interface ReviewLoopOptions {
    /** Writes the first draft from [input] */
    writer: AgentDefinition;
    /** Rewrites a draft with the problems found (default: the writer itself) */
    reviser?: AgentDefinition;
    input: string;
    /** Code verifiers and LLM critics (the code ones always run first) */
    verifiers: Verifier[];
    /** Rounds at most (default AI.AGENTS.MAX_ROUNDS); one round = one draft and its review */
    maxRounds?: number;
    /** The input of the reviser (default: the task, the draft and the problems) */
    reviseInput?: (input: string, draft: string, problems: string[]) => string;
    /**
     * At the limit of rounds without approval: "pause" (default) asks the person whether to go on
     * with as many rounds again or to close with the last draft; "stop" returns approved = false.
     */
    onLimit?: "pause" | "stop";
}

export interface ReviewLoopResult {
    approved: boolean;
    output: string;
    rounds: number;
    /** Problems of the last draft (empty when approved) */
    problems: string[];
}

/** What a person decided when the run went on (POST /ai/runs/:id/continue). */
export interface RunResume {
    /** The step that waited for it (null: the pause was not of a step, as a budget pause) */
    step: number | null;
    decision: ToolDecision | "continue" | "answer";
    /** The answer of a question (askUser); 3.1.27: what to change in the action (decision "changes") */
    answer?: string;
}

export interface OrchestratorOptions {
    /** Name of the orchestration, stored in ai_runs.name */
    name: string;
    /** The id of the run (default a new random UUID) */
    runId?: string;
    userId?: string | null;
    /** The AI client of a profile (default getAIClient) */
    clientFor?: (profile?: string) => AIClient;
    /** Where the checkpoints are saved (default in memory: tests and scripts) */
    store?: IRunStore;
    /** The checkpoints of the run so far (a run that goes on) */
    steps?: RunStep[];
    /** What a person decided for the step that paused */
    resume?: RunResume | null;
    /** Decides the tools with side effects; without it they pause the run */
    approve?: ApprovalHook;
    maxRounds?: number;
    maxToolSteps?: number;
    /**
     * Whether the user of the run has a permission. The tools with a permission (AITool.permission,
     * like the tools of the external MCP servers) only run for a user who has it (guardrail tool_policy);
     * without it they are refused. The worker of the runs gives the permissions of the user of the run.
     */
    can?: (permission: string) => boolean | Promise<boolean>;
    /** 3.1.22: added at the end of the system prompt of every agent (the rules of the company of the run) */
    systemSuffix?: string;
    /** 3.1.27: what the person let the run look in (null: the agent has no choice) */
    knowledge?: RunKnowledge | null;
}

/** The default input of a reviser: the task, the draft (fenced as data, it is text of a model) and what to fix. */
export function defaultReviseInput(input: string, draft: string, problems: string[]): string {
    return `Task:\n${input}\n\nYour previous draft:\n${fenceUntrusted(draft, "draft")}\n\n` +
           `Fix ONLY these problems and return the whole corrected text, nothing else:\n` +
           problems.map(problem => `- ${problem}`).join("\n");
}

/** What a step of a tool loop keeps in its checkpoint while it is not done. */
interface LoopCheckpoint {
    loop: ToolLoopState;
    /** Steps a person added after the limit of the loop */
    extraSteps: number;
}

export class Orchestrator {
    readonly id: string;
    private readonly saved = new Map<number, RunStep>();
    private readonly current = new Map<number, RunStep>();
    private readonly store: IRunStore;
    private readonly context: AgentContext;
    private resume: RunResume | null;
    private next = 0;
    private cancelRequested = false;
    /** 3.2.6: what the agents of the run read so far: the next one gets their answers, so their origin goes with them */
    private read: TextRead = {};

    /** 3.1.22: the user of the run (its tools of the app run as them) */
    get userId(): string | null {
        return this.options.userId ?? null;
    }

    /** 3.1.27: what the person let this run look in: its files, the web, what the model knows (null: the agent has no choice) */
    get knowledge(): RunKnowledge | null {
        return this.options.knowledge ?? null;
    }

    constructor(private readonly options: OrchestratorOptions) {
        const agents = ConfigManager.getInstance().getConfig().AI.AGENTS;
        this.id = options.runId ?? randomUUID();
        this.store = options.store ?? new MemoryRunStore(this.id);
        for (const step of options.steps ?? []) {
            this.saved.set(step.index, step);
            this.current.set(step.index, step);
        }
        this.resume = options.resume ?? null;
        this.context = {
            // 3.1.23: an agent without a profile of its own uses the one of the agents (AI.AGENTS.PROFILE)
            clientFor: options.clientFor ?? ((profile?: string) => getAIClient(profile ?? agentProfileOf(ConfigManager.getInstance().getConfig().AI))),
            call: { purpose: `run:${options.name}`, userId: options.userId ?? null, runId: this.id, ...(options.can ? { can: options.can } : {}) },
            approve: options.approve,
            maxToolSteps: options.maxToolSteps ?? agents.MAX_TOOL_STEPS,
            ...(options.systemSuffix ? { systemSuffix: options.systemSuffix } : {}),
        };
    }

    //*************************************** */
    //   Primitives
    //*************************************** */

    /**
     * Runs one agent as a step (or gives its checkpoint). An agent with tools whose loop needs an
     * approval, or reaches its limit of model calls, pauses the run (RunPausedError) with its state.
     */
    async runAgent(agent: AgentDefinition, input: string, round: number = 1): Promise<AgentOutput> {
        const index = this.next++;
        const saved = this.checkpoint(index, agent.name, "agent");
        if (saved?.status === "ok") {
            this.read = mergeRead(this.read, (saved.output as AgentOutput).read);
            return saved.output as AgentOutput;
        }
        this.assertNotStopped();

        const started = Date.now();
        const resume = this.resumeFor(index);
        const waiting = saved?.status === "awaiting_approval" || saved?.status === "paused";
        if (waiting && resume === null) {
            // It still waits for the person (the run went on for another reason)
            throw new RunPausedError(saved!.status === "paused" ? "limit" : "approval", this.pauseDetailOf(saved!));
        }
        const loopSaved = (saved?.output as LoopCheckpoint | null)?.loop ? saved!.output as LoopCheckpoint : null;
        const baseSteps = agent.maxToolSteps ?? this.context.maxToolSteps ?? 5;
        const extraSteps = (loopSaved?.extraSteps ?? 0) + (saved?.status === "paused" && resume?.decision === "continue" ? baseSteps : 0);
        let credits = saved?.credits ?? 0;
        let lastLoop: LoopCheckpoint | null = loopSaved;
        const priorMs = saved?.durationMs ?? 0;
        // The version of the prompt of the agent is chosen once and kept in the checkpoint: a step
        // that goes on (after a pause or a crash) uses it again, whatever the active version is now
        const prompt = await agentPromptUse(agent, this.context, saved?.promptVersion ?? null);
        const stepOf = (status: StepStatus, output: unknown, summary: string, usage: AIUsage, extra: Partial<RunStep> = {}): RunStep => ({
            index, agent: agent.name, kind: "agent", round, status, summary, input, output, toolCalls: [], usage, credits,
            provider: null, model: null, durationMs: priorMs + Date.now() - started,
            promptKey: prompt?.key ?? null, promptVersion: prompt?.version ?? null, ...extra,
        });

        const context: AgentContext = {
            ...this.context,
            read: this.read,
            promptVersion: prompt?.version ?? null,
            call: { ...this.context.call, stepKey: `${this.id}:${index}`, onCredits: (charged: number) => { credits += charged; } },
            toolLoop: agent.tools && agent.tools.length > 0 ? {
                state: loopSaved?.loop ?? null,
                decision: resume?.decision === "approved" || resume?.decision === "rejected" || resume?.decision === "changes" ? resume.decision : null,
                changes: resume?.answer,
                maxSteps: baseSteps + extraSteps,
                onProgress: async (state: ToolLoopState) => {
                    lastLoop = { loop: state, extraSteps };
                    await this.save(stepOf("running", lastLoop, `running: ${state.modelCalls} model call(s), ${state.toolCalls.length} tool call(s)`,
                        state.usage, { toolCalls: state.toolCalls }));
                    this.assertNotStopped();
                },
            } : undefined,
        };

        let output: AgentOutput;
        try {
            output = await runAgent(agent, input, context);
        } catch (error) {
            // A pause, a cancel or running out of credits keep the last saved state of the loop as it
            // is; any other error is recorded (the step runs again, from that state, when the run goes on)
            if (!(error instanceof RunPausedError || error instanceof RunStoppedError || isCreditsError(error) || isLeaseLost(error))) {
                await this.save(stepOf("failed", lastLoop, summarize(String((error as any)?.message ?? error)), lastLoop?.loop.usage ?? emptyUsage(),
                    { toolCalls: lastLoop?.loop.toolCalls ?? [] }));
            }
            throw error;
        }

        if (output.status !== "completed") {
            const waitingFor = output.status === "awaiting_approval";
            const warning = waitingFor ? approvalWarning(output.loop) : null;
            const detail = waitingFor
                ? { step: index, agent: agent.name, tool: output.pendingCall?.name ?? null, arguments: output.pendingCall?.arguments ?? {},
                    ...await callTextsOf(output.pendingCall?.name ?? null, output.pendingCall?.arguments ?? {}, this.userId),
                    ...(warning ? { warning } : {}) }
                : { step: index, agent: agent.name, limit: "tool_steps", max: baseSteps + extraSteps };
            await this.save(stepOf(waitingFor ? "awaiting_approval" : "paused", { loop: output.loop, extraSteps, pause: detail },
                waitingFor ? `waiting for approval of the tool ${output.pendingCall?.name ?? ""}` : `stopped at ${baseSteps + extraSteps} model calls`,
                output.usage, { toolCalls: output.toolCalls, provider: output.provider, model: output.model }));
            throw new RunPausedError(waitingFor ? "approval" : "limit", detail);
        }
        this.read = mergeRead(this.read, output.read);
        await this.save(stepOf("ok", { ...output, loop: null }, summarize(output.text), output.usage,
            { toolCalls: output.toolCalls, provider: output.provider, model: output.model }));
        return output;
    }

    /** Agents in sequence (a pause of one of them pauses the run there). */
    async pipeline(steps: PipelineStep[], input: string): Promise<AgentOutput[]> {
        const outputs: AgentOutput[] = [];
        let previous: AgentOutput | null = null;
        for (const step of steps) {
            const stepInput = step.input ? step.input(previous, input) : (previous?.text ?? input);
            previous = await this.runAgent(step.agent, stepInput);
            outputs.push(previous);
        }
        return outputs;
    }

    /** Picks a route (rule → LLM classifier → fallback) as a step, and runs its agent. */
    async route(input: string, routes: Record<string, AgentDefinition>, router: RouterOptions): Promise<{ route: string; output: AgentOutput }> {
        const index = this.next++;
        const saved = this.checkpoint(index, "router", "router");
        let route: string;
        if (saved?.status === "ok") {
            route = (saved.output as { route: string }).route;
            if (!routes[route]) throw new RunReplayError(index, `router → ${route}`, `router → ${Object.keys(routes).join("|")}`);
        } else {
            this.assertNotStopped();
            route = await this.decideRoute(index, input, routes, router);
        }
        return { route, output: await this.runAgent(routes[route], input) };
    }

    /**
     * Writer ⇄ reviewer: a draft, its review, a revision with the problems found... until every
     * verifier approves. At [maxRounds] drafts without approval the run pauses (reason "limit"): the
     * person goes on with as many rounds again, or closes the run with the last draft.
     */
    async reviseUntilApproved(options: ReviewLoopOptions): Promise<ReviewLoopResult> {
        const baseRounds = Math.max(1, options.maxRounds ?? this.options.maxRounds ?? ConfigManager.getInstance().getConfig().AI.AGENTS.MAX_ROUNDS);
        let maxRounds = baseRounds;
        let draft = await this.runAgent(options.writer, options.input, 1);

        for (let round = 1; ; round++) {
            const problems = await this.review(draft.text, options.verifiers, round);
            if (problems.length === 0) {
                return { approved: true, output: draft.text, rounds: round, problems: [] };
            }
            if (round >= maxRounds) {
                if (options.onLimit === "stop") {
                    return { approved: false, output: draft.text, rounds: round, problems };
                }
                await this.gate("limit", "review-rounds", { limit: "rounds", rounds: round, problems: problems.slice(0, 5) });
                maxRounds += baseRounds;
            }
            const reviseInput = (options.reviseInput ?? defaultReviseInput)(options.input, draft.text, problems);
            draft = await this.runAgent(options.reviser ?? options.writer, reviseInput, round + 1);
        }
    }

    /**
     * The problems of [text]: every code verifier runs; the LLM critics run only when the code found
     * nothing (no tokens are spent on a text the code already rejected). Each check is a step.
     */
    async review(text: string, verifiers: Verifier[], round: number): Promise<string[]> {
        const problems: string[] = [];
        const ordered = [...verifiers.filter(v => v.kind === "code"), ...verifiers.filter(v => v.kind === "llm")];
        for (const verifier of ordered) {
            if (verifier.kind === "llm" && problems.length > 0) break;
            problems.push(...(await this.check(verifier, text, round)).problems);
        }
        return problems;
    }

    /** The run pauses with [question] (reason "user") and goes on with the answer of the user. */
    async askUser(question: string): Promise<string> {
        const step = await this.gate("user", "ask-user", { question: summarize(question, 1000) });
        return String((step.output as { answer?: unknown }).answer ?? "");
    }

    //*************************************** */
    //   The steps
    //*************************************** */

    /** Every step of the run so far (the saved ones and the ones of this turn), in order. */
    steps(): RunStep[] {
        return [...this.current.values()].sort((a, b) => a.index - b.index);
    }

    /** The sums of the steps (tokens, credits, time). */
    totals(): RunTotals & { usage: AIUsage } {
        const steps = this.steps();
        const usage = steps.reduce((sum: AIUsage, step) => addUsage(sum, step.usage), emptyUsage());
        return {
            steps: steps.length, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, usage,
            credits: steps.reduce((sum, step) => sum + step.credits, 0),
            durationMs: steps.reduce((sum, step) => sum + step.durationMs, 0),
        };
    }

    /** The saved step [index] when it is the same step the code asks for now (else the orchestration changed). */
    private checkpoint(index: number, name: string, kind: StepKind): RunStep | undefined {
        const saved = this.saved.get(index);
        if (saved && (saved.agent !== name || saved.kind !== kind)) {
            throw new RunReplayError(index, `${saved.kind} ${saved.agent}`, `${kind} ${name}`);
        }
        return saved;
    }

    /** The decision of the person for step [index] (used once). */
    private resumeFor(index: number): RunResume | null {
        if (this.resume === null || this.resume.step !== index) return null;
        const resume = this.resume;
        this.resume = null;
        return resume;
    }

    private pauseDetailOf(step: RunStep): Record<string, unknown> {
        return ((step.output as { pause?: Record<string, unknown> } | null)?.pause) ?? { step: step.index, agent: step.agent };
    }

    private assertNotStopped(): void {
        if (this.cancelRequested) throw new RunStoppedError();
    }

    private async save(step: RunStep): Promise<void> {
        this.current.set(step.index, step);
        const { cancelRequested } = await this.store.save(step, this.totals());
        if (cancelRequested) this.cancelRequested = true;
    }

    /** One verifier as a step (or its checkpoint). */
    private async check(verifier: Verifier, text: string, round: number): Promise<VerifierResult> {
        const index = this.next++;
        const kind: StepKind = verifier.kind === "llm" ? "critic" : "verifier";
        const saved = this.checkpoint(index, verifier.name, kind);
        if (saved?.status === "ok" || saved?.status === "rejected") return saved.output as VerifierResult;
        this.assertNotStopped();
        const started = Date.now();
        let credits = 0;
        const context: AgentContext = { ...this.context, call: { ...this.context.call, onCredits: (charged: number) => { credits += charged; } } };
        const stepOf = (status: StepStatus, output: unknown, summary: string, result?: VerifierResult): RunStep => ({
            index, agent: verifier.name, kind, round, status, summary, input: null, output, toolCalls: [], usage: result?.usage ?? emptyUsage(),
            credits, provider: result?.provider ?? null, model: result?.model ?? null, durationMs: Date.now() - started,
        });
        let result: VerifierResult;
        try {
            result = await verifier.check(text, context);
        } catch (error) {
            if (!(error instanceof RunPausedError || isCreditsError(error) || isLeaseLost(error))) {
                await this.save(stepOf("failed", null, summarize(String((error as any)?.message ?? error))));
            }
            throw error;
        }
        await this.save(stepOf(result.ok ? "ok" : "rejected", result, result.ok ? "passed" : summarize(result.problems.join("; ")), result));
        return result;
    }

    /** The route of [input] (rule → LLM classifier → fallback), saved as the step [index]. */
    private async decideRoute(index: number, input: string, routes: Record<string, AgentDefinition>, router: RouterOptions): Promise<string> {
        const started = Date.now();
        const names = Object.keys(routes);
        let route = router.rule?.(input) ?? null;
        let decidedBy = "rule";
        let usage = emptyUsage();
        let model: string | null = null;
        let provider: string | null = null;
        let credits = 0;

        if ((route === null || !routes[route]) && router.classifier) {
            const classifier: AgentDefinition = {
                name: "router",
                profile: router.classifier.profile,
                temperature: 0,
                role: "Classify the user message into exactly one route. Routes:\n" +
                      names.map(name => `- ${name}: ${router.classifier!.descriptions[name] ?? ""}`).join("\n"),
                outputSchema: { type: "object", properties: { route: { type: "string", enum: names } }, required: ["route"] },
            };
            const decision = await runAgent(classifier, input,
                { ...this.context, call: { ...this.context.call, onCredits: (charged: number) => { credits += charged; } } });
            route = (decision.value as { route: string }).route;
            decidedBy = "llm";
            usage = decision.usage;
            model = decision.model;
            provider = decision.provider;
        }
        if (route === null || !routes[route]) {
            route = router.fallback;
            decidedBy = "fallback";
        }
        await this.save({ index, agent: "router", kind: "router", round: 1, status: "ok", summary: `→ ${route} (${decidedBy})`, input: null,
                          output: { route, decidedBy }, toolCalls: [], usage, credits, provider, model, durationMs: Date.now() - started });
        return route;
    }

    /**
     * A point where the run waits for a person ("limit": more rounds; "user": an answer), as a step:
     * done when the person decided (now or before), else saved as paused and the run pauses.
     */
    private async gate(kind: "limit" | "user", name: string, detail: Record<string, unknown>): Promise<RunStep> {
        const index = this.next++;
        const saved = this.checkpoint(index, name, kind);
        if (saved?.status === "ok") return saved;
        const reason = kind === "user" ? "user" : "limit";
        const pause = { step: index, ...detail };
        const resume = this.resumeFor(index);
        if (resume === null) {
            this.assertNotStopped();
            await this.save({ index, agent: name, kind, round: 1, status: "paused", summary: summarize(String(detail.question ?? `limit of ${detail.limit}`)),
                              input: null, output: { pause }, toolCalls: [], usage: emptyUsage(), credits: 0, provider: null, model: null, durationMs: 0 });
            throw new RunPausedError(reason, pause);
        }
        const step: RunStep = {
            index, agent: name, kind, round: 1, status: "ok", summary: kind === "user" ? summarize(resume.answer ?? "") : "continued",
            input: null, output: { pause, decision: resume.decision, answer: resume.answer ?? null }, toolCalls: [], usage: emptyUsage(),
            credits: 0, provider: null, model: null, durationMs: 0,
        };
        await this.save(step);
        return step;
    }
}

/** Not enough credits for a call (the run pauses for its budget). */
function isCreditsError(error: unknown): boolean {
    return (error as { code?: unknown } | null)?.code === "insufficient_credits";
}

function isLeaseLost(error: unknown): boolean {
    return (error as { name?: unknown } | null)?.name === "RunLeaseLostError";
}

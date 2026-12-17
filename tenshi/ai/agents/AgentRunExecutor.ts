import { randomUUID } from "crypto";
import { JobContext } from "tenshi/queue/JobQueue";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { FALLBACK_CODES, isAIError } from "tenshi/ai/AIErrors";
import { AiRun } from "tenshi/ai/entities/AiRun";
import { agentRunDefinition } from "tenshi/ai/agents/AgentRuns";
import { Orchestrator, RunResume } from "tenshi/ai/agents/Orchestrator";
import { runErrorCode, RunLeaseLostError, RunPausedError, RunStoppedError } from "tenshi/ai/agents/RunErrors";
import { trackRunBudget, untrackRunBudget } from "tenshi/ai/agents/RunBudget";
import { partialOf, RunLifecycle } from "tenshi/ai/agents/RunLifecycle";
import { DatabaseRunStore, OPEN_RUN_STATES, RunRepository } from "tenshi/ai/agents/RunRepository";
import { callCardsOf } from "tenshi/ai/agents/CallCards";
import type { ToolCard } from "tenshi/modules/defineModule";
import { operationOfTool } from "tenshi/ai/agents/AppTools";
import { runKnowledgeOf, SEARCH_FILES, SEARCH_WEB } from "tenshi/ai/agents/RunKnowledge";
import { RunStep } from "tenshi/ai/agents/RunStore";
import { StoredMessageInput, usedTool } from "tenshi/ai/memory/ConversationStore";
import { permissionCheckOf } from "tenshi/rbac/UserIdentity";
import { runRules } from "tenshi/ai/agents/RunRules";

/*
    The worker of a run of agents: the handler of the job "ai.run" of the durable queue.

        1. it takes the run with a new lease token (only the job the run points to, only while the
           run is queued, or running after a crash: an older job of the same run does nothing);
        2. it runs the orchestration of the run with its checkpoints (Orchestrator: every step that
           was done gives its saved output; only the missing steps call the model or the tools);
        3. it ends the run in one of three states, always:
             completed   the orchestration returned (or the run was canceled: partial result)
             paused      a step waits for a person (approval, more rounds, an answer) or the
                         budget: the percent of the credits, or no credits left
             failed      an error that trying again cannot fix, or the last attempt of the job;
                         its reserved credits are released
           A provider that is down or limiting (a retryable AI error) is tried again by the queue
           (backoff) from the last checkpoint, until the last attempt.

    If the process dies in the middle, the lease of the job ends and another worker takes the job
    again: it gets a new lease token (the old worker can no longer write) and goes on from the last
    checkpoint. Multi-tenant: the run works inside the organization it was started in.
*/

/** The type of the jobs of the runs of agents. */
export const AGENT_RUN_JOB = "ai.run";

/** The payload of the job (only the id: everything else is in ai_runs). */
export interface AgentRunJobPayload {
    runId: string;
}

/** Whether trying the call again later may work (a provider down, a timeout, a 429, a 5xx). */
export function isRetryableRunError(error: unknown): boolean {
    return isAIError(error) && (error.retryable === true || FALLBACK_CODES.includes(error.code));
}

function parseResume(text: string | null): RunResume | null {
    try {
        return text ? JSON.parse(text) as RunResume : null;
    } catch {
        return null;
    }
}

/** 3.1.27: whether the last answer of a run may say that something was done when nothing was. */
export function saysWhatNobodyDid(steps: RunStep[]): boolean {
    const last = [...steps].reverse().find(step => step.kind === "agent" && step.status === "ok");
    return (last?.output as { unconfirmed?: unknown } | null | undefined)?.unconfirmed === true;
}

/** 3.1.23: what made the answer of a run, kept with its message: the model of its last agent, its credits and the tools of the app. */
export function answerOf(steps: RunStep[]): Partial<StoredMessageInput> {
    const last = [...steps].reverse().find(step => step.kind === "agent" && step.status === "ok");
    const calls = steps.flatMap(step => step.toolCalls);
    const tools = calls.filter(record => operationOfTool(record.call.name) !== null).map(usedTool);
    const used = (name: string) => calls.some(record => record.call.name === name && record.status === "ok");
    const knowledge = [...(used(SEARCH_FILES) ? ["sources"] : []), ...(used(SEARCH_WEB) ? ["web"] : []), ...(tools.length > 0 ? ["app"] : [])];
    return {
        model: last?.model ?? null, provider: last?.provider ?? null, credits: steps.reduce((sum, step) => sum + step.credits, 0),
        ...(saysWhatNobodyDid(steps) ? { unconfirmed: true } : {}), ...(tools.length > 0 ? { tools } : {}), ...(knowledge.length > 0 ? { knowledge } : {}),
    };
}

export class AgentRunExecutor {
    constructor(private readonly runs: RunRepository = new RunRepository(),
                private readonly lifecycle: RunLifecycle = new RunLifecycle(runs)) {}

    /** 3.1.25: what the conversation of [run] draws under its answer (the query of a report its tools read). */
    private async cardsOf(run: AiRun, steps: RunStep[]): Promise<ToolCard[]> {
        if (!run.conversation_id || !run.user_id) return [];
        return callCardsOf(steps.flatMap(step => step.toolCalls).filter(record => record.status === "ok").map(record => record.call), run.user_id);
    }

    /** The handler of the job [job] for the run of [payload]. */
    async handle(payload: AgentRunJobPayload, job: JobContext): Promise<void> {
        const runId = typeof payload?.runId === "string" ? payload.runId : "";
        const run = await withoutTenant("the worker of a run of agents finds its run", () => this.runs.findForWorker(runId));
        if (run === null || !OPEN_RUN_STATES.includes(run.status) || Number(run.job_id) !== job.jobId) return;
        await runWithTenant(run.tenant_id, () => this.execute(run, job));
    }

    private async execute(run: AiRun, job: JobContext): Promise<void> {
        const leaseToken = randomUUID();
        if (!(await this.runs.claim(run.id, job.jobId, leaseToken))) return;
        const steps = await this.runs.stepsOf(run.id);
        if (run.cancel_requested) {
            await this.lifecycle.close(run, ["running"], leaseToken, "canceled", partialOf(run.name, steps));
            return;
        }
        const definition = agentRunDefinition(run.name);
        if (definition === null) {
            await this.lifecycle.fail(run, ["running"], leaseToken, `The agent run "${run.name}" is not registered in this process (registerAgentRun)`, "changed");
            return;
        }

        // 3.1.22: the rules of the company of the run, at the end of the system prompt of each agent
        const rules = run.user_id ? runRules() : null;
        const orchestrator = new Orchestrator({
            name: run.name, runId: run.id, userId: run.user_id, steps, resume: parseResume(run.resume_decision),
            store: new DatabaseRunStore(this.runs, run.id, leaseToken),
            // The tools with a permission run only for a user who has it now (in the organization of the run)
            can: permissionCheckOf(run.user_id, run.tenant_id),
            systemSuffix: rules ? await rules.systemSuffix(run.user_id as string) : "",
            knowledge: runKnowledgeOf(run.knowledge),
        });
        trackRunBudget(run.id, {
            override: Boolean(run.budget_override),
            cap: run.max_credits === null || run.max_credits === undefined ? null : Number(run.max_credits),
            used: () => orchestrator.totals().credits,
        });
        try {
            // 3.1.25: before its first step, what was asked: out of bounds, the run ends with the message of the company
            if (rules !== null && steps.length === 0 && run.resume_decision === null) {
                const input = JSON.parse(run.input ?? "null");
                const refusal = await rules.checkInput(run.user_id as string, definition.describeInput ? definition.describeInput(input) : JSON.stringify(input));
                if (refusal !== null) {
                    await this.lifecycle.complete(run, leaseToken, refusal, { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, {}, "out_of_bounds");
                    return;
                }
            }
            const raw = String((await definition.run(orchestrator, JSON.parse(run.input ?? "null"))) ?? "");
            const output = rules ? await rules.checkOutput(run.user_id as string, raw) : raw;
            await this.lifecycle.complete(run, leaseToken, output, orchestrator.totals().usage, { ...answerOf(orchestrator.steps()), cards: await this.cardsOf(run, orchestrator.steps()) },
                // 3.1.27: its answer says that something was done and nothing was: the page of the run says it, as the chat does
                saysWhatNobodyDid(orchestrator.steps()) ? "unconfirmed" : null);
        } catch (error) {
            await this.stopped(run, leaseToken, job, orchestrator, error);
        } finally {
            untrackRunBudget(run.id);
        }
    }

    /** The orchestration stopped before its end: the state of the run says why. */
    private async stopped(run: AiRun, leaseToken: string, job: JobContext, orchestrator: Orchestrator, error: unknown): Promise<void> {
        if (error instanceof RunLeaseLostError) return;
        if (error instanceof RunStoppedError) {
            await this.lifecycle.close(run, ["running"], leaseToken, "canceled", partialOf(run.name, orchestrator.steps()));
            return;
        }
        if (error instanceof RunPausedError) {
            await this.lifecycle.pause(run, ["running"], leaseToken, error.reason, error.detail);
            return;
        }
        if ((error as { code?: unknown } | null)?.code === "insufficient_credits") {
            // 3.1.5: a monthly cap of the owner pauses it the same way, saying which cap
            const cap = (error as { cap?: { cap: string; limit: number; resetsAt: Date } | null }).cap ?? null;
            await this.lifecycle.pause(run, ["running"], leaseToken, "budget", cap !== null
                ? { credits: "cap", cap: cap.cap, limit: cap.limit, resets_at: cap.resetsAt.toISOString() }
                : { credits: "none" });
            return;
        }
        if (isRetryableRunError(error) && !job.isLastAttempt) {
            // The queue tries the job again later (backoff): the run goes on from its last checkpoint
            await this.runs.moveRun(run.id, ["running"], { status: "queued", lease_token: null }, leaseToken);
            throw error;
        }
        await this.lifecycle.fail(run, ["running"], leaseToken, String((error as any)?.message ?? error), runErrorCode(error));
    }
}

/** The handler the module ai registers for the jobs "ai.run". */
export function handleAgentRunJob(payload: AgentRunJobPayload, job: JobContext): Promise<void> {
    return new AgentRunExecutor().handle(payload, job);
}

import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { randomUUID } from "crypto";
import { withTransaction } from "tenshi/persistance/Transaction";
import { eventBus } from "tenshi/events/EventBus";
import { EventContext } from "tenshi/events/TenshiEvents";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { jobQueue } from "tenshi/queue/JobQueue";
import { JobRepository } from "tenshi/queue/JobRepository";
import { ConstMessagesJson } from "tenshi/consts/Const";
import { getMessage } from "tenshi/utils/jsonUtils";
import { AICreditBalance, currentCreditMeter } from "tenshi/ai/usage/CreditMeter";
import { noCreditsOfAgency } from "tenshi/credits/CreditPayer";
import { AiRun } from "tenshi/ai/entities/AiRun";
import { AIViewer, ConversationStore } from "tenshi/ai/memory/ConversationStore";
import { agentRunDefinition } from "tenshi/ai/agents/AgentRuns";
import { AGENT_RUN_JOB } from "tenshi/ai/agents/AgentRunExecutor";
import { RunResume } from "tenshi/ai/agents/Orchestrator";
import { PAUSE_REASONS, PauseReason } from "tenshi/ai/agents/RunErrors";
import { RunStep } from "tenshi/ai/agents/RunStore";
import { partialOf, RunLifecycle } from "tenshi/ai/agents/RunLifecycle";
import { OPEN_RUN_STATES, RunRepository, StoredRun } from "tenshi/ai/agents/RunRepository";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    What a user does with the runs of agents (; the routes of the module ai call it):

        start      POST /ai/runs                  a new run of a registered agent run: a job of the queue
        find       GET  /ai/runs/:id              the run and its steps (the owner, or the super admin)
        list       GET  /ai/runs                  the runs of the user, the newest first
        continue   POST /ai/runs/:id/continue     a paused run goes on from its last step
        close      POST /ai/runs/:id/close        a paused run ends with its partial result
        cancel     POST /ai/runs/:id/cancel       a run ends with its partial result (a running one at its next step)

    Every change of state is ONE transaction with its job, its message in the conversation and its
    event (audited). Only the owner acts on a run (the super admin can read it); multi-tenant, only
    inside the organization of the run: a run of another organization does not exist (404).
*/

export type AgentRunErrorCode = "not_found" | "invalid" | "unknown_agent" | "not_paused" | "finished" | "no_credits" | "queue_off"
    // 3.1.22: the input breaks the rules of the company (422); retry of a run that did not fail (409)
    | "out_of_bounds" | "not_failed"
    // 3.1.23: the model of the agents did not pass its exam: it may not work in the app (409)
    | "model_not_fit"
    // 3.1.27: the same person has the same work being done now (409)
    | "same_run";

/** A request about a run that cannot be done as it is (the routes answer it with its status). */
export class AgentRunError extends RuleError<AgentRunErrorCode> {
    constructor(code: AgentRunErrorCode, message: string, readonly data: AICreditBalance | Record<string, unknown> | null = null) {
        super(code, message);
    }
}

/** The states of the runs (the filter of GET /ai/runs). */
export const RUN_STATES = ["queued", "running", "paused", "completed", "failed"];

/** The longest change a person may ask for in an action that waits. */
export const MAX_CHANGES = 1000;

/** What POST /ai/runs/:id/continue may carry. */
export interface ContinueInput {
    /** The decision about the tool that waits (pause "approval") */
    approve?: boolean;
    /** 3.1.27: with approve false, what to change: the action is proposed again with it, and waits again */
    changes?: string;
    /** The answer of the question (pause "user") */
    answer?: string;
    /** 3.1.22: the new cap of the run (a pause at its own cap needs one higher than what it used) */
    maxCredits?: number;
}

/** 3.1.23: a run that begins waiting for an approval (startWaiting). */
export interface WaitingRun {
    name: string;
    input: unknown;
    /** The answer it takes the place of, when the question was asked again */
    replaces: number | null;
    /** The conversation it goes on (its question is there since it was asked: 3.1.27) */
    conversationId: string;
    maxCredits: number | null;
}

export class AgentRunService {
    constructor(private readonly runs: RunRepository = new RunRepository(),
                private readonly conversations: ConversationStore = new ConversationStore(),
                private readonly lifecycle: RunLifecycle = new RunLifecycle(runs, conversations)) {}

    /**
     * Starts the agent run [name] with [body] (its input) for the viewer, in a conversation of the viewer (a new one by default).
     * [knowledge] is what it may look in (ai_runs.knowledge), already decided with the company.
     */
    async start(viewer: AIViewer, name: string, body: unknown, conversationId: string | null, context: EventContext,
                maxCredits: number | null = null, knowledge: string | null = null): Promise<StoredRun> {
        if (!isModuleActive("queue")) throw new AgentRunError("queue_off", getMessage(ConstMessagesJson.AI_RUNS_NEED_QUEUE));
        const definition = agentRunDefinition(name);
        if (definition === null) throw new AgentRunError("unknown_agent", getMessage(ConstMessagesJson.AI_RUN_UNKNOWN_AGENT));
        let input: unknown;
        try {
            input = definition.readInput(body ?? {});
        } catch (error: any) {
            throw new AgentRunError("invalid", String(error?.message ?? error));
        }
        const existing = conversationId === null ? null : await this.conversations.findOwned(conversationId, { userId: viewer.userId, isAdmin: false });
        if (conversationId !== null && existing === null) throw new AgentRunError("not_found", "Conversation not found");
        const text = (definition.describeInput ? definition.describeInput(input) : JSON.stringify(input)).slice(0, 20000);

        const runId = randomUUID();
        await withTransaction(async (manager) => {
            const conversation = existing ?? await this.conversations.create(viewer.userId, text, "agents");
            await this.runs.insertRun({ id: runId, user_id: viewer.userId, name, status: "queued", conversation_id: conversation.id,
                                        input: JSON.stringify(input ?? null), knowledge, resumes: 0, max_credits: maxCredits });
            const job = await jobQueue.enqueue(AGENT_RUN_JOB, { runId }, { manager, idempotencyKey: `${AGENT_RUN_JOB}:${runId}:0` });
            await this.runs.moveRun(runId, ["queued"], { job_id: job.id }, null, manager);
            await this.conversations.append(conversation.id, [{ role: "user", kind: "message", runId, content: text }]);
            await this.publish("ai_run.started", runId, name, viewer, context);
        });
        return (await this.runs.findOwned(runId, viewer)) as StoredRun;
    }

    /**
     * 3.1.23: a run that begins waiting for an approval: the chat asked the model, and it wants to change something in the
     * app. [step] is what was done so far (the checkpoint of its tool loop, with the call that waits) and [pause] its
     * detail. The question enters the conversation with it; continue, close and cancel are the ones of any run.
     */
    async startWaiting(viewer: AIViewer, run: WaitingRun, step: RunStep, pause: Record<string, unknown>, context: EventContext): Promise<StoredRun> {
        const runId = randomUUID();
        await withTransaction(async (manager) => {
            const { conversationId } = run;
            await this.runs.insertRun({ id: runId, user_id: viewer.userId, name: run.name, status: "running", conversation_id: conversationId,
                                        input: JSON.stringify(run.input ?? null), resumes: 0, max_credits: run.maxCredits });
            await this.runs.saveCheckpoint(runId, null, step, {
                steps: 1, inputTokens: step.usage.inputTokens, outputTokens: step.usage.outputTokens, credits: step.credits, durationMs: step.durationMs,
            });
            if (run.replaces !== null) await this.conversations.replace(conversationId, run.replaces);
            const stored = await this.runs.findForWorker(runId, manager);
            await this.publish("ai_run.started", runId, run.name, viewer, context);
            await this.lifecycle.pause(stored!, ["running"], null, "approval", pause);
        });
        return (await this.runs.findOwned(runId, viewer)) as StoredRun;
    }

    /** The run [id] with its steps (the owner, or the super admin). */
    async find(viewer: AIViewer, id: string): Promise<StoredRun> {
        const stored = await this.runs.findOwned(id, viewer);
        if (stored === null) throw new AgentRunError("not_found", "Run not found");
        return stored;
    }

    /** A page of the runs of the viewer (status: one of RUN_STATES, or null for all). */
    async list(viewer: AIViewer, page: number, size: number, status: string | null): Promise<{ rows: AiRun[]; total: number }> {
        if (status !== null && !RUN_STATES.includes(status)) {
            throw new AgentRunError("invalid", `"status" must be one of ${RUN_STATES.join(", ")}`);
        }
        return this.runs.page(viewer, page, size, status);
    }

    /**
     * A paused run goes on from its last step: a new job of the queue. Its pause says what it needs:
     * "approval" a decision (approve true or false), "user" an answer, "budget" credits (402 with the
     * credits when none are left; after it, only running out of credits pauses it again).
     */
    async continue(viewer: AIViewer, id: string, body: ContinueInput, context: EventContext): Promise<StoredRun> {
        const { run } = await this.ownedRun(viewer, id);
        if (run.status !== "paused") throw new AgentRunError("not_paused", getMessage(ConstMessagesJson.AI_RUN_NOT_PAUSED));
        const reason = (PAUSE_REASONS as string[]).includes(String(run.pause_reason)) ? run.pause_reason as PauseReason : "limit";
        const detail = parseDetail(run.pause_detail);
        const step = typeof detail.step === "number" ? detail.step : null;
        let resume: RunResume = { step, decision: "continue" };
        let decision = "Continue";
        let override = Boolean(run.budget_override);

        if (reason === "approval") {
            if (typeof body?.approve !== "boolean") throw new AgentRunError("invalid", "\"approve\" is required: true to run the action, false to refuse it").withFields(fieldError("approve", body?.approve === undefined ? "required" : "invalid"));
            const changes = typeof body.changes === "string" ? body.changes.trim() : "";
            if (changes !== "" && body.approve) {
                throw new AgentRunError("invalid", "\"changes\" goes with \"approve\": false: the action is proposed again with them").withFields(fieldError("changes", "invalid"));
            }
            if (changes.length > MAX_CHANGES) {
                throw new AgentRunError("invalid", `"changes" is a text of at most ${MAX_CHANGES} characters`).withFields(fieldError("changes", "too_long", { max: MAX_CHANGES }));
            }
            resume = changes === "" ? { step, decision: body.approve ? "approved" : "rejected" } : { step, decision: "changes", answer: changes };
            decision = changes !== "" ? changes : `${body.approve ? "Approve" : "Reject"} ${String(detail.tool ?? "the action")}`;
        } else if (reason === "user") {
            const answer = typeof body?.answer === "string" ? body.answer.trim() : "";
            if (answer === "" || answer.length > 8000) {
                throw new AgentRunError("invalid", "\"answer\" is required: a text of at most 8000 characters")
                    .withFields(answer === "" ? fieldError("answer", "required") : fieldError("answer", "too_long", { max: 8000 }));
            }
            resume = { step, decision: "answer", answer };
            decision = answer;
        } else if (reason === "budget" && detail.credits === "run_cap") {
            // 3.1.22: its own cap: it goes on with a higher one (the percent of the period still applies)
            const used = Number(detail.used ?? 0);
            if (typeof body?.maxCredits !== "number" || body.maxCredits <= used) {
                throw new AgentRunError("invalid", `"max_credits" is required: more than the ${used} credits the run used`)
                    .withFields(fieldError("max_credits", body?.maxCredits === undefined ? "required" : "invalid"));
            }
            resume = { step: null, decision: "continue" };
            decision = `Continue up to ${body.maxCredits} credits`;
        } else if (reason === "budget") {
            const balance = (await currentCreditMeter()?.balanceOf?.({ userId: run.user_id })) ?? null;
            if (balance !== null && balance.available <= 0) {
                // The client of an agency asks its agency, and never reads the numbers of its wallet
                if (balance.agency) throw new AgentRunError("no_credits", noCreditsOfAgency(balance.agency).message, { paid_by_agency: balance.agency });
                throw new AgentRunError("no_credits", getMessage(ConstMessagesJson.AI_RUN_NO_CREDITS),
                    { balance: balance.balance, reserved: balance.reserved, available: balance.available });
            }
            resume = { step: null, decision: "continue" };
            override = true;
        }

        await withTransaction(async (manager) => {
            const moved = await this.runs.moveRun(run.id, ["paused"], {
                status: "queued", pause_reason: null, pause_detail: null, resume_decision: JSON.stringify(resume),
                budget_override: override, resumes: run.resumes + 1,
                ...(typeof body?.maxCredits === "number" ? { max_credits: body.maxCredits } : {}),
            }, null, manager);
            if (!moved) throw new AgentRunError("not_paused", getMessage(ConstMessagesJson.AI_RUN_NOT_PAUSED));
            const job = await jobQueue.enqueue(AGENT_RUN_JOB, { runId: run.id }, { manager, idempotencyKey: `${AGENT_RUN_JOB}:${run.id}:${run.resumes + 1}` });
            await this.runs.moveRun(run.id, ["queued"], { job_id: job.id }, null, manager);
            if (run.conversation_id) {
                await this.conversations.append(run.conversation_id, [{ role: "user", kind: "run_decision", runId: run.id, content: decision }]);
            }
            await this.publish("ai_run.continued", run.id, run.name, viewer, context, { decision: resume.decision });
        });
        return this.find(viewer, run.id);
    }

    /**
     * 3.1.22: a failed run is queued again. Its steps that ended come from their checkpoints (not run nor charged again);
     * the step that failed runs again.
     */
    async retry(viewer: AIViewer, id: string, context: EventContext): Promise<StoredRun> {
        const { run } = await this.ownedRun(viewer, id);
        if (run.status !== "failed") throw new AgentRunError("not_failed", getMessage(ConstMessagesJson.AI_RUN_NOT_FAILED));
        if (agentRunDefinition(run.name) === null) throw new AgentRunError("unknown_agent", getMessage(ConstMessagesJson.AI_RUN_UNKNOWN_AGENT));
        await withTransaction(async (manager) => {
            const moved = await this.runs.moveRun(run.id, ["failed"], {
                status: "queued", pause_reason: null, pause_detail: null, resume_decision: null, error_code: null, error_message: null,
                finished_date: null, resumes: run.resumes + 1,
            }, null, manager);
            if (!moved) throw new AgentRunError("not_failed", getMessage(ConstMessagesJson.AI_RUN_NOT_FAILED));
            const job = await jobQueue.enqueue(AGENT_RUN_JOB, { runId: run.id }, { manager, idempotencyKey: `${AGENT_RUN_JOB}:${run.id}:${run.resumes + 1}` });
            await this.runs.moveRun(run.id, ["queued"], { job_id: job.id }, null, manager);
            if (run.conversation_id) {
                await this.conversations.append(run.conversation_id, [{ role: "user", kind: "run_decision", runId: run.id, content: "Retry" }]);
            }
            await this.publish("ai_run.continued", run.id, run.name, viewer, context, { decision: "retry" });
        });
        return this.find(viewer, run.id);
    }

    /** A paused run ends now with its partial result as its answer. */
    async close(viewer: AIViewer, id: string, context: EventContext): Promise<StoredRun> {
        const { run, steps } = await this.ownedRun(viewer, id);
        if (run.status !== "paused" ||
            !(await this.lifecycle.close(run, ["paused"], null, "closed", partialOf(run.name, steps), context, "Close with the partial result"))) {
            throw new AgentRunError("not_paused", getMessage(ConstMessagesJson.AI_RUN_NOT_PAUSED));
        }
        return this.find(viewer, run.id);
    }

    /**
     * Cancel is a close: the run ends with its partial result and its held credits are released. A
     * paused run, or a queued one that no worker took yet, ends now; a running one stops at its next
     * step (cancel_requested), and its worker ends it.
     */
    async cancel(viewer: AIViewer, id: string, context: EventContext): Promise<StoredRun> {
        const { run, steps } = await this.ownedRun(viewer, id);
        const partial = partialOf(run.name, steps);
        if (run.status === "paused") {
            // false: another request moved it in the same moment (continued, closed)
            if (!(await this.lifecycle.close(run, ["paused"], null, "canceled", partial, context, "Cancel"))) {
                throw new AgentRunError("finished", getMessage(ConstMessagesJson.AI_RUN_FINISHED));
            }
            return this.find(viewer, run.id);
        }
        if (!OPEN_RUN_STATES.includes(run.status) || !(await this.runs.requestCancel(run.id))) {
            throw new AgentRunError("finished", getMessage(ConstMessagesJson.AI_RUN_FINISHED));
        }
        // A job that no worker took yet is canceled with it; else the worker sees the request at its next step
        if (run.status === "queued" && run.job_id !== null && await new JobRepository().cancel(run.job_id)) {
            await this.lifecycle.close(run, ["queued"], null, "canceled", partial, context, "Cancel");
        } else {
            await withTransaction(async () => {
                if (run.conversation_id) {
                    await this.conversations.append(run.conversation_id, [{ role: "user", kind: "run_decision", runId: run.id, content: "Cancel" }]);
                }
                await this.publish("ai_run.canceled", run.id, run.name, viewer, context);
            });
        }
        return this.find(viewer, run.id);
    }

    /** The run [id] of the viewer (only the owner acts on it, not even the super admin). */
    private async ownedRun(viewer: AIViewer, id: string): Promise<StoredRun> {
        return this.find({ userId: viewer.userId, isAdmin: false }, id);
    }

    private publish(event: "ai_run.started" | "ai_run.continued" | "ai_run.canceled", id: string, name: string, viewer: AIViewer,
                    context: EventContext, extra: Record<string, unknown> = {}): Promise<void> {
        return eventBus.publish(event as any, { id, name, userId: viewer.userId, organizationId: context.organizationId ?? null, context, ...extra } as any);
    }
}

/** The detail of a pause (JSON), or {}. */
export function parseDetail(text: string | null): Record<string, any> {
    try {
        const value = text ? JSON.parse(text) : {};
        return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
}

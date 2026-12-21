import { withTransaction } from "tenshi/persistance/Transaction";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { EventContext } from "tenshi/events/TenshiEvents";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { AIUsage } from "tenshi/ai/AITypes";
import { currentCreditMeter } from "tenshi/ai/usage/CreditMeter";
import { AiRun } from "tenshi/ai/entities/AiRun";
import { ConversationStore, StoredMessageInput } from "tenshi/ai/memory/ConversationStore";
import { agentRunDefinition } from "tenshi/ai/agents/AgentRuns";
import { PauseReason, RunErrorCode } from "tenshi/ai/agents/RunErrors";
import { failMessage, pauseMessage } from "tenshi/ai/agents/RunMessages";
import { RunRepository } from "tenshi/ai/agents/RunRepository";
import { lastAgentText, RunStep, summarize } from "tenshi/ai/agents/RunStore";

/*
    The ends of a run of agents, the same for the worker of the run, the routes and the
    job of the stuck runs. Each one is ONE transaction: the change of state of the run (only from the
    states it may come from, and only while the worker holds its lease when there is one), the
    message of its conversation (the pause, the answer, the error) and its event (published after
    the commit). After it, every credit the run still holds is released (a call that never ended):

        complete   completed with the output
        pause      paused with its reason and what it asks (budget, approval, user, limit, stalled)
        fail       failed with a clear error
        close      completed with the partial result (closed or canceled before its end)
*/

/** The partial result of a run: what its definition says, or the last answer of an agent. */
export function partialOf(name: string, steps: RunStep[]): string {
    const definition = agentRunDefinition(name);
    return definition?.partial ? definition.partial(steps) : lastAgentText(steps);
}

export class RunLifecycle {
    constructor(readonly runs: RunRepository = new RunRepository(),
                readonly conversations: ConversationStore = new ConversationStore()) {}

    /** completed with [output] (the answer of the run goes to its conversation; 3.1.23: with [made], its model, credits and tools). */
    async complete(run: AiRun, leaseToken: string, output: string, usage: AIUsage, made: Partial<StoredMessageInput> = {},
                   reason: "out_of_bounds" | "unconfirmed" | null = null): Promise<boolean> {
        return this.end(run, ["running"], leaseToken, {
            status: "completed", output, output_preview: summarize(output, 1000), is_partial: false, lease_token: null,
            resume_decision: null, finished_date: new Date(), ...(reason === null ? {} : { close_reason: reason }),
        }, [{ ...made, role: "assistant", kind: "message", runId: run.id, content: output, usage }], "ai_run.completed", { partial: false });
    }

    /** paused with [reason] and [detail] (the message says why and what it asks). */
    async pause(run: AiRun, from: string[], leaseToken: string | null, reason: PauseReason, detail: Record<string, unknown>): Promise<boolean> {
        return this.end(run, from, leaseToken, {
            status: "paused", pause_reason: reason, pause_detail: JSON.stringify(detail), lease_token: null, resume_decision: null,
        }, [{ role: "assistant", kind: "run_pause", runId: run.id, content: pauseMessage(reason, detail) }], "ai_run.paused", { reason });
    }

    /** failed: [code] is what the person reads (in words); [error], masked and short, is for who runs the application. */
    async fail(run: AiRun, from: string[], leaseToken: string | null, error: string, code: RunErrorCode): Promise<boolean> {
        const message = summarize(error, 500);
        return this.end(run, from, leaseToken, {
            status: "failed", error_code: code, error_message: message, lease_token: null, resume_decision: null, finished_date: new Date(),
        }, [{ role: "assistant", kind: "run_error", runId: run.id, content: failMessage(code, run.user_id ? await languageOfUser(run.user_id) : "en") }],
        "ai_run.failed", { error: message, code });
    }

    /** completed with the partial result: closed (POST /close) or canceled (POST /cancel). */
    async close(run: AiRun, from: string[], leaseToken: string | null, reason: "closed" | "canceled", partial: string,
                context: EventContext = systemContext(), decision: string | null = null): Promise<boolean> {
        const messages: StoredMessageInput[] = [];
        if (decision !== null) messages.push({ role: "user", kind: "run_decision", runId: run.id, content: decision });
        messages.push({ role: "assistant", kind: "run_partial", runId: run.id, content: partial });
        return this.end(run, from, leaseToken, {
            status: "completed", output: partial, output_preview: summarize(partial, 1000), is_partial: true, close_reason: reason,
            lease_token: null, pause_reason: null, pause_detail: null, resume_decision: null, finished_date: new Date(),
        }, messages, reason === "closed" ? "ai_run.closed" : "ai_run.canceled", {}, context);
    }

    /** One end: the state, the messages and the event together; then the credits still held are released. */
    private async end(run: AiRun, from: string[], leaseToken: string | null, changes: Partial<AiRun>, messages: StoredMessageInput[],
                      event: "ai_run.completed" | "ai_run.paused" | "ai_run.failed" | "ai_run.closed" | "ai_run.canceled",
                      extra: Record<string, unknown>, context: EventContext = systemContext()): Promise<boolean> {
        const moved = await withTransaction(async (manager) => {
            if (!(await this.runs.moveRun(run.id, from, changes as any, leaseToken, manager))) return false;
            if (run.conversation_id) await this.conversations.append(run.conversation_id, messages);
            await eventBus.publish(event as any, { id: run.id, name: run.name, userId: run.user_id, organizationId: run.tenant_id, context, ...extra } as any);
            await publishRunOutcome(run, event, extra, context);
            return true;
        });
        if (moved) await releaseRunCredits(run.id);
        return moved;
    }
}

/**
 * Phase 4: the two facts of a run the outgoing webhooks offer (WEBHOOKS.EVENTS), in plain names: it waits for a person to approve
 * something, or it ended (how). Ids and small facts only.
 */
async function publishRunOutcome(run: AiRun, event: string, extra: Record<string, unknown>, context: EventContext): Promise<void> {
    const base = { runId: run.id, name: run.name, userId: run.user_id ?? null, organizationId: run.tenant_id ?? null, context };
    if (event === "ai_run.paused") {
        if (extra.reason === "approval") await eventBus.publish("ai_run.waiting_approval", base);
        return;
    }
    const status = event === "ai_run.completed" ? "completed" : event === "ai_run.failed" ? "failed" : event === "ai_run.closed" ? "closed" : "canceled";
    await eventBus.publish("ai_run.finished", { ...base, status, partial: status === "closed" || status === "canceled" });
}

/**
 * Frees the credits a run still holds (B2 reservations of calls that never ended). It never breaks
 * the end of the run: when it cannot be done now, the job of the credits frees them when they expire.
 */
export async function releaseRunCredits(runId: string): Promise<number> {
    try {
        return (await currentCreditMeter()?.releaseRun?.(runId)) ?? 0;
    } catch (error: any) {
        debuggingMessage(`The credits held by the run ${runId} were not released now: ${String(error?.message ?? error)}`);
        return 0;
    }
}

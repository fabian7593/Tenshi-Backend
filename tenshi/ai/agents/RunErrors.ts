/*
    How a run of agents stops before its end. The orchestrator throws them; the worker of
    the run (AgentRunExecutor.ts) turns each one into the state of the run:

        RunPausedError       paused, with its reason and what the person must decide
        RunStoppedError      completed with the partial result (the user canceled it)
        RunLeaseLostError    nothing: another worker owns the run now (this one lost its lease)
        RunReplayError       failed: the code of the orchestration no longer matches its checkpoints
*/

/** Why a run waits for a person. */
export type PauseReason = "budget" | "approval" | "user" | "limit" | "stalled";

export const PAUSE_REASONS: ReadonlyArray<PauseReason> = ["budget", "approval", "user", "limit", "stalled"];

/** The run stops here until a person continues it (or closes it). [detail] is JSON: what the person sees. */
export class RunPausedError extends Error {
    constructor(readonly reason: PauseReason, readonly detail: Record<string, unknown> = {}) {
        super(`The run paused (${reason})`);
        this.name = "RunPausedError";
    }
}

/** The user asked the run to stop (POST /ai/runs/:id/cancel): it ends with what it has. */
export class RunStoppedError extends Error {
    constructor() {
        super("The run was canceled");
        this.name = "RunStoppedError";
    }
}

/** This worker no longer owns the run (its lease ended and another worker took it): it writes nothing more. */
export class RunLeaseLostError extends Error {
    constructor(runId: string) {
        super(`The run ${runId} belongs to another worker now`);
        this.name = "RunLeaseLostError";
    }
}

/** A checkpoint does not match the step the code asks for now (the orchestration was changed). */
export class RunReplayError extends Error {
    constructor(index: number, saved: string, wanted: string) {
        super(`The step ${index} of this run was "${saved}" and the orchestration now asks for "${wanted}": ` +
              "a run cannot go on after its orchestration changed (start a new run)");
        this.name = "RunReplayError";
    }
}

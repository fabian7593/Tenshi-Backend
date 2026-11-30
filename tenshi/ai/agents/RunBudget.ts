import { RunPausedError } from "tenshi/ai/agents/RunErrors";

/*
    The pause of a run at N % of the credits. The worker of a run says here, while the
    run works, whether its owner already chose to go on past the percent (budget_override). The
    module credits checks it before EVERY reservation of a call of that run (setReservationCheck of
    tenshi/credits/CreditService.ts, see tenshi/credits/CreditBudget.ts) and throws
    RunBudgetPauseError before the call that would cross the percent: nothing is sent to the model
    and nothing is charged, and the run pauses with the reason "budget".

    The registry is in the memory of the process on purpose: the calls of a run are always made by
    the worker that runs it, in this same process. A call with a run id that is not here (a call of
    a run outside the queue, a test) is not checked.
*/

export interface RunBudgetRule {
    /** true = the owner continued after a pause of the budget: only running out of credits stops it */
    override: boolean;
}

const working = new Map<string, RunBudgetRule>();

/** The run [runId] works in this process from now on (its calls are checked). */
export function trackRunBudget(runId: string, rule: RunBudgetRule): void {
    working.set(runId, { ...rule });
}

/** The run stopped working in this process. */
export function untrackRunBudget(runId: string): void {
    working.delete(runId);
}

/** The rule of a run that works in this process, or null. */
export function runBudgetOf(runId: string | null | undefined): RunBudgetRule | null {
    return runId ? working.get(runId) ?? null : null;
}

/** The call would take the credits used in the period past [percent]: the run pauses before it. */
export class RunBudgetPauseError extends RunPausedError {
    constructor(readonly percent: number, readonly usedPercent: number, readonly available: number) {
        super("budget", { percent, used_percent: usedPercent, available });
        this.name = "RunBudgetPauseError";
    }
}

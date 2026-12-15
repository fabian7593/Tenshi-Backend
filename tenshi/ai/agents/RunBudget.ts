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
    /** 3.1.22: the cap of credits of the run (null: none), checked even after an override of the percent */
    cap?: number | null;
    /** 3.1.22: the credits the run used so far */
    used?: () => number;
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

/**
 * 3.1.22: the call would take the run past its own cap: it pauses before it (detail credits "run_cap", with [needed], the
 * credits the call holds, so a client offers a cap that lets it go on).
 */
export class RunCapPauseError extends RunPausedError {
    constructor(readonly used: number, readonly cap: number, readonly needed: number) {
        super("budget", { credits: "run_cap", used, cap, needed });
        this.name = "RunCapPauseError";
    }
}

/** 3.1.22: whether holding [amount] more would take the run past its cap (reaching it exactly does not). */
export function crossesRunCap(rule: RunBudgetRule | null, amount: number): boolean {
    if (rule === null || rule.cap === null || rule.cap === undefined) return false;
    return (rule.used?.() ?? 0) + amount > rule.cap;
}

/** The call would take the credits used in the period past [percent]: the run pauses before it. */
export class RunBudgetPauseError extends RunPausedError {
    constructor(readonly percent: number, readonly usedPercent: number, readonly available: number) {
        super("budget", { percent, used_percent: usedPercent, available });
        this.name = "RunBudgetPauseError";
    }
}

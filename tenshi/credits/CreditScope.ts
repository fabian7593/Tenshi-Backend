import { AsyncLocalStorage } from "async_hooks";
import { RunCapPauseError } from "tenshi/ai/agents/RunBudget";

/*
    3.1.26: the most credits a piece of work may use, whatever it calls inside (the model, the check of the rules, a search of
    the web). CreditService asks before every hold and adds every charge, so work that nobody watches (tenshi/schedules) never
    passes what the person allowed: the call that would is refused before it is sent.

        const scope = { cap: 50, used: 0, refused: false };
        await withCreditScope(scope, () => work());    // scope.used: what it was charged

    The caps of the month and the credits of the owner are checked as always.
*/
export interface CreditScope {
    /** null: no cap, only the count */
    readonly cap: number | null;
    used: number;
    /** Whether a call was refused by the cap */
    refused: boolean;
}

const storage = new AsyncLocalStorage<CreditScope>();

export function withCreditScope<T>(scope: CreditScope, work: () => Promise<T>): Promise<T> {
    return storage.run(scope, work);
}

/** Throws RunCapPauseError when holding [amount] more would take the running work past its cap. */
export function holdInScope(amount: number): void {
    const scope = storage.getStore();
    if (scope === undefined || scope.cap === null || scope.used + amount <= scope.cap) return;
    scope.refused = true;
    throw new RunCapPauseError(scope.used, scope.cap, amount);
}

export function chargeScope(credits: number): void {
    const scope = storage.getStore();
    if (scope !== undefined) scope.used += credits;
}

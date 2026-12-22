import ConfigManager, { pausePercent } from "tenshi/config/ConfigManager";
import { crossesRunCap, RunBudgetPauseError, RunCapPauseError, runBudgetOf } from "tenshi/ai/agents/RunBudget";
import { defaultPlanCode, getPlan, limitOf } from "tenshi/billing/Plans";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { CreditOwner } from "tenshi/credits/CreditOwner";
import { coveringAgencyOf } from "tenshi/tenancy/AgencyAccess";
import type { CreditRepository } from "tenshi/credits/CreditRepository";
import { ReservationCheck, ReservationState } from "tenshi/credits/CreditService";

/*
    A run of agents pauses BEFORE the call that would take the credits used in the period
    past a percent (AI.CREDITS.PAUSE_AT_PERCENT, 90 by default; a plan sets its own in plan_limits
    with the metric "ai_credits_pause_at_percent"). It is the check of the reservations of B2
    (setReservationCheck): it runs with the wallet locked, so two calls of the same owner never
    decide at the same time, and nothing is reserved nor sent to the model when the run pauses.

    How the percent is measured (the decision, and why):

        spent   = what the calls consumed since the credits of the plan of this period were given
                  (the last lot "grant" of the wallet; the start of the month when the plan gives none)
        budget  = spent + balance   (every credit the owner had for this period)
        used    = spent + reserved + the credits this call wants to hold
        pause when used > percent of budget   (reaching the percent exactly does not pause)

    So the budget is the credits of the period of the plan, PLUS the packs (and the adjustments and
    what a ROLLOVER plan carried over), whether they came before or during the period. Why the packs
    count: a pack is bought precisely to keep working. If the percent were only of the credits of the
    plan, a run would pause at every call once 90 % of the plan was used, even with a full pack; and
    buying a pack after a pause would not let the run go on. With the packs in the budget, a pack
    lowers the percent used and the run continues. The credits that expired or were refunded are not
    "spent" (no call used them). At 100 % the run pauses exactly when the call would not fit in what
    is available (the same moment the reservation would answer "insufficient credits").

    The estimate of a call (its input and max_tokens) is what decides, not the real usage: the run may
    pause a little before the percent, never after it.
*/

/** The metric of plan_limits with the percent of a plan (1 to 100). */
export const PAUSE_AT_PERCENT_METRIC = "ai_credits_pause_at_percent";

/** The percent of the period that would be used after holding [state.amount] (rounded down). */
export function usedPercentAfter(state: Pick<ReservationState, "balance" | "reserved" | "amount">, spent: number): number {
    const budget = spent + state.balance;
    if (budget <= 0) return 100;
    return Math.floor(((spent + state.reserved + state.amount) * 100) / budget);
}

/** Whether holding [state.amount] would take the used credits of the period past [percent] (see the top). */
export function crossesPausePercent(state: Pick<ReservationState, "balance" | "reserved" | "amount">, spent: number, percent: number): boolean {
    const budget = spent + state.balance;
    // No credits at all: the reservation itself answers "insufficient credits"
    if (budget <= 0) return false;
    return (spent + state.reserved + state.amount) * 100 > percent * budget;
}

/** Who reads the current subscription of an owner (the repository of billing). */
type SubscriptionReader = Pick<SubscriptionRepository, "currentOf">;

/** The percent of [owner]: the one of its plan (plan_limits), else AI.CREDITS.PAUSE_AT_PERCENT. */
export async function pausePercentOf(owner: CreditOwner, subscriptions: SubscriptionReader): Promise<number> {
    const fallback = ConfigManager.getInstance().getConfig().AI.CREDITS.PAUSE_AT_PERCENT;
    // A client workspace its agency pays for has the plan of the agency, also when it uses its own credits
    const current = await subscriptions.currentOf((await coveringAgencyOf(owner.id)) ?? owner.id);
    const planCode = current && (await getPlan(current.plan_code)) ? current.plan_code : await defaultPlanCode();
    const limit = await limitOf(planCode, PAUSE_AT_PERCENT_METRIC);
    return limit === null ? fallback : pausePercent(limit, fallback);
}

/**
 * The reservation check of the runs (the module credits sets it when it loads): only the calls of a
 * run that works in this process and whose owner did not choose to go on past the percent.
 */
export function runBudgetCheck(repository: Pick<CreditRepository, "spentInPeriod">, subscriptions: SubscriptionReader | null = null): ReservationCheck {
    let reader = subscriptions;
    return async (state) => {
        const rule = runBudgetOf(state.runId);
        // 3.1.22: the cap of the run first (an override of the percent does not lift it)
        if (rule !== null && crossesRunCap(rule, state.amount)) throw new RunCapPauseError(rule.used?.() ?? 0, rule.cap as number, state.amount);
        if (rule === null || rule.override) return;
        // Created on the first call of a run (the database is connected by then)
        reader = reader ?? new SubscriptionRepository();
        const percent = await pausePercentOf(state.owner, reader);
        const spent = await repository.spentInPeriod(state.walletId);
        if (crossesPausePercent(state, spent, percent)) {
            throw new RunBudgetPauseError(percent, usedPercentAfter(state, spent), state.available);
        }
    };
}

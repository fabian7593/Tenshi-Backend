import { getPlan } from "tenshi/billing/Plans";
import { SubscriptionError } from "tenshi/billing/SubscriptionService";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import { seatsUsedOf } from "tenshi/billing/OwnerPlan";
import { MAX_SEATS, isSeatQuantity, limitsWithSeats } from "tenshi/billing/SeatPricing";
import { fieldError } from "@TenshiJS/errors/FieldErrors";

/*
    Plan fit (2.1p): whether what a company has ACTIVE now fits a plan. Only the limits that count what exists are read (a stock, see
    LiveUsage.ts): the members (the seats: active members plus pending invitations) and the client workspaces of an agency (not paused,
    not handed over, not closed). The quotas of a period (*_per_month...) never count: they start again by themselves.

        await planFitOf(organizationId, "free")
            { plan_code: "free", fits: false, over: [{ metric: "members", limit: 2, used: 3, members: 3, invitations: 0 }] }

    A voluntary move to a plan that does not fit (POST /me/subscription, POST /me/subscription/change, a downgrade scheduled for the end
    of the period) is refused with 409 plan_over_limit and data.over: the owner adjusts first (removes or suspends people, cancels
    invitations, pauses, hands over or closes workspaces). A plan that shrinks without that choice (a cancel, an expiry, the platform)
    is never refused: what does not fit is paused (the module organizations, PlanFitEnforcement.ts).

    2.1r: on a per-seat price (and on a gift with seats) the limit of members is the number of seats, not the one of the plan: the fit gets
    that number ([quantity]) and answers it. Fewer seats than the ones in use are refused with the same 409.

    The module that owns the rows registers how to count them (registerPlanFit), so billing never imports it. Without an organization
    (single mode: the owner is a person) nothing is counted and every plan fits.
*/

/** What a company has active now for one metric (null from the counter: the metric does not apply now, its switch is off). */
export interface FitUsage {
    used: number;
    /** Only for members: the active members and the pending invitations that make up [used] */
    members?: number;
    invitations?: number;
}

/** One metric the plan fit reads. */
export interface FitRule {
    metric: string;
    /** The limit when the plan has none: null = no cap (members), 0 = none allowed (client_workspaces is opt-in) */
    missing: number | null;
    count: (organizationId: string) => Promise<FitUsage | null>;
}

/** A metric over the limit of the plan. */
export interface FitOver {
    metric: string;
    limit: number;
    used: number;
    members?: number;
    invitations?: number;
}

/** The answer of the fit. */
export interface PlanFit {
    plan_code: string;
    fits: boolean;
    over: FitOver[];
    /** 2.1r: the seats it was measured with (only when the members are the seats that are bought) */
    quantity?: number;
}

const rules = new Map<string, FitRule>();

/** [rule] is read by the fit from now on (the last registration of a metric wins). */
export function registerPlanFit(rule: FitRule): void {
    rules.set(rule.metric, rule);
}

/** What was measured for one metric, with the rule of its missing limit. */
export interface FitMeasure extends FitUsage {
    metric: string;
    missing: number | null;
}

/** The fit of [planCode] with [limits] against what was measured (pure: no database). */
export function fitOf(planCode: string, limits: Readonly<Record<string, number>>, measured: ReadonlyArray<FitMeasure>): PlanFit {
    const over: FitOver[] = [];
    for (const measure of measured) {
        const limit = limits[measure.metric] ?? measure.missing;
        if (limit === null || measure.used <= limit) continue;
        over.push({
            metric: measure.metric, limit, used: measure.used,
            ...(measure.members !== undefined ? { members: measure.members } : {}),
            ...(measure.invitations !== undefined ? { invitations: measure.invitations } : {}),
        });
    }
    return { plan_code: planCode, fits: over.length === 0, over };
}

/**
 * Whether what [organizationId] has active now fits the plan [planCode] (null organization: single mode, it always fits). [quantity]: the
 * seats that take the place of the limit of members (null: the plan as it is).
 */
export async function planFitOf(organizationId: string | null, planCode: string, quantity: number | null = null): Promise<PlanFit> {
    const plan = await getPlan(planCode);
    if (organizationId === null || plan === null) return { plan_code: planCode, fits: true, over: [] };
    const measured: FitMeasure[] = [];
    for (const rule of rules.values()) {
        const usage = await rule.count(organizationId);
        if (usage !== null) measured.push({ ...usage, metric: rule.metric, missing: rule.missing });
    }
    const fit = fitOf(planCode, limitsWithSeats(plan.limits, quantity), measured);
    return quantity === null ? fit : { ...fit, quantity };
}

/** What is over and how to fix it, for the info of the 409 (English, for developers: the web reads data.over). */
export function overLimitMessage(fit: PlanFit): string {
    const parts = fit.over.map(over => over.metric === "members"
        ? `${over.limit} ${fit.quantity === undefined ? "members" : "seats"} (active members plus pending invitations) and the organization has ${over.used}`
        : over.metric === "client_workspaces"
            ? `${over.limit} active client workspaces and the agency has ${over.used}`
            : `${over.limit} ${over.metric} and the organization has ${over.used}`);
    return `The plan "${fit.plan_code}" allows ${parts.join("; ")}. Before moving to it, remove or suspend people, cancel pending invitations, ` +
        `${fit.quantity === undefined ? "" : "buy more seats, "}or pause, hand over or close client workspaces`;
}

/** The refusal of a voluntary move to a plan that does not fit (409 plan_over_limit with data.over). */
export class PlanOverLimitError extends SubscriptionError {
    constructor(public readonly fit: PlanFit) {
        super("plan_over_limit", overLimitMessage(fit));
    }
}

/**
 * 2.1r: the seats to charge for [price] when the client asked for [asked] (null: it said nothing). A per-seat price without a number takes
 * [kept] (the seats the subscription has) or, without one, the seats [organizationId] uses now, 1 at least. null = the price is not per
 * seat (asking for a number of seats is then a 400 that names the field). Whether they are enough is assertPlanFits.
 */
export async function seatsToBuy(organizationId: string | null, price: CatalogPrice, asked: number | null, kept: number | null = null): Promise<number | null> {
    if (!price.perSeat) {
        if (asked === null) return null;
        throw new SubscriptionError("invalid_request", "quantity is only for a price per seat (per_seat in GET /plans)").withFields(fieldError("quantity", "invalid"));
    }
    if (asked !== null && !isSeatQuantity(asked)) throw badQuantity();
    return asked ?? kept ?? Math.min(MAX_SEATS, Math.max(1, await seatsUsedOf(organizationId)));
}

/** The 400 of a number of seats that is not a whole number from 1 to MAX_SEATS. */
export function badQuantity(missing: boolean = false): SubscriptionError {
    return new SubscriptionError("invalid_request", `quantity must be a whole number of seats from 1 to ${MAX_SEATS}`)
        .withFields(missing ? fieldError("quantity", "required") : fieldError("quantity", "out_of_range", { min: 1, max: MAX_SEATS }));
}

/** Refuses (PlanOverLimitError) when what [organizationId] has active does not fit [planCode] (with [quantity] seats, see planFitOf). */
export async function assertPlanFits(organizationId: string | null, planCode: string, quantity: number | null = null): Promise<void> {
    const fit = await planFitOf(organizationId, planCode, quantity);
    if (!fit.fits) throw new PlanOverLimitError(fit);
}

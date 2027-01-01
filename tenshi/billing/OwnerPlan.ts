import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { defaultPlanCode, getPlan, getPrice } from "tenshi/billing/Plans";
import { liveCounterOf } from "tenshi/billing/LiveUsage";
import { SEATS_METRIC, limitsWithSeats, seatPricingAvailable } from "tenshi/billing/SeatPricing";
import { coveringAgencyOf } from "tenshi/tenancy/AgencyAccess";

/*
    The plan an owner has NOW and the limits that apply to it, in one place (2.1r): the seats check, the enforcement of the plan fit,
    GET /me/usage, GET /me/subscription and the overview of an agency read it here, so they all agree on how many people fit.

        const plan = await ownerPlanOf(organizationId);
            { code: "team", quantity: 5, perSeat: true, limits: { members: 5, exports_per_month: 100 } }

    The limits are the ones of the plan, with the seats of the subscription in the place of "members" when it has them (see
    SeatPricing.ts). A client workspace its agency pays for has the plan and the seats of the agency.
*/

/** The plan of an owner now. */
export interface OwnerPlan {
    /** The plan of its current subscription, else the default plan (null: there is none) */
    code: string | null;
    /** The seats of the subscription, bought or given (null: the plan is not by seat, its own limit "members" applies) */
    quantity: number | null;
    /** The subscription pays by seat: more seats can be bought (a gift with seats does not) */
    perSeat: boolean;
    /** The limits that apply (a metric that is missing has no limit) */
    limits: Record<string, number>;
}

/** What GET /me/subscription and GET /me/usage say about the seats of a company. */
export interface SeatUse {
    per_seat: boolean;
    /** The seats bought (or given); null when the plan is not by seat */
    quantity: number | null;
    /** How many people fit (null: no limit) */
    limit: number | null;
    /** Active members plus pending invitations */
    used: number;
    available: number | null;
}

/** The plan of [ownerId] now: a person in single mode, an organization in multi-tenant mode. */
export async function ownerPlanOf(ownerId: string, repository: SubscriptionRepository = new SubscriptionRepository()): Promise<OwnerPlan> {
    const current = await repository.currentOf((await coveringAgencyOf(ownerId)) ?? ownerId);
    const plan = current ? await getPlan(current.plan_code) : null;
    const code = current && plan ? current.plan_code : await defaultPlanCode();
    const quantity = current && plan && current.quantity !== null && current.quantity !== undefined ? Number(current.quantity) : null;
    const perSeat = current !== null && quantity !== null && !current.complimentary && (await getPrice(current.price_id))?.perSeat === true;
    return { code, quantity, perSeat, limits: limitsWithSeats((plan ?? await getPlan(code))?.limits ?? {}, quantity) };
}

/**
 * Whether [ownerId] has a plan of its own now: bought, on trial or given by an admin. The plan everybody gets without a subscription does
 * not count.
 */
export async function hasOwnPlan(ownerId: string, repository: SubscriptionRepository = new SubscriptionRepository()): Promise<boolean> {
    return (await repository.currentOf((await coveringAgencyOf(ownerId)) ?? ownerId)) !== null;
}

/** The people [organizationId] holds seats for now: active members plus pending invitations (0 when nobody counts them). */
export async function seatsUsedOf(organizationId: string | null): Promise<number> {
    const count = liveCounterOf(SEATS_METRIC);
    return organizationId === null || count === undefined ? 0 : count(organizationId);
}

/** The seats of [organizationId], on [plan], for the screens. null: the app has no seats (single mode, or TENANCY.SEATS is off). */
export async function seatUseOf(organizationId: string | null, plan: OwnerPlan): Promise<SeatUse | null> {
    if (organizationId === null || !seatPricingAvailable()) return null;
    const used = await seatsUsedOf(organizationId);
    const limit = plan.limits[SEATS_METRIC] ?? null;
    return { per_seat: plan.perSeat, quantity: plan.quantity, limit, used, available: limit === null ? null : Math.max(0, limit - used) };
}

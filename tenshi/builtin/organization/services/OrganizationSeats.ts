import { EntityManager } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { hasBetterPlan } from "@TenshiJS/billing/Plans";
import { ownerPlanOf } from "@TenshiJS/billing/OwnerPlan";
import { SEATS_METRIC } from "@TenshiJS/billing/SeatPricing";
import { registerLiveUsage } from "@TenshiJS/billing/LiveUsage";
import { registerPlanFit } from "@TenshiJS/billing/PlanFit";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    Seats: the plan limit "members" counts the ACTIVE members of a company plus its PENDING invitations (an invitation that
    has not expired holds its seat, so two invitations never go past the last free seat). Inviting, adding a member,
    bringing a suspended one back and accepting an invitation all pass through assertSeatFree(), inside their own transaction:
    it locks the row of the company first, so two requests at the same moment are done one after the other and the count
    they read is the count the other one left.

    It is a no-op unless the app is multi-tenant, TENANCY.SEATS is on and the module billing is on; a plan without the limit
    "members" has no cap. A refused request answers 402 in the shape of the other limits: data { reason: "seats_limit",
    metric: "members", limit, used, plan, upgrade_available, per_seat }.

    2.1r: on a plan paid per seat the limit is the number of seats the company bought (the quantity of its subscription), and the one of
    the plan does not count; the same for a complimentary plan given with seats (see tenshi/billing/OwnerPlan.ts).
*/

export interface SeatsInfo {
    /** null: no cap */
    limit: number | null;
    /** Active members + pending invitations */
    used: number;
    members: number;
    invitations: number;
    plan: string | null;
    /** Another plan for sale allows more seats */
    upgrade_available: boolean;
    /** 2.1r: the plan is paid per seat: more of them can be bought without changing it */
    per_seat: boolean;
}

/** The refusal of a seat: carries the numbers the answer shows (see OrganizationErrorRules). */
export class SeatsLimitError extends OrganizationRuleError {
    constructor(message: string, public readonly seats: SeatsInfo) {
        super("seats_limit", message);
    }
}

/** Whether the seats are enforced in this app now (read live: the switch changes without a restart). */
export function seatsEnforced(): boolean {
    return isMultiTenant() && ConfigManager.getInstance().getConfig().TENANCY.SEATS === true && isModuleActive("billing");
}

/** The plan of [organizationId]: the one of its current subscription (or the one of the agency that covers it), else the default plan. */
export async function planOf(organizationId: string): Promise<string | null> {
    return (await ownerPlanOf(organizationId)).code;
}

/** How many people fit in [organizationId]: the seats of its subscription, or the limit "members" of its plan (null: no cap). */
export async function seatLimitOf(organizationId: string): Promise<number | null> {
    return (await ownerPlanOf(organizationId)).limits[SEATS_METRIC] ?? null;
}

/** The active members and the pending invitations of a company now (two grouped counts, no row per member). */
async function seatCount(manager: EntityManager, organizationId: string): Promise<{ members: number; invitations: number }> {
    const [members] = await manager.query(
        "SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0", [organizationId]);
    const [invitations] = await manager.query(
        "SELECT COUNT(*) AS n FROM organization_invitations WHERE organization_id = ? AND status = 'pending' AND expires_at > ? AND is_deleted = 0", [organizationId, new Date()]);
    return { members: Number(members.n), invitations: Number(invitations.n) };
}

/** The seats of a company now. */
export async function seatsOf(manager: EntityManager, organizationId: string): Promise<SeatsInfo> {
    const { members, invitations } = await seatCount(manager, organizationId);
    const plan = await ownerPlanOf(organizationId);
    const limit = plan.limits[SEATS_METRIC] ?? null;
    return {
        limit, used: members + invitations, members, invitations, plan: plan.code,
        upgrade_available: limit !== null && await hasBetterPlan(plan.code, SEATS_METRIC, limit),
        per_seat: plan.perSeat,
    };
}

// GET /me/usage shows the seats as they are now: the same count the limit checks, not a counter of what was consumed
registerLiveUsage(SEATS_METRIC, async (organizationId) => {
    const { members, invitations } = await seatCount((await Database.getInstance()).manager, organizationId);
    return members + invitations;
});

// 2.1p: the plan fit reads the same count, while the seats are enforced (a plan without the limit "members" has no cap)
registerPlanFit({
    metric: SEATS_METRIC, missing: null,
    count: async (organizationId) => {
        if (!seatsEnforced()) return null;
        const { members, invitations } = await seatCount((await Database.getInstance()).manager, organizationId);
        return { used: members + invitations, members, invitations };
    },
});

/**
 * Refuses (SeatsLimitError, 402) when [adding] more seats would go past the limit. Call it INSIDE the transaction that
 * makes the member or the invitation, before doing it: it locks the row of the company until the commit. Pass [adding] 0 to
 * check that what already exists still fits (accepting an invitation: its own seat is already counted).
 */
export async function assertSeatFree(manager: EntityManager, organizationId: string, adding: number): Promise<void> {
    if (!seatsEnforced()) return;
    await manager.query("SELECT id FROM organizations WHERE id = ? FOR UPDATE", [organizationId]);
    const seats = await seatsOf(manager, organizationId);
    if (seats.limit !== null && seats.used + adding > seats.limit) {
        throw new SeatsLimitError(seats.per_seat
            ? `The organization has ${seats.limit} seats and uses ${seats.used} (active members plus pending invitations): remove an invitation or a member, or buy more seats (POST /me/subscription/seats)`
            : `The plan "${seats.plan ?? ""}" allows ${seats.limit} members (active members plus pending invitations) and the organization has ${seats.used}: remove an invitation or a member, or move to a plan with more members`,
        seats);
    }
}

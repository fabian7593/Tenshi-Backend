import { EntityManager } from "typeorm";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { systemContext } from "@TenshiJS/events/EventContext";
import { limitOf } from "@TenshiJS/billing/Plans";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { planOf, seatLimitOf, seatsEnforced } from "@TenshiJS/builtin/organization/services/OrganizationSeats";

/*
    2.1p (A3, ADR 0031): what does not fit the plan of a company is PAUSED, never deleted. A voluntary downgrade is refused before
    (PlanFit, 409 plan_over_limit); this is for what nobody chooses: a cancel that falls to the default plan, an expiry, a change of the
    platform, a downgrade that was scheduled and is applied, the plan of an agency that covers its workspaces. Cancelling is never blocked.

    reconcilePlanFit(organizationId) is the one entry, idempotent (it reads the state and fixes it; running it twice changes nothing):

      1. seats (TENANCY.SEATS with billing): over the limit "members" (2.1r: or the seats of the subscription, when it has them), the pending invitations are canceled first (the newest first), then
         members are suspended (the last who joined first; NEVER an owner: if only owners are over, they all stay). The suspension is the
         usual one (no seat, the sessions in the company end) with the motive suspended_reason = "plan_limit".
      2. client workspaces (an agency, TENANCY.SUB_ACCOUNTS with billing): over the limit "client_workspaces" (a plan without it allows
         none), the newest workspaces are paused (paused_reason "plan_limit"): nobody enters them, every session inside ends, they do not
         count against the limit and their data stays. The agency can still hand them over (that resumes them) or close them.
      3. an agency that pays for its workspaces (billing "parent"): step 1 for each of them (their limits are the ones of its plan).

    When the plan grows, what the PLAN paused comes back by itself up to the new limit, the last paused first. What a PERSON paused or
    suspended never comes back by itself. Each run that paused something publishes organization.plan_fit_enforced: the notices (module
    notification) tell the people who pay and each suspended member. It runs as a sync subscriber of the subscription events (they arrive
    after the commit), so the answer of a cancel already shows what was paused.
*/

/** A pending invitation that holds a seat. */
export interface SeatInvitation { id: number; created: Date; }
/** An active member, as the plan sees it. */
export interface SeatMember { id: number; owner: boolean; joined: Date; }
/** A member the plan suspended. */
export interface SuspendedSeat { id: number; suspendedAt: Date | null; joined: Date; }
/** A client workspace, as the plan sees it. */
export interface WorkspaceSlot { id: string; created: Date; pausedAt?: Date | null; }

/** What one run did. */
export interface PlanFitReport {
    invitationsCanceled: number;
    suspended: Array<{ userId: string; organizationId: string; organizationName: string }>;
    workspacesPaused: number;
    membersRestored: number;
    workspacesRestored: number;
}

const time = (value: Date | null | undefined): number => (value ? new Date(value).getTime() : 0);

/** The client workspaces an agency (the "?") still owns: not handed over, not closed. */
const OWNED_WORKSPACES = "FROM organizations WHERE parent_id = ? AND transferred_at IS NULL AND status <> 'closed' AND is_deleted = 0";

/**
 * What must go so [limit] seats are enough: the pending invitations first, the newest first; then the members that are not owners, the
 * last who joined first. The owners never go. Answers the ids (never more than what is over).
 */
export function planSeatCuts(limit: number, invitations: SeatInvitation[], members: SeatMember[]): { invitations: number[]; members: number[] } {
    let over = invitations.length + members.length - limit;
    if (over <= 0) return { invitations: [], members: [] };
    const cutInvitations = [...invitations].sort((a, b) => time(b.created) - time(a.created) || b.id - a.id).slice(0, over).map(item => item.id);
    over -= cutInvitations.length;
    const cutMembers = members.filter(member => !member.owner)
        .sort((a, b) => time(b.joined) - time(a.joined) || b.id - a.id).slice(0, Math.max(0, over)).map(member => member.id);
    return { invitations: cutInvitations, members: cutMembers };
}

/** Who comes back when [room] seats are free: the last suspended first (then who joined first). */
export function planSeatReturns(room: number, suspended: SuspendedSeat[]): number[] {
    if (room <= 0) return [];
    return [...suspended].sort((a, b) => time(b.suspendedAt) - time(a.suspendedAt) || time(a.joined) - time(b.joined) || a.id - b.id)
        .slice(0, room).map(item => item.id);
}

/** The client workspaces to pause so [limit] is enough: the newest first. */
export function planWorkspacePauses(limit: number, active: WorkspaceSlot[]): string[] {
    const over = active.length - Math.max(0, limit);
    if (over <= 0) return [];
    return [...active].sort((a, b) => time(b.created) - time(a.created) || b.id.localeCompare(a.id)).slice(0, over).map(item => item.id);
}

/** The paused workspaces that come back when [room] is free: the last paused first (then the oldest). */
export function planWorkspaceReturns(room: number, paused: WorkspaceSlot[]): string[] {
    if (room <= 0) return [];
    return [...paused].sort((a, b) => time(b.pausedAt) - time(a.pausedAt) || time(a.created) - time(b.created) || a.id.localeCompare(b.id))
        .slice(0, room).map(item => item.id);
}

/**
 * Pauses the client workspace [clientId] of [agencyId] inside the transaction in course: nobody enters it and every session inside ends
 * (its members and the team of the agency). [via] "plan_limit" (the plan shrank) or "manual" (a person). Answers the sessions to mark as
 * ended after the commit. Its data is not touched.
 */
export async function pauseWorkspace(manager: EntityManager, sessions: UserSessionService, agencyId: string, clientId: string,
                                     via: "plan_limit" | "manual", endedBy: string | null, context: EventContext): Promise<string[]> {
    await manager.query("UPDATE organizations SET paused_at = ?, paused_reason = ? WHERE id = ? AND paused_at IS NULL", [new Date(), via, clientId]);
    const ended = await sessions.endInOrganization(clientId, null, "workspace_paused", endedBy);
    await eventBus.publish("organization.client_paused", { organizationId: clientId, agencyId, via, sessionsEnded: ended.length, context });
    return ended;
}

/** Resumes the paused workspace [clientId] inside the transaction in course (who may enter it is decided as before the pause). */
export async function resumeWorkspace(manager: EntityManager, agencyId: string, clientId: string, via: "plan_limit" | "manual", context: EventContext): Promise<void> {
    await manager.query("UPDATE organizations SET paused_at = NULL, paused_reason = NULL WHERE id = ?", [clientId]);
    await eventBus.publish("organization.client_resumed", { organizationId: clientId, agencyId, via, context });
}

const emptyReport = (): PlanFitReport => ({ invitationsCanceled: 0, suspended: [], workspacesPaused: 0, membersRestored: 0, workspacesRestored: 0 });

/**
 * Step 1 for one company: the seats against the limit "members" of its plan (for a workspace its agency pays for, the plan of the agency).
 * A paused or closed company is left as it is (a paused workspace is fitted when it comes back).
 */
async function reconcileSeats(organizationId: string, sessions: UserSessionService, context: EventContext, report: PlanFitReport): Promise<void> {
    if (!seatsEnforced()) return;
    const limit = await seatLimitOf(organizationId);
    const ended = await withTransaction(async (manager) => {
        const locked: Array<{ name: string; status: string; paused_at: unknown }> = await manager.query(
            "SELECT name, status, paused_at FROM organizations WHERE id = ? AND is_deleted = 0 FOR UPDATE", [organizationId]);
        if (locked.length === 0 || locked[0].status === "closed" || (locked[0].paused_at !== null && locked[0].paused_at !== undefined)) return [];
        const now = new Date();
        const invitations: Array<{ id: number; created_date: Date }> = await manager.query(
            "SELECT id, created_date FROM organization_invitations WHERE organization_id = ? AND status = 'pending' AND expires_at > ? AND is_deleted = 0 FOR UPDATE",
            [organizationId, now]);
        const members: Array<{ id: number; user_id: string; role_code: string; created_date: Date }> = await manager.query(
            "SELECT id, user_id, role_code, created_date FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0 FOR UPDATE",
            [organizationId]);
        const used = invitations.length + members.length;
        const out: string[] = [];
        if (limit !== null && used > limit) {
            const owner = ownerRoleCode();
            const cuts = planSeatCuts(limit, invitations.map(row => ({ id: Number(row.id), created: row.created_date })),
                members.map(row => ({ id: Number(row.id), owner: row.role_code === owner, joined: row.created_date })));
            for (const id of cuts.invitations) {
                await manager.query("UPDATE organization_invitations SET status = 'revoked', revoked_by = NULL, revoked_date = ? WHERE id = ?", [now, id]);
                await eventBus.publish("organization.invitation_revoked", { organizationId, invitationId: id, via: "plan_limit", context });
                report.invitationsCanceled++;
            }
            for (const id of cuts.members) {
                const member = members.find(row => Number(row.id) === id)!;
                const userId = String(member.user_id);
                await manager.query("UPDATE organization_members SET status = 'suspended', suspended_reason = 'plan_limit', suspended_at = ? WHERE id = ?", [now, id]);
                out.push(...await sessions.endInOrganization(organizationId, userId, "organization_removed", null),
                         ...await endAgencyTeamSessions(sessions, organizationId, userId, "organization_removed", null));
                await eventBus.publish("organization.member_changed",
                    { organizationId, userId, changes: { status: { from: "active", to: "suspended" } }, via: "plan_limit", context });
                report.suspended.push({ userId, organizationId, organizationName: String(locked[0].name) });
            }
            return out;
        }
        const room = limit === null ? Number.MAX_SAFE_INTEGER : limit - used;
        if (room <= 0) return out;
        const suspended: Array<{ id: number; user_id: string; suspended_at: Date | null; created_date: Date }> = await manager.query(
            "SELECT id, user_id, suspended_at, created_date FROM organization_members WHERE organization_id = ? AND status = 'suspended' " +
            "AND suspended_reason = 'plan_limit' AND is_deleted = 0 FOR UPDATE", [organizationId]);
        for (const id of planSeatReturns(room, suspended.map(row => ({ id: Number(row.id), suspendedAt: row.suspended_at, joined: row.created_date })))) {
            const member = suspended.find(row => Number(row.id) === id)!;
            await manager.query("UPDATE organization_members SET status = 'active', suspended_reason = NULL, suspended_at = NULL WHERE id = ?", [id]);
            await eventBus.publish("organization.member_changed",
                { organizationId, userId: String(member.user_id), changes: { status: { from: "suspended", to: "active" } }, via: "plan_limit", context });
            report.membersRestored++;
        }
        return out;
    });
    await markSessionsEnded(ended);
}

/** Step 2 for an agency: its client workspaces against the limit "client_workspaces" of its plan (missing = none allowed). */
async function reconcileWorkspaces(agencyId: string, sessions: UserSessionService, context: EventContext, report: PlanFitReport): Promise<void> {
    const limit = (await limitOf(await planOf(agencyId), "client_workspaces")) ?? 0;
    const ended = await withTransaction(async (manager) => {
        // The row of the agency first, like the creation of a workspace: a new workspace waits for this run
        const agency: Array<{ status: string; parent_id: string | null }> = await manager.query(
            "SELECT status, parent_id FROM organizations WHERE id = ? AND is_deleted = 0 FOR UPDATE", [agencyId]);
        if (agency.length === 0 || agency[0].parent_id !== null || agency[0].status === "closed") return [];
        const active: Array<{ id: string; created_date: Date }> = await manager.query(
            `SELECT id, created_date ${OWNED_WORKSPACES} AND paused_at IS NULL FOR UPDATE`, [agencyId]);
        const out: string[] = [];
        if (active.length > limit) {
            for (const id of planWorkspacePauses(limit, active.map(row => ({ id: String(row.id), created: row.created_date })))) {
                out.push(...await pauseWorkspace(manager, sessions, agencyId, id, "plan_limit", null, context));
                report.workspacesPaused++;
            }
            return out;
        }
        const paused: Array<{ id: string; created_date: Date; paused_at: Date }> = await manager.query(
            `SELECT id, created_date, paused_at ${OWNED_WORKSPACES} AND paused_at IS NOT NULL AND paused_reason = 'plan_limit' FOR UPDATE`, [agencyId]);
        for (const id of planWorkspaceReturns(limit - active.length, paused.map(row => ({ id: String(row.id), created: row.created_date, pausedAt: row.paused_at })))) {
            await resumeWorkspace(manager, agencyId, id, "plan_limit", context);
            report.workspacesRestored++;
        }
        return out;
    });
    await markSessionsEnded(ended);
}

/**
 * Fits what [organizationId] has active to its plan now (see the header): seats, then (an agency) its client workspaces and the seats of
 * the workspaces it pays for. Idempotent; nothing happens in single mode or without billing. [payerUserId]: who pays (the notices fall back
 * to them when the company has no owner or admin to tell).
 */
export async function reconcilePlanFit(organizationId: string, options: { context?: EventContext; payerUserId?: string | null } = {}): Promise<PlanFitReport> {
    const report = emptyReport();
    if (!isMultiTenant() || !isModuleActive("billing")) return report;
    const context = options.context ?? systemContext();
    const sessions = new UserSessionService();
    const manager = (await Database.getInstance()).manager;
    const rows: Array<{ parent_id: string | null }> = await manager.query("SELECT parent_id FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    if (rows.length === 0) return report;

    await reconcileSeats(organizationId, sessions, context, report);
    if (rows[0].parent_id === null && agencyEnabled()) {
        await reconcileWorkspaces(organizationId, sessions, context, report);
        const covered: Array<{ id: string }> = await manager.query(
            "SELECT id FROM organizations WHERE parent_id = ? AND billing_mode = 'parent' AND transferred_at IS NULL AND status <> 'closed' " +
            "AND paused_at IS NULL AND is_deleted = 0 ORDER BY id", [organizationId]);
        for (const row of covered) await reconcileSeats(String(row.id), sessions, context, report);
    }

    if (report.invitationsCanceled + report.suspended.length + report.workspacesPaused > 0) {
        await eventBus.publish("organization.plan_fit_enforced", {
            organizationId, payerUserId: options.payerUserId ?? null, planCode: await planOf(organizationId),
            invitationsCanceled: report.invitationsCanceled, workspacesPaused: report.workspacesPaused, suspended: report.suspended, context,
        });
    }
    return report;
}

/** The subscription events after which the plan of a company may be another one (the run is idempotent: an event that changed nothing is harmless). */
export const PLAN_FIT_EVENTS = ["subscription.activated", "subscription.renewed", "subscription.changed", "subscription.expired",
                                "subscription.updated", "subscription.canceled"] as const;

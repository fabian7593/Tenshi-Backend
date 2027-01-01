import { EntityManager } from "typeorm";
import { managerInCourse } from "tenshi/persistance/TransactionScope";
import { Database } from "tenshi/persistance/TypeORMConnection";
import type { OrganizationClaim } from "tenshi/tenancy/TenantClaims";

/*
    The memberships of ONE user (multi-tenant), read by the login and the change of
    organization. They are the user's own data across every organization (never the rows of an
    organization), so they are read here with plain SQL by user_id instead of through the filter of
    the tenant entities.
*/

/** One active membership in an active organization. */
export interface ActiveMembership extends OrganizationClaim {
    name: string;
    lastUsedAt: Date | null;
    /** 2.1p: the company is a client workspace on pause (nobody enters it until it is resumed; the person may still leave it) */
    paused?: boolean;
}

/** One active membership in a company that is active or suspended (the list "my companies" shows both). */
export interface MyMembership extends ActiveMembership {
    status: "active" | "suspended";
    /** The company suspended this person: listed only on request (what they cannot enter, and why), never a way in */
    onHold: boolean;
    /** Why the company is suspended (null when it is not); only the owner of the company may be told */
    suspendedReason: string | null;
    /** 2.1r.2: the agency of a client workspace and when it was handed over. For the rules of the server: no answer carries it to the person */
    agencyLink: { parent_id: string | null; transferred_at: Date | null };
}

const ACTIVE_MEMBERSHIPS =
    "SELECT m.organization_id, m.role_code, m.last_used_at, o.name, o.paused_at FROM organization_members m " +
    "INNER JOIN organizations o ON o.id = m.organization_id AND o.status = 'active' AND o.is_deleted = 0 " +
    "WHERE m.user_id = ? AND m.status = 'active' AND m.is_deleted = 0";

function toMembership(row: any): ActiveMembership {
    return { id: String(row.organization_id), roleCode: String(row.role_code), name: String(row.name), lastUsedAt: row.last_used_at ?? null,
             paused: row.paused_at !== null && row.paused_at !== undefined };
}

async function managerOf(manager: EntityManager | null): Promise<EntityManager> {
    return manager ?? managerInCourse(await Database.getInstance());
}

/**
 * The memberships of [userId] in companies that are active or suspended, the one used last first (then the oldest). [withOnHold] adds, at
 * the end, the ones where the company suspended the person: to say so on a screen, never to decide an access.
 */
export async function myMembershipsOf(userId: string, manager: EntityManager | null = null, withOnHold = false): Promise<MyMembership[]> {
    const rows = await (await managerOf(manager)).query(
        "SELECT m.organization_id, m.role_code, m.last_used_at, m.status AS member_status, o.name, o.status, o.suspended_reason, o.paused_at, o.parent_id, " +
        "o.transferred_at FROM organization_members m " +
        "INNER JOIN organizations o ON o.id = m.organization_id AND o.status IN ('active', 'suspended') AND o.is_deleted = 0 " +
        "WHERE m.user_id = ? AND m.status IN (?) AND m.is_deleted = 0 " +
        "ORDER BY m.status = 'suspended', m.last_used_at IS NULL, m.last_used_at DESC, m.created_date ASC, m.id ASC LIMIT 500",
        [userId, withOnHold ? ["active", "suspended"] : ["active"]]);
    return rows.map((row: any): MyMembership => ({
        ...toMembership(row), onHold: row.member_status === "suspended", status: row.status === "suspended" ? "suspended" : "active", suspendedReason: row.suspended_reason ?? null,
        agencyLink: { parent_id: row.parent_id ?? null, transferred_at: row.transferred_at ?? null },
    }));
}

/** The active memberships of [userId], the one used last first (then the oldest). */
export async function activeMembershipsOf(userId: string, manager: EntityManager | null = null): Promise<ActiveMembership[]> {
    const rows = await (await managerOf(manager)).query(
        `${ACTIVE_MEMBERSHIPS} ORDER BY m.last_used_at IS NULL, m.last_used_at DESC, m.created_date ASC, m.id ASC LIMIT 500`, [userId]);
    return rows.map(toMembership);
}

/** The active membership of [userId] in [organizationId] (an active organization), or null. */
export async function activeMembershipIn(userId: string, organizationId: string, manager: EntityManager | null = null): Promise<ActiveMembership | null> {
    const rows = await (await managerOf(manager)).query(`${ACTIVE_MEMBERSHIPS} AND m.organization_id = ? LIMIT 1`, [userId, organizationId]);
    return rows.length > 0 ? toMembership(rows[0]) : null;
}

/** The name of the organization [organizationId] (null when it does not exist or was deleted). */
export async function organizationNameOf(organizationId: string, manager: EntityManager | null = null): Promise<string | null> {
    const rows = await (await managerOf(manager)).query("SELECT name FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    return rows.length > 0 ? String(rows[0].name) : null;
}

/**
 * The name of the organization [organizationId] and the moment its scheduled closing ends it (null: nothing scheduled);
 * null when it does not exist or was deleted.
 */
export async function organizationSummaryOf(organizationId: string, manager: EntityManager | null = null): Promise<{ name: string; closesAt: Date | null } | null> {
    const rows = await (await managerOf(manager)).query(
        "SELECT name, status, closing_at FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    if (rows.length === 0) return null;
    const closing = rows[0].status === "active" && rows[0].closing_at ? new Date(rows[0].closing_at) : null;
    return { name: String(rows[0].name), closesAt: closing };
}

/** The organization a login enters: the one the user used last (none when it has no active membership). */
export async function loginOrganizationOf(userId: string): Promise<OrganizationClaim | null> {
    const [first] = await activeMembershipsOf(userId);
    return first ? { id: first.id, roleCode: first.roleCode } : null;
}

/** Writes that [userId] entered [organizationId] now (the next login enters it). */
export async function touchMembership(userId: string, organizationId: string, manager: EntityManager | null = null): Promise<void> {
    await (await managerOf(manager)).query(
        "UPDATE organization_members SET last_used_at = ? WHERE user_id = ? AND organization_id = ?", [new Date(), userId, organizationId]);
}

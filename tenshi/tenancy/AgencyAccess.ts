import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { managerInCourse } from "tenshi/persistance/TransactionScope";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { ActiveMembership, activeMembershipIn, activeMembershipsOf } from "tenshi/tenancy/Memberships";
import type { OrganizationClaim } from "tenshi/tenancy/TenantClaims";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import type { AgencyRuleScope } from "tenshi/entity/OrganizationAgencyRule";

/*
    The access of the team of an agency to its client workspaces (2.1l.2, TENANCY.SUB_ACCOUNTS; spec 110 section 7).

    A client workspace is a company with parent_id = the agency. The people of the agency are NOT copied into it as members: the role a
    person has inside a workspace is worked out when they enter, from three facts that are read every time:

        1. the person is an ACTIVE member of the agency, with the role R;
        2. the agency has a rule "R -> W" (and the rule is not removed);
        3. the scope of the rule reaches the workspace: "all", or "assigned" and the person is assigned to this workspace.

    So removing the person from the agency, removing or changing the rule or removing the assignment takes the access away at once (the
    services also end the sessions of the person in the workspaces, because a token carries its role). After a transfer (the client owns
    the workspace) the client decides what is left: the agency team only gets the collaborator role the client chose, or the lower of it
    and the role of the rule.

    This file is the only place that knows how the role is resolved. The tables are read with plain SQL by id (they are not tenant entities).
*/

/** Whether the agency shape is on in this process: multi-tenant mode and TENANCY.SUB_ACCOUNTS. With it off, nothing of this exists. */
export function agencyEnabled(): boolean {
    return isMultiTenant() && ConfigManager.getInstance().getConfig().TENANCY.SUB_ACCOUNTS === true;
}

/** Who pays for the client workspaces (TENANCY.SUB_ACCOUNT_BILLING). */
export function subAccountBilling(): "parent" | "each" {
    return ConfigManager.getInstance().getConfig().TENANCY.SUB_ACCOUNT_BILLING === "each" ? "each" : "parent";
}

/** One rule of an agency as the resolution reads it. */
export interface AgencyRuleView {
    agencyRoleCode: string;
    clientRoleCode: string;
    scope: AgencyRuleScope;
}

/** What the resolution of the role needs to know (no database, so the rule can be tested alone). */
export interface ClientRoleInput {
    /** The rule of the agency for the role the person has in the agency (null: the agency has none) */
    rule: AgencyRuleView | null;
    /** The person is assigned to this workspace */
    assigned: boolean;
    /** The agency handed the workspace over to its client */
    transferred: boolean;
    /** After a transfer: the role the client left to the agency team (null: none) */
    collaboratorRole: string | null;
    /** Whether the rule's role gives nothing the collaborator role does not: its level and every permission, with the same or a wider scope (isWithinRole; used after a transfer) */
    withinCollaborator: (ruleRole: string, collaboratorRole: string) => boolean;
}

/**
 * The role a person of the agency has inside a client workspace, or null (no access). The rule decides, and the scope must reach the
 * workspace. After a transfer the client has the last word: without a collaborator role nobody of the agency enters, and with one the
 * person gets the role of the rule only when it is the collaborator role itself or gives nothing more than it (a level not above, and no
 * permission the collaborator role lacks); otherwise the collaborator role (the client can only narrow what the agency gives).
 */
export function resolveClientRole(input: ClientRoleInput): string | null {
    const { rule } = input;
    if (rule === null) return null;
    if (rule.scope === "assigned" && !input.assigned) return null;
    if (!input.transferred) return rule.clientRoleCode;
    if (input.collaboratorRole === null) return null;
    return rule.clientRoleCode === input.collaboratorRole || input.withinCollaborator(rule.clientRoleCode, input.collaboratorRole) ? rule.clientRoleCode : input.collaboratorRole;
}

/** A role as the comparison of isWithinRole reads it: its level and its permissions (key -> scope). */
export interface RoleShape {
    level: number;
    permissions: Map<string, string>;
}

/**
 * Whether the role [rule] gives nothing the role [collaborator] does not: its level is not above the collaborator's, and every
 * permission it has the collaborator has too, with the same or a wider scope ("own" does not reach what "all" does). A level is not a set
 * of permissions: a role with more level and fewer permissions would still let the person handle people the collaborator role could not.
 */
export function isWithinRole(rule: RoleShape, collaborator: RoleShape): boolean {
    if (rule.level > collaborator.level) return false;
    return [...rule.permissions].every(([key, scope]) => {
        const mine = collaborator.permissions.get(key);
        return mine !== undefined && !(mine === "own" && scope === "all");
    });
}

/** How a person entered a client workspace through the agency. */
export interface AgencyAccess {
    agencyId: string;
    /** The role of the person inside the agency */
    agencyRole: string;
    /** The role the person has inside the workspace */
    roleCode: string;
    /** The workspace (its name, and "suspended" when the platform stopped it) */
    clientId: string;
    clientName: string;
    clientStatus: "active" | "suspended";
    /** 2.1p: the workspace is paused (nobody enters it until it is resumed) */
    clientPaused: boolean;
}

async function managerOf(manager: EntityManager | null): Promise<EntityManager> {
    return manager ?? managerInCourse(await Database.getInstance());
}

/**
 * The access [userId] has to the client workspace [clientId] through its agency, or null: the shape is off, [clientId] is not a client
 * workspace, the agency is not active, the person is not an active member of it, no rule reaches the workspace, or the role of the rule
 * does not exist in the workspace any more. One query for the facts, and the role is checked in the cache of the roles.
 */
export async function agencyAccessOf(userId: string, clientId: string, manager: EntityManager | null = null): Promise<AgencyAccess | null> {
    if (!agencyEnabled()) return null;
    const rows: any[] = await (await managerOf(manager)).query(
        "SELECT c.id, c.name, c.status, c.parent_id, c.transferred_at, c.collaborator_role, c.paused_at, m.role_code AS agency_role, r.client_role_code, r.scope, " +
        "EXISTS (SELECT 1 FROM organization_client_assignments x WHERE x.client_id = c.id AND x.user_id = ? AND x.is_deleted = 0) AS assigned " +
        "FROM organizations c " +
        "INNER JOIN organizations a ON a.id = c.parent_id AND a.status = 'active' AND a.is_deleted = 0 AND a.parent_id IS NULL " +
        "INNER JOIN organization_members m ON m.organization_id = a.id AND m.user_id = ? AND m.status = 'active' AND m.is_deleted = 0 " +
        "INNER JOIN organization_agency_rules r ON r.agency_id = a.id AND r.agency_role_code = m.role_code AND r.is_deleted = 0 " +
        "WHERE c.id = ? AND c.status IN ('active', 'suspended') AND c.is_deleted = 0 LIMIT 1", [userId, userId, clientId]);
    const row = rows[0];
    if (!row) return null;
    const permissions = getPermissionService();
    const held = new Map<string, RoleShape>();
    for (const code of [String(row.client_role_code), ...(row.collaborator_role ? [String(row.collaborator_role)] : [])]) {
        held.set(code, {
            level: (await permissions.roleOf(code, clientId))?.level ?? 0,
            permissions: new Map((await permissions.permissionsOf(code, clientId)).map(permission => [permission.key, permission.scope])),
        });
    }
    const roleCode = resolveClientRole({
        rule: { agencyRoleCode: String(row.agency_role), clientRoleCode: String(row.client_role_code), scope: row.scope === "all" ? "all" : "assigned" },
        assigned: Number(row.assigned) === 1,
        transferred: row.transferred_at !== null && row.transferred_at !== undefined,
        collaboratorRole: row.collaborator_role ? String(row.collaborator_role) : null,
        withinCollaborator: (ruleRole, collaboratorRole) => {
            const empty: RoleShape = { level: 0, permissions: new Map<string, string>() };
            return isWithinRole(held.get(ruleRole) ?? empty, held.get(collaboratorRole) ?? empty);
        },
    });
    // A role that was deleted since the rule was made gives nothing (never a role the workspace does not have)
    if (roleCode === null || (await permissions.roleOf(roleCode, clientId)) === null) return null;
    return {
        agencyId: String(row.parent_id), agencyRole: String(row.agency_role), roleCode,
        clientId: String(row.id), clientName: String(row.name), clientStatus: row.status === "suspended" ? "suspended" : "active",
        clientPaused: row.paused_at !== null && row.paused_at !== undefined,
    };
}

/** An active membership and, when the person came through the agency, how. */
export interface EffectiveMembership extends ActiveMembership {
    viaAgency: AgencyAccess | null;
}

/**
 * The membership [userId] has in [organizationId] to enter it: the direct one (organization_members) when there is one, else, with the
 * agency shape on, the access through its agency. null when neither exists. The direct membership wins, EXCEPT for a person of the
 * agency while the agency still owns the workspace (isAgencyTeamOf): their direct row, if one exists, is hidden from the client and is
 * ignored here, so they only ever enter through the rule. After the transfer every direct row counts (it is a decision of the client:
 * the transfer removed the rows of the agency people), and what the agency team gets is only what the client left them.
 * A paused client workspace (2.1p) gives null to everyone: nobody enters it, and a token of it gets no new one.
 */
export async function effectiveMembershipIn(userId: string, organizationId: string, manager: EntityManager | null = null): Promise<EffectiveMembership | null> {
    const direct = await activeMembershipIn(userId, organizationId, manager);
    if (direct !== null && !(await isAgencyTeamOf(userId, organizationId, manager))) return direct.paused ? null : { ...direct, viaAgency: null };
    const access = await agencyAccessOf(userId, organizationId, manager);
    if (access === null || access.clientStatus !== "active" || access.clientPaused) return null;
    return { id: access.clientId, roleCode: access.roleCode, name: access.clientName, lastUsedAt: null, paused: false, viaAgency: access };
}

/**
 * Reads, with a shared lock, the rows an entry into [organizationId] depends on (the person's own membership, and with the agency shape on
 * the membership in the agency, its rules and the assignments), inside the transaction [manager] that creates the session. A change that
 * takes the access away (it writes one of these rows, then ends the sessions) cannot slip between the check and the new session: it waits
 * for the switch, and then ends the session the switch made.
 *
 * EVERY read here locks, and in a fixed order (the same one the transfer and the revocations use, so two transactions never wait for each
 * other in a circle): the row of the company, the row of the agency, the person's membership in the company, their membership in the
 * agency, the rules, the assignments. A plain read in between would create the snapshot of the transaction (REPEATABLE READ), and the
 * reads that follow would see the data of that moment, not a revocation that was committed while the switch waited for a lock (with
 * innodb_snapshot_isolation on, MariaDB 11.6+, the switch would even fail with error 1020). Locking reads always see the latest data.
 */
export async function lockAccessFacts(manager: EntityManager, userId: string, organizationId: string): Promise<void> {
    // The company first, with the agency shape off too: the switch is also in line with the suspension or the closing of the company
    const parent: Array<{ parent_id: string | null }> = await manager.query("SELECT parent_id FROM organizations WHERE id = ? LOCK IN SHARE MODE", [organizationId]);
    const agencyId = agencyEnabled() ? parent[0]?.parent_id ?? null : null;
    if (agencyId !== null) await manager.query("SELECT id FROM organizations WHERE id = ? LOCK IN SHARE MODE", [agencyId]);
    await manager.query("SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ? LOCK IN SHARE MODE", [organizationId, userId]);
    if (agencyId === null) return;
    await manager.query("SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ? LOCK IN SHARE MODE", [agencyId, userId]);
    await manager.query("SELECT id FROM organization_agency_rules WHERE agency_id = ? LOCK IN SHARE MODE", [agencyId]);
    await manager.query("SELECT id FROM organization_client_assignments WHERE client_id = ? AND user_id = ? LOCK IN SHARE MODE", [organizationId, userId]);
}

/**
 * The organization a login enters: the first active direct membership (the one used last), leaving out the hidden rows of the people of
 * an agency (isAgencyTeamOf: those people only enter a client workspace through the rule, so a hidden row never gives a role). With the
 * shape off it is the first one, as ever. A client workspace is entered through the agency only by switching company, never by logging
 * in: a login never starts a session with via_agency_id.
 */
export async function loginOrganizationOf(userId: string): Promise<OrganizationClaim | null> {
    for (const membership of await activeMembershipsOf(userId)) {
        // 2.1p: a paused client workspace is never the company of a login
        if (!membership.paused && !(await isAgencyTeamOf(userId, membership.id))) return { id: membership.id, roleCode: membership.roleCode };
    }
    return null;
}

/** The agency [organizationId] belongs to as a client workspace (its parent_id), or null (not a workspace, or the shape is off). */
export async function parentOf(organizationId: string, manager: EntityManager | null = null): Promise<string | null> {
    if (!agencyEnabled()) return null;
    const rows: Array<{ parent_id: string | null }> = await (await managerOf(manager)).query(
        "SELECT parent_id FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    return rows[0]?.parent_id ?? null;
}

/**
 * The agency whose subscription covers [organizationId]: it is a client workspace the agency still owns (not transferred) that was made
 * while TENANCY.SUB_ACCOUNT_BILLING was "parent" (the mode is kept in the workspace: changing the switch later only applies to the
 * workspaces made after). null: the workspace (or the normal company) pays for itself. The state of the agency IS read: a closed agency
 * covers nothing, its coverage ends with it and the workspace pays for itself (a decision of 2.1l.2, documented).
 */
export async function coveringAgencyOf(organizationId: string, manager: EntityManager | null = null): Promise<string | null> {
    return (await coveringAgenciesOf([organizationId], manager)).get(organizationId) ?? null;
}

/** coveringAgencyOf for a page of organizations, in one query: the agency by the id of each workspace it covers (the others are not in the map). */
export async function coveringAgenciesOf(organizationIds: string[], manager: EntityManager | null = null): Promise<Map<string, string>> {
    if (organizationIds.length === 0 || !agencyEnabled()) return new Map();
    // A closed agency covers nothing: its workspaces pay for themselves (otherwise they could neither pay nor be handed over)
    const rows: Array<{ id: string; parent_id: string }> = await (await managerOf(manager)).query(
        "SELECT c.id, c.parent_id FROM organizations c INNER JOIN organizations a ON a.id = c.parent_id AND a.is_deleted = 0 AND a.status <> 'closed' " +
        "WHERE c.id IN (?) AND c.billing_mode = 'parent' AND c.transferred_at IS NULL AND c.is_deleted = 0", [organizationIds]);
    return new Map(rows.map(row => [String(row.id), String(row.parent_id)]));
}

/** Whether [organizationId] is a client workspace its agency still owns (made by it and not handed over): it never gets a free trial of its own. */
export async function ownedByAgency(organizationId: string, manager: EntityManager | null = null): Promise<boolean> {
    if (!agencyEnabled()) return false;
    const rows: any[] = await (await managerOf(manager)).query(
        "SELECT 1 AS one FROM organizations WHERE id = ? AND parent_id IS NOT NULL AND transferred_at IS NULL AND is_deleted = 0 LIMIT 1", [organizationId]);
    return rows.length > 0;
}

/**
 * Whether [userId] is a member of the agency that [organizationId] is a client workspace of, WHILE THE AGENCY STILL OWNS the workspace
 * (transferred_at is null). Such a person gets their access through the agency: the people of the workspace never see them and a role
 * of the workspace never changes them (the golden rule). After the transfer the workspace belongs to its client and every direct row is
 * the client's decision (the transfer already removed the rows of the agency people): otherwise an agency that adds the client's owner
 * to the agency and suspends them there would hide the owner's own row and lock them out of their company.
 */
export async function isAgencyTeamOf(userId: string, organizationId: string, manager: EntityManager | null = null): Promise<boolean> {
    if (!agencyEnabled()) return false;
    const rows: any[] = await (await managerOf(manager)).query(
        "SELECT 1 AS one FROM organizations c INNER JOIN organization_members m ON m.organization_id = c.parent_id AND m.user_id = ? AND m.status <> 'removed' AND m.is_deleted = 0 " +
        "WHERE c.id = ? AND c.parent_id IS NOT NULL AND c.transferred_at IS NULL AND c.is_deleted = 0 LIMIT 1", [userId, organizationId]);
    return rows.length > 0;
}

/**
 * A condition for a query on organization_members (alias [alias]) that leaves out the people who belong to the agency of the workspace
 * while the agency owns it: the people of a client never see the people of the agency, not even a person who joined the workspace
 * directly before joining the agency. After the transfer nobody is left out (same reason as isAgencyTeamOf). Fixed text of the code:
 * nothing from a request goes into it. With the shape off it is always true.
 */
export function hiddenAgencyPeopleSql(alias: string): string {
    if (!agencyEnabled()) return "1 = 1";
    if (!/^[a-z]{1,3}$/.test(alias)) throw new Error("A table alias is one to three lower case letters");
    return `NOT EXISTS (SELECT 1 FROM organizations hc INNER JOIN organization_members hm ON hm.organization_id = hc.parent_id AND hm.user_id = ${alias}.user_id ` +
        `AND hm.status <> 'removed' AND hm.is_deleted = 0 WHERE hc.id = ${alias}.organization_id AND hc.parent_id IS NOT NULL AND hc.transferred_at IS NULL)`;
}

/** What a person of an agency sees of it inside one of its workspaces (GET /me/context agency_access). */
export interface AgencyTeamAccess {
    agency_id: string;
    agency_name: string;
    agency_role: string;
}

/**
 * The agency access of [userId] inside the client workspace [organizationId]: only for a person who entered it through its agency (the
 * agency and the role they have there); null for everybody else, so the people of a client learn nothing about the agency. With the shape
 * off it is null. The KIND of a company is worked out in one place for every route (builtin/organization/utils/OrganizationKinds.ts).
 */
export async function agencyTeamAccessOf(userId: string, organizationId: string, manager: EntityManager | null = null): Promise<AgencyTeamAccess | null> {
    if (!agencyEnabled()) return null;
    const em = await managerOf(manager);
    const rows: Array<{ parent_id: string | null }> = await em.query("SELECT parent_id FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    if (rows.length === 0 || rows[0].parent_id === null) return null;
    const direct = await activeMembershipIn(userId, organizationId, em);
    if (direct !== null && !(await isAgencyTeamOf(userId, organizationId, em))) return null;
    const via = await agencyAccessOf(userId, organizationId, em);
    if (via === null) return null;
    const agency: Array<{ name: string }> = await em.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [via.agencyId]);
    return { agency_id: via.agencyId, agency_name: String(agency[0]?.name ?? ""), agency_role: via.agencyRole };
}

/** The FROM and WHERE of enterableClientsOf (fixed text; the person is the only parameter). */
const ENTERABLE_FROM =
    "FROM organization_members m " +
    "INNER JOIN organizations a ON a.id = m.organization_id AND a.status = 'active' AND a.is_deleted = 0 AND a.parent_id IS NULL " +
    "INNER JOIN organization_agency_rules r ON r.agency_id = a.id AND r.agency_role_code = m.role_code AND r.is_deleted = 0 " +
    "INNER JOIN organizations c ON c.parent_id = a.id AND c.status IN ('active', 'suspended') AND c.is_deleted = 0 " +
    "AND (c.transferred_at IS NULL OR c.collaborator_role IS NOT NULL) " +
    "WHERE m.user_id = ? AND m.status = 'active' AND m.is_deleted = 0 AND (r.scope = 'all' OR EXISTS " +
    "(SELECT 1 FROM organization_client_assignments x WHERE x.client_id = c.id AND x.user_id = m.user_id AND x.is_deleted = 0))";

/** One client workspace a person may enter through their agency (GET /me/client_workspaces). */
export interface EnterableClient {
    id: string;
    name: string;
    status: string;
    agency_id: string;
    agency_name: string;
    /** The role of the person in the agency, and the role the rule gives them in the workspace (before a collaborator role narrows it) */
    agency_role: string;
    client_role: string;
    /** 2.1p: the workspace is paused (listed so the person knows it exists, but switching into it answers 409 workspace_paused) */
    paused: boolean;
}

/**
 * The client workspaces [userId] may enter through the agencies they belong to (an active member, a rule for their role that reaches the
 * workspace, and, after a transfer, a collaborator role the client left). One page, by name. Nothing for a person with no agency.
 */
export async function enterableClientsOf(userId: string, page: number, size: number, manager: EntityManager | null = null): Promise<{ rows: EnterableClient[]; total: number }> {
    if (!agencyEnabled()) return { rows: [], total: 0 };
    const em = await managerOf(manager);
    const [count] = await em.query("SELECT COUNT(*) AS n " + ENTERABLE_FROM, [userId]);
    const rows: any[] = await em.query(
        "SELECT c.id, c.name, c.status, c.paused_at, a.id AS agency_id, a.name AS agency_name, m.role_code AS agency_role, r.client_role_code " + ENTERABLE_FROM +
        " ORDER BY c.name, c.id LIMIT ? OFFSET ?", [userId, size, (page - 1) * size]);
    return {
        total: Number(count?.n ?? 0),
        rows: rows.map(row => ({
            id: String(row.id), name: String(row.name), status: String(row.status), agency_id: String(row.agency_id), agency_name: String(row.agency_name),
            agency_role: String(row.agency_role), client_role: String(row.client_role_code), paused: row.paused_at !== null && row.paused_at !== undefined,
        })),
    };
}

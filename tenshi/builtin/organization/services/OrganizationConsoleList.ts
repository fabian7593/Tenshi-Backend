import { defaultPlanCode, planCatalog } from "@TenshiJS/billing/Plans";
import { ListQuery, likePattern, listSql } from "@TenshiJS/generics/ListQuery";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { roleNameIn } from "@TenshiJS/rbac/RoleTexts";
import { Language } from "@TenshiJS/i18n/Languages";
import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { OrganizationKindCode, kindsOf } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    2.1p (A8): the lists of the platform console.

      GET /organization/get_all                 every company, with its numbers and, now, its oldest active owner, how many owners it
                                                has, its kind (agency, client, standard: what it really is), its agency and its pause.
                                                ?kind= filters by kind; ?q= searches the name and the email of its active owners.
      GET /organization/console/:id/members     the members of any company: name, email, role (code and name), state and its motive,
                                                when they joined; ?q= and ?status=, paged.

    Only the platform reads them (organization.get_all, a permission of the platform scope). Every value is a "?" parameter and
    every column name is fixed text or comes from the list spec.
*/

export const CONSOLE_KINDS: ReadonlyArray<OrganizationKindCode> = ["standard", "agency", "client"];
const MEMBER_STATES = ["active", "suspended", "removed"];
/** The columns of a company the console list reads (the row of OrganizationDTO). */
const CONSOLE_COLUMNS = "o.id, o.name, o.status, o.created_by, o.closed_date, o.closing_at, o.suspended_at, o.suspended_reason, o.created_date, o.updated_date";
/** The members of a company with their account (an account that no longer exists leaves its fields null). */
const MEMBERS_FROM = "FROM organization_members m LEFT JOIN users u ON u.id = m.user_id AND u.is_deleted = 0";

/** The owner a console row shows. */
export interface ConsoleOwner {
    id: string;
    name: string;
    email: string;
}

/** What the console adds to the row of a company. */
export interface ConsoleExtras {
    owner: ConsoleOwner | null;
    owners_count: number;
    kind: OrganizationKindCode;
    agency: { id: string; name: string } | null;
    paused: boolean;
}

/**
 * The owner (the oldest active owner), the number of active owners, the kind, the agency and the pause of [ids] (grouped queries).
 * [viewerId] null: the platform, which sees what each company really is; a person sees the kind GET /me/organizations shows them.
 */
export async function consoleExtrasOf(ids: string[], viewerId: string | null): Promise<Map<string, ConsoleExtras>> {
    const result = new Map<string, ConsoleExtras>();
    if (ids.length === 0) return result;
    const dataSource = await Database.getInstance();
    const owners: Array<{ organization_id: string; user_id: string; first_name: string | null; last_name: string | null; email: string | null }> = await dataSource.query(
        "SELECT m.organization_id, m.user_id, u.first_name, u.last_name, u.email FROM organization_members m LEFT JOIN users u ON u.id = m.user_id " +
        "WHERE m.organization_id IN (?) AND m.role_code = ? AND m.status = 'active' AND m.is_deleted = 0 ORDER BY m.created_date ASC, m.id ASC",
        [ids, ownerRoleCode()]);
    const kinds = await kindsOf(viewerId, ids);
    for (const id of ids) {
        const mine = owners.filter(row => String(row.organization_id) === id);
        const first = mine[0];
        const kind = kinds.get(id);
        result.set(id, {
            owner: first ? { id: String(first.user_id), name: [first.first_name, first.last_name].filter(part => part && part.trim() !== "").join(" ").trim(), email: String(first.email ?? "") } : null,
            owners_count: mine.length,
            kind: kind?.kind ?? "standard",
            agency: kind?.agency ?? null,
            paused: kind?.paused ?? false,
        });
    }
    return result;
}

/** The SQL condition of ?kind= over the companies (alias o), as the platform sees them; null: no condition. */
async function kindCondition(kind: OrganizationKindCode): Promise<{ sql: string; params: unknown[] } | null> {
    if (!agencyEnabled()) return kind === "standard" ? null : { sql: "1 = 0", params: [] };
    const client = "(o.parent_id IS NOT NULL AND o.transferred_at IS NULL)";
    const owns = "EXISTS (SELECT 1 FROM organizations c WHERE c.parent_id = o.id AND c.transferred_at IS NULL AND c.status <> 'closed' AND c.is_deleted = 0)";
    // With billing, a company whose plan (its subscription, else the default plan) allows client workspaces is an agency too
    let byPlan = "0 = 1";
    const params: unknown[] = [];
    if (isModuleActive("billing")) {
        const plans = (await planCatalog()).plans.filter(plan => (plan.limits.client_workspaces ?? 0) > 0).map(plan => plan.code);
        if (plans.length > 0) {
            const fallback = await defaultPlanCode();
            byPlan = "(EXISTS (SELECT 1 FROM subscriptions s WHERE s.current_owner = o.id AND s.plan_code IN (?)) " +
                "OR (? = 1 AND NOT EXISTS (SELECT 1 FROM subscriptions s2 WHERE s2.current_owner = o.id)))";
            params.push(plans, fallback !== null && plans.includes(fallback) ? 1 : 0);
        }
    }
    const agency = `(o.parent_id IS NULL AND (${owns} OR ${byPlan}))`;
    if (kind === "client") return { sql: client, params: [] };
    if (kind === "agency") return { sql: agency, params };
    return { sql: `NOT ${client} AND NOT ${agency}`, params };
}

/**
 * GET /organization/get_all: one page of the companies of the platform, filtered, searched and sorted by [list] (the spec of the route)
 * and [kind]. Answers the raw rows (the DTO answers each one) and the total. Without a sort: the newest first.
 */
export async function listConsoleOrganizations(list: ListQuery, kind: OrganizationKindCode | null, page: number, size: number): Promise<{ rows: any[]; total: number }> {
    const dataSource = await Database.getInstance();
    const own = listSql({ ...list, q: null }, "o");
    let where = ` WHERE o.is_deleted = 0${own.where}`;
    const params: unknown[] = [...own.params];
    if (list.q !== null) {
        where += " AND (o.name LIKE ? OR EXISTS (SELECT 1 FROM organization_members om INNER JOIN users ou ON ou.id = om.user_id WHERE om.organization_id = o.id " +
            "AND om.role_code = ? AND om.status = 'active' AND om.is_deleted = 0 AND ou.email LIKE ?))";
        params.push(likePattern(list.q), ownerRoleCode(), likePattern(list.q));
    }
    const byKind = kind === null ? null : await kindCondition(kind);
    if (byKind !== null) {
        where += ` AND ${byKind.sql}`;
        params.push(...byKind.params);
    }
    const [count] = await dataSource.query(`SELECT COUNT(*) AS n FROM organizations o${where}`, params);
    const order = own.orderBy !== "" ? `${own.orderBy}, o.id ASC` : " ORDER BY o.created_date DESC, o.id DESC";
    const rows: any[] = await dataSource.query(`SELECT ${CONSOLE_COLUMNS} FROM organizations o${where}${order} LIMIT ? OFFSET ?`, [...params, size, (page - 1) * size]);
    return { rows, total: Number(count?.n ?? 0) };
}

/** A member of a company as the console shows it. */
export interface ConsoleMemberRow {
    id: number;
    user_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    role_code: string;
    role_name: string | null;
    status: string;
    suspended_reason: string | null;
    joined_at: string;
}

/**
 * GET /organization/console/:id/members: the members of [organizationId] (any company; 404 when it does not exist). Without [status] the
 * active and suspended ones (like the members list of a company); [q] searches the first name, the last name and the email. The oldest
 * first. The platform sees everyone, the people of an agency inside its workspaces too. The names of the roles come in [language].
 */
export async function listConsoleMembers(organizationId: string, q: string | null, status: string | null, page: number, size: number, language: Language): Promise<{ rows: ConsoleMemberRow[]; total: number }> {
    const dataSource = await Database.getInstance();
    const found: any[] = await dataSource.query("SELECT id FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    if (found.length === 0) throw new OrganizationRuleError("not_found", "The organization does not exist");
    let where = " WHERE m.organization_id = ? AND m.is_deleted = 0";
    const params: unknown[] = [organizationId];
    if (status !== null && MEMBER_STATES.includes(status)) {
        where += " AND m.status = ?";
        params.push(status);
    } else {
        where += " AND m.status IN ('active', 'suspended')";
    }
    if (q !== null) {
        where += " AND (u.first_name LIKE ? OR u.last_name LIKE ? OR u.email LIKE ?)";
        params.push(likePattern(q), likePattern(q), likePattern(q));
    }
    const [count] = await dataSource.query(`SELECT COUNT(*) AS n ${MEMBERS_FROM}${where}`, params);
    const rows: any[] = await dataSource.query(
        `SELECT m.id, m.user_id, u.first_name, u.last_name, u.email, m.role_code, m.status, m.suspended_reason, m.created_date ${MEMBERS_FROM}${where} ORDER BY m.created_date ASC, m.id ASC LIMIT ? OFFSET ?`,
        [...params, size, (page - 1) * size]);
    const permissions = getPermissionService();
    const answer: ConsoleMemberRow[] = [];
    for (const row of rows) {
        answer.push({
            id: Number(row.id), user_id: String(row.user_id), first_name: row.first_name ?? null, last_name: row.last_name ?? null, email: row.email ?? null,
            role_code: String(row.role_code), role_name: roleNameIn(await permissions.roleOf(String(row.role_code), organizationId), language),
            status: String(row.status), suspended_reason: row.status === "suspended" ? (row.suspended_reason ?? null) : null,
            joined_at: new Date(row.created_date).toISOString(),
        });
    }
    return { rows: answer, total: Number(count?.n ?? 0) };
}

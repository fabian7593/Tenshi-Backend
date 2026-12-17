import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { Language } from "@TenshiJS/i18n/Languages";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import { agencyEnabled, ownedByAgency, parentOf } from "@TenshiJS/tenancy/AgencyAccess";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { kindOf } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";

/*
    3.1.25: what people write for themselves or for their company (the tasks of the AI, the dashboards) and where it lives:

        mine      of one person, in the company where they wrote it
        company   of the company, for everybody or some roles, written by who has the permission
        agency    of the agency of this client workspace, when the agency shares it (read only there)
        app       of the SaaS, in its code

    Without companies (single mode) there are the ones of each person and the ones of the SaaS.
*/

export type ItemOrigin = "app" | "company" | "agency" | "mine";

/** The space in single mode: there is no company to keep them apart. */
const SINGLE_SPACE = "platform";

/** The columns every table of these has. */
export interface ItemRow {
    id: number;
    space: string;
    /** "space" (of the company) or "person" */
    scope: string;
    user_id: string | null;
    /** The codes of the roles that see it (JSON), null: everybody */
    roles: string | null;
    updated_by: string | null;
}

export function jsonOf<T>(value: string | null): T | null {
    if (value === null || value === "") return null;
    try {
        return JSON.parse(value) as T;
    } catch {
        return null;
    }
}

/** The company of the request, or null without companies. */
export function companyOfRequest(): string | null {
    return isMultiTenant() ? currentOrganizationId() : null;
}

export function spaceOfRequest(): string {
    const organizationId = companyOfRequest();
    return organizationId === null ? SINGLE_SPACE : `${ORGANIZATION_SPACE_PREFIX}${organizationId}`;
}

/** Whether the company of the request is an agency. */
export async function isAgencyRequest(): Promise<boolean> {
    const organizationId = companyOfRequest();
    return organizationId !== null && agencyEnabled() && (await kindOf(null, organizationId)).kind === "agency";
}

/** The space of the agency whose shared items the active client workspace has (while the agency owns it), else null. */
export async function agencySpaceOfRequest(): Promise<string | null> {
    const organizationId = companyOfRequest();
    if (organizationId === null || !agencyEnabled() || !(await ownedByAgency(organizationId))) return null;
    const parent = await parentOf(organizationId);
    return parent === null ? null : `${ORGANIZATION_SPACE_PREFIX}${parent}`;
}

/** Whether [viewer] writes the items of the company here, with [permission] (never without companies). */
export async function mayWriteForCompany(viewer: { role?: string | null; isAdmin: boolean }, permission: string): Promise<boolean> {
    const organizationId = companyOfRequest();
    if (organizationId === null) return false;
    return viewer.isAdmin || (await getPermissionService().check(viewer.role ?? null, permission, organizationId)).allowed;
}

/**
 * The rows of [table] a person sees here, with where each one is from: theirs, the ones of the company for their role (all of
 * them for who writes them) and the ones the agency shares.
 */
export async function itemsFor<T extends ItemRow>(table: "ai_tasks" | "report_dashboards", columns: string, viewer: { userId: string; role?: string | null },
                                                  manages: boolean): Promise<Array<{ row: T; origin: ItemOrigin }>> {
    const space = spaceOfRequest();
    const agency = await agencySpaceOfRequest();
    const ds = await Database.getInstance();
    const rows: T[] = await ds.query(
        `SELECT ${columns} FROM ${table} WHERE (space = ? AND (scope = 'space' OR (scope = 'person' AND user_id = ?))) `
        // Without an agency the last space is NULL, which equals nothing
        + "OR (space = ? AND scope = 'space' AND shared_with_clients = 1) ORDER BY title, id",
        [space, viewer.userId, agency]);
    const forRole = (row: T) => {
        const roles = jsonOf<string[]>(row.roles);
        return roles === null || (typeof viewer.role === "string" && roles.includes(viewer.role));
    };
    return rows.filter(row => row.space !== space || row.scope === "person" || manages || forRole(row))
        .map(row => ({ row, origin: row.space !== space ? "agency" : row.scope === "person" ? "mine" : "company" }));
}

/** The roles an item of the company may be for: the ones the company gives, the highest first. */
export async function rolesOfCompany(language: Language): Promise<Array<{ code: string; name: string }>> {
    const organizationId = companyOfRequest();
    if (organizationId === null) return [];
    const service = getPermissionService();
    const own = await service.organizationRoles(organizationId);
    const codes = new Set(own.map(role => role.code));
    const templates = (await service.roles()).filter(role => role.isOrgAssignable === true && !codes.has(role.code));
    return [...own, ...templates].sort((a, b) => b.level - a.level || a.code.localeCompare(b.code))
        .map(role => ({ code: role.code, name: roleTextIn(role, language).name }));
}

/** Who wrote each row last, by id of the person. */
export async function authorsOf(rows: ItemRow[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map(row => row.updated_by).filter((id): id is string => id !== null))];
    if (ids.length === 0) return new Map();
    const ds = await Database.getInstance();
    const people: Array<{ id: string; first_name: string | null; last_name: string | null; email: string }> = await ds.query(
        "SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", [ids]);
    return new Map(people.map(person => [String(person.id), [person.first_name, person.last_name].filter(Boolean).join(" ") || person.email]));
}

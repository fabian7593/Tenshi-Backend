import { EntityManager } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";

/*
    May this account create a company? (one account, many companies). It is a question about the ACCOUNT, so it is
    answered with the platform role of the person and never with the role they have in the company they are in:

      1. the platform role has the permission organization.create (the client role does; take it away to stop it);
      2. TENANCY.USERS_CAN_CREATE_ORGANIZATIONS is on (off = invite-only product: only the platform super admin creates);
      3. the account owns fewer than TENANCY.MAX_OWNED_ORGANIZATIONS companies (0 = no limit; the super admin has none).

    Used by the creation itself (which repeats the count inside its transaction, with the account row locked) and by
    GET /me/context (can_create_organization), so a screen hides the button instead of showing an error.
*/

export type CreationDenied = "not_allowed" | "disabled" | "limit";

/** How many active companies [userId] owns (active owner of an active organization). */
export async function ownedOrganizationsCount(userId: string, manager?: EntityManager): Promise<number> {
    const target = manager ?? await Database.getInstance();
    const rows: Array<{ n: unknown }> = await target.query(
        "SELECT COUNT(*) AS n FROM organization_members m INNER JOIN organizations o ON o.id = m.organization_id AND o.status = 'active' AND o.is_deleted = 0 " +
        "WHERE m.user_id = ? AND m.role_code = ? AND m.status = 'active' AND m.is_deleted = 0", [userId, ownerRoleCode()]);
    return Number(rows[0]?.n) || 0;
}

/** Why [userId] (whose platform role is [platformRole]) may not create a company, or null when it may. */
export async function creationDeniedFor(userId: string, platformRole: string): Promise<CreationDenied | null> {
    if (!isMultiTenant()) return "not_allowed";
    const permissions = getPermissionService();
    if (await permissions.isSuperAdmin(platformRole)) return null;
    if (!(await permissions.check(platformRole, ORGANIZATION_PERMISSIONS.CREATE)).allowed) return "not_allowed";
    const tenancy = ConfigManager.getInstance().getConfig().TENANCY;
    if (!tenancy.USERS_CAN_CREATE_ORGANIZATIONS) return "disabled";
    if (tenancy.MAX_OWNED_ORGANIZATIONS > 0 && (await ownedOrganizationsCount(userId)) >= tenancy.MAX_OWNED_ORGANIZATIONS) return "limit";
    return null;
}

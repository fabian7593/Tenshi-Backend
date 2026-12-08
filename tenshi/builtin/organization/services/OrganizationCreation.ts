import { EntityManager } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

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

/**
 * The limit TENANCY.MAX_OWNED_ORGANIZATIONS, checked inside the transaction [manager] before [userId] becomes the owner of one more company
 * (creating one, or receiving one: the transfer of the ownership and the transfer of a client workspace): "an account owns at most N
 * companies" holds every way a company gets an owner. The row of the account is locked first, so two of them at the same moment go one
 * after the other and the count is never stale. [superAdmin]: the platform super admin has no limit. 409 organization_limit.
 */
export async function assertCanOwnAnother(manager: EntityManager, userId: string, superAdmin: boolean): Promise<void> {
    const limit = ConfigManager.getInstance().getConfig().TENANCY.MAX_OWNED_ORGANIZATIONS;
    if (limit <= 0 || superAdmin) return;
    await manager.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    if (await ownedOrganizationsCount(userId, manager) >= limit) {
        throw new OrganizationRuleError("organization_limit", `An account may own at most ${limit} organizations`);
    }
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

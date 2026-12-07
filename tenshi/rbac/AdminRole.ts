import { EntityManager } from "typeorm";
import { bumpStamp } from "tenshi/cache/VersionStamps";
import { CatalogEntry } from "tenshi/rbac/PermissionCatalog";
import { systemRoleLevel } from "tenshi/rbac/PermissionService";
import { holdAdminPermissions, holdClientPermissions } from "tenshi/rbac/RbacSeeder";

/*
    The admin role follows the tenancy mode (Tenshi 2.1):

      single   the admin is the helper of the super admin: level 80, every permission its modules gave it, not a
               role an organization may give.
      multi    the admin is the ADMINISTRATOR OF AN ORGANIZATION: level 60 (below its owner, 70, so an owner can give
               the role), a role an organization may give (is_org_assignable), and only permissions of the scope
               "organization" (plus the ones of the client role it has to hold to give it). Permissions that reach the
               whole platform, and the ones only an owner has (closing the organization, transferring it), are taken
               away. The owner keeps everything the admin has.

    applyAdminRole() brings the database to one of the two shapes. It runs inside a transaction, can run again (a
    second run changes nothing) and never deletes a role, a permission or a user. npm run tenancy:to-multi,
    tenancy:to-single and tenancy:repair-roles call it (always after a backup and a written confirmation).
*/

/** What a run changed. */
export interface AdminRoleResult {
    mode: "single" | "multi";
    /** The role admin was changed (level, is_org_assignable) */
    roleChanged: boolean;
    grantsRemoved: number;
    grantsAdded: number;
}

/** The keys of the permissions only an owner holds (organization scope, not granted to the admin). */
export function ownerOnlyKeys(catalog: ReadonlyArray<CatalogEntry>): string[] {
    return catalog.filter(entry => entry.scope === "organization" && !entry.grantTo.includes("admin") && entry.grantTo.includes("owner"))
        .map(entry => entry.key);
}

/** Deletes the grants [rows] (role id and permission id) by their ids, in batches. Returns how many it deleted. */
async function deleteGrants(manager: EntityManager, rows: ReadonlyArray<{ role_id: number; permission_id: number }>): Promise<number> {
    const byRole = new Map<number, number[]>();
    for (const row of rows) byRole.set(Number(row.role_id), [...(byRole.get(Number(row.role_id)) ?? []), Number(row.permission_id)]);
    let deleted = 0;
    for (const [roleId, permissionIds] of byRole) {
        for (let start = 0; start < permissionIds.length; start += 200) {
            const result = await manager.query("DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (?)", [roleId, permissionIds.slice(start, start + 200)]);
            deleted += Number(result?.affectedRows ?? 0);
        }
    }
    return deleted;
}

/** Multi: the admin is the administrator of an organization. */
async function toOrganizationAdmin(manager: EntityManager, catalog: ReadonlyArray<CatalogEntry>): Promise<AdminRoleResult> {
    const role = await manager.query(
        "UPDATE roles SET level = ?, is_org_assignable = 1 WHERE system_key = 'admin' AND is_deleted = 0 AND (level <> ? OR is_org_assignable <> 1)",
        [systemRoleLevel("admin", "multi"), systemRoleLevel("admin", "multi")]);
    // Whatever reaches the whole platform leaves the admin (by the column of the permission, so imported and custom ones too),
    // except what the client role has with the same scope: the admin holds it to be able to give the client role.
    // The rows are selected first and deleted by their ids (a DELETE that reads its own table fails on MySQL, error 1093).
    const platform: Array<{ role_id: number; permission_id: number }> = await manager.query(
        "SELECT rp.role_id, rp.permission_id FROM role_permissions rp " +
        "INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = 'admin' " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.scope = 'platform' " +
        "LEFT JOIN (SELECT c.permission_id, c.scope FROM role_permissions c INNER JOIN roles cr ON cr.id = c.role_id AND cr.system_key = 'client') held " +
        "ON held.permission_id = rp.permission_id AND held.scope = rp.scope WHERE held.permission_id IS NULL");
    let grantsRemoved = await deleteGrants(manager, platform);
    const ownerOnly = ownerOnlyKeys(catalog);
    if (ownerOnly.length > 0) {
        const only: Array<{ role_id: number; permission_id: number }> = await manager.query(
            "SELECT rp.role_id, rp.permission_id FROM role_permissions rp " +
            "INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = 'admin' " +
            "INNER JOIN permissions p ON p.id = rp.permission_id WHERE p.code IN (?)", [ownerOnly]);
        grantsRemoved += await deleteGrants(manager, only);
    }    // The admin holds the client role (it gives it), and the owner holds the admin role (it gives it)
    const grantsAdded = await holdClientPermissions(manager) + await holdAdminPermissions(manager);
    return { mode: "multi", roleChanged: Number(role?.affectedRows ?? 0) > 0, grantsRemoved, grantsAdded };
}

/** Single: the admin is the helper of the super admin again, with every permission its modules give it. */
async function toPlatformAdmin(manager: EntityManager, catalog: ReadonlyArray<CatalogEntry>): Promise<AdminRoleResult> {
    const role = await manager.query(
        "UPDATE roles SET level = ?, is_org_assignable = 0 WHERE system_key = 'admin' AND is_deleted = 0 AND (level <> ? OR is_org_assignable <> 0)",
        [systemRoleLevel("admin", "single"), systemRoleLevel("admin", "single")]);
    const keys = catalog.filter(entry => entry.grantTo.includes("admin")).map(entry => entry.key);
    let grantsAdded = 0;
    for (let start = 0; start < keys.length; start += 200) {
        const added = await manager.query(
            "INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) " +
            "SELECT r.id, p.id, 'all' FROM roles r INNER JOIN permissions p ON p.code IN (?) AND p.is_deleted = 0 " +
            "WHERE r.system_key = 'admin' AND r.is_deleted = 0", [keys.slice(start, start + 200)]);
        grantsAdded += Number(added?.affectedRows ?? 0);
    }
    return { mode: "single", roleChanged: Number(role?.affectedRows ?? 0) > 0, grantsRemoved: 0, grantsAdded };
}

/**
 * Brings the admin role to the shape of [mode] (see the top of this file) and moves the stamp "permissions" so
 * every process loads the roles again. Call it inside a transaction ([manager]).
 */
export async function applyAdminRole(manager: EntityManager, mode: "single" | "multi", catalog: ReadonlyArray<CatalogEntry>): Promise<AdminRoleResult> {
    const result = mode === "multi" ? await toOrganizationAdmin(manager, catalog) : await toPlatformAdmin(manager, catalog);
    if (result.roleChanged || result.grantsRemoved > 0 || result.grantsAdded > 0) {
        await bumpStamp("permissions", manager).catch(() => undefined);
    }
    return result;
}

/** What is wrong with the admin role for [mode], in words (empty = it is as the mode says). Reads only. */
export async function adminRoleProblems(manager: EntityManager, mode: "single" | "multi"): Promise<string[]> {
    if (mode !== "multi") return [];
    const [role] = await manager.query("SELECT level, is_org_assignable FROM roles WHERE system_key = 'admin' AND is_deleted = 0 LIMIT 1");
    if (!role) return [];
    const problems: string[] = [];
    if (Number(role.level) !== systemRoleLevel("admin", "multi")) {
        problems.push(`the admin role has level ${Number(role.level)} (an organization owner is 70: the admin must be ${systemRoleLevel("admin", "multi")})`);
    }
    const [{ total }] = await manager.query(
        "SELECT COUNT(*) AS total FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = 'admin' " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.scope = 'platform' " +
        "WHERE NOT EXISTS (SELECT 1 FROM role_permissions c INNER JOIN roles cr ON cr.id = c.role_id AND cr.system_key = 'client' " +
        "WHERE c.permission_id = rp.permission_id)");
    if (Number(total) > 0) problems.push(`the admin role holds ${Number(total)} permission(s) that reach the whole platform`);
    return problems;
}

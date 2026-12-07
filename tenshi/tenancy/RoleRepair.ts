import path from "path";
import { DataSource } from "typeorm";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { backupTables } from "tenshi/modules/ModuleData";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { systemContext } from "tenshi/events/EventContext";
import { permissionCatalog } from "tenshi/rbac/PermissionCatalog";
import { AdminRoleResult, adminRoleProblems, applyAdminRole } from "tenshi/rbac/AdminRole";
import { TenancyMigrationError } from "tenshi/tenancy/TenancyMigration";

/*
    Repairing the admin role of a database that is ALREADY multi-tenant:

        npm run tenancy:repair-roles [-- --confirm="repair roles"] [-- --backup-dir=<folder>]      (tenancy:repair-roles:prod after the build)

    A SaaS that comes from an older build (or a project whose admin role was edited by hand) can run in multi-tenant mode with the admin role
    still holding permissions that reach the whole platform (the start warns about it). tenancy:to-multi cannot help: with organizations
    already there it stops, because its job is to MOVE data. This command does only the part of it that is about the admin role:

      1. reads the admin role: when it is already the administrator of an organization (level 60, only organization-scope permissions,
         the ones of the client role kept) it says so and does nothing: no backup, no question;
      2. otherwise asks for the written confirmation "repair roles" and writes a backup (.sql) of the tables roles and role_permissions;
      3. in one transaction gives the admin role its multi-tenant shape (tenshi/rbac/AdminRole.ts), audits it (role.permissions_changed) and
         moves the stamp "permissions" so every process loads the roles again.

    It never deletes a role, a user or a permission (only grants of the admin role), can run again (the second run changes nothing) and
    works only with TENANCY.MODE = "multi" (in single mode the admin role is meant to hold everything).
*/

/** The exact text the person writes to confirm the repair. */
export const REPAIR_ROLES_CONFIRMATION = "repair roles";

/** What the repair found and did. */
export interface RepairRolesResult {
    /** What was wrong with the admin role before (empty: it was right and nothing was changed) */
    problems: string[];
    /** The backup file; null when there was nothing to repair */
    backupFile: string | null;
    /** What the change of the admin role did; null when there was nothing to repair */
    result: AdminRoleResult | null;
}

/** What is wrong with the admin role in a multi-tenant database (reads only; empty = nothing to repair). */
export async function planRepairRoles(dataSource: DataSource): Promise<string[]> {
    return adminRoleProblems(dataSource.manager, "multi");
}

/**
 * Brings the admin role of a multi-tenant database to its multi-tenant shape. Without the written [confirmation] it throws
 * TenancyMigrationError (the text says what to write) and changes nothing; with nothing to repair it answers at once.
 */
export async function repairRoles(dataSource: DataSource, registry: Pick<ModuleRegistry, "permissions">,
                                  options: { confirmation: string | null; backupDir: string; now?: Date }): Promise<RepairRolesResult> {
    const problems = await planRepairRoles(dataSource);
    if (problems.length === 0) return { problems, backupFile: null, result: null };
    if ((options.confirmation ?? "").trim() !== REPAIR_ROLES_CONFIRMATION) {
        throw new TenancyMigrationError([`write "${REPAIR_ROLES_CONFIRMATION}" to confirm`]);
    }
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const backupFile = await backupTables(dataSource, ["roles", "role_permissions"], path.join(options.backupDir, `tenancy-repair-roles-${stamp}.sql`));
    const result = await dataSource.transaction(async (manager) => {
        const changed = await applyAdminRole(manager, "multi", permissionCatalog(registry.permissions()));
        await recordAudit({
            action: "role.permissions_changed", entity: "Role", entityId: "admin", context: systemContext(), security: true,
            changes: { via: "tenancy:repair-roles", ...changed },
        }, manager);
        return changed;
    });
    return { problems, backupFile, result };
}

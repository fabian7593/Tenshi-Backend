import path from "path";
import { randomUUID } from "crypto";
import { DataSource } from "typeorm";
import { AppConfig } from "tenshi/config/ConfigManager";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { backupTables } from "tenshi/modules/ModuleData";
import { getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { systemContext } from "tenshi/events/EventContext";
import { permissionCatalog } from "tenshi/rbac/PermissionCatalog";
import { AdminRoleResult, applyAdminRole } from "tenshi/rbac/AdminRole";

/*
    Moving an application between single and multi-tenant. Nothing is ever deleted.

        npm run tenancy:to-multi -- [--confirm="migrate to multi"] [--owner=<email>] [--name="<organization>"]

      single -> multi   1. refuses when there is more than one organization (the data is already split);
                        2. asks for a written confirmation and writes a backup (.sql) of the tables it
                           changes;
                        3. in one transaction: creates the default organization (or reuses the only
                           one there is), fills the empty tenant column of every tenant entity with it,
                           makes every account a member with its current role (the owner, by
                           default the oldest active super admin, gets the owner role) and turns the
                           admin role into the administrator of an organization (tenshi/rbac/AdminRole.ts:
                           level 60, a role an organization may give, only organization-scope permissions).
                        It can run again: it only fills what is still empty and adds the members
                        that are missing. Then set TENANCY.MODE = "multi" and restart.
      multi -> single   refused while there is more than one organization (the rows of several
                        organizations would mix). With one or none it asks for "migrate to single", writes a
                        backup and gives the admin role back its single-mode shape (level 80, its permissions);
                        then set TENANCY.MODE = "single" and restart (the organization and its members stay).
      adjust-admin-role (npm run tenancy:admin-role) does only the change of the admin role for the mode of the
                        configuration: for an application of 2.0 that already runs as multi-tenant.

    MySQL and MariaDB only, like the purge of a module.
*/

/** The exact text the person writes to confirm the move to multi-tenant. */
export const TO_MULTI_CONFIRMATION = "migrate to multi";
/** The exact text the person writes to confirm the move back to single-tenant. */
export const TO_SINGLE_CONFIRMATION = "migrate to single";
/** The exact text the person writes to confirm the change of the admin role of an application that already is multi-tenant. */
export const ADMIN_ROLE_CONFIRMATION = "adjust admin role";

/** Why the move cannot be done (each text says what to do). */
export class TenancyMigrationError extends Error {
    constructor(public readonly problems: string[]) {
        super(`The tenancy cannot change: ${problems.join("; ")}.`);
        this.name = "TenancyMigrationError";
    }
}

/** A table of a tenant entity and its rows without an organization. */
export interface TenantTablePlan {
    table: string;
    column: string;
    rowsWithoutOrganization: number;
}

/** What the move to multi-tenant would do, and what stops it. */
export interface ToMultiPlan {
    /** The organizations that exist (not deleted) */
    organizations: number;
    /** The only organization there is, reused as the default one (null: a new one is created) */
    reuse: { id: string; name: string } | null;
    owner: { id: string; email: string } | null;
    /** The accounts (not deleted) that are not members of the default organization yet */
    accountsWithoutMembership: number;
    tenantTables: TenantTablePlan[];
    /** Empty = it can be done */
    problems: string[];
}

/** What the move did. */
export interface ToMultiResult {
    organizationId: string;
    organizationCreated: boolean;
    membershipsCreated: number;
    rowsFilled: Array<{ table: string; rows: number }>;
    /** What the change of the admin role did */
    adminRole: AdminRoleResult;
    backupFile: string;
}

/** `name` with backticks (the names come from the entity metadata, never from a request). */
function quoted(name: string): string {
    return `\`${String(name).replace(/`/g, "")}\``;
}

/** The tables and tenant columns of the tenant entities this connection knows. */
export function tenantTablesOf(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities">): Array<{ table: string; column: string }> {
    const tables = new Map<string, { table: string; column: string }>();
    for (const { entity, column } of registry.tenantEntities()) {
        if (!dataSource.hasMetadata(entity as any)) continue;
        const metadata = dataSource.getMetadata(entity as any);
        const found = metadata.findColumnWithPropertyName(column);
        if (found) tables.set(metadata.tableName, { table: metadata.tableName, column: found.databaseName });
    }
    return [...tables.values()];
}

/** The number of organizations (not deleted). */
async function countOrganizations(dataSource: DataSource): Promise<number> {
    const [{ total }] = await dataSource.query("SELECT COUNT(*) AS total FROM organizations WHERE is_deleted = 0");
    return Number(total);
}

/** The owner of the default organization: the account of [ownerEmail], else the oldest active super admin. */
async function ownerOf(dataSource: DataSource, ownerEmail: string | null): Promise<{ id: string; email: string } | null> {
    const rows = ownerEmail
        ? await dataSource.query("SELECT id, email FROM users WHERE email = ? AND is_deleted = 0 LIMIT 1", [ownerEmail.trim().toLowerCase()])
        : await dataSource.query("SELECT id, email FROM users WHERE role_code = ? AND account_status = 'active' AND is_deleted = 0 " +
                                 "ORDER BY created_date, id LIMIT 1", [getSuperAdminRole() ?? ""]);
    return rows.length > 0 ? { id: String(rows[0].id), email: String(rows[0].email) } : null;
}

/** What `npm run tenancy:to-multi` would do (nothing is changed). */
export async function planToMulti(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities">,
                                  options: { ownerEmail?: string | null } = {}): Promise<ToMultiPlan> {
    const problems: string[] = [];
    const organizations = await countOrganizations(dataSource);
    let reuse: ToMultiPlan["reuse"] = null;
    if (organizations > 1) {
        problems.push(`there are ${organizations} organizations already: the data is multi-tenant (set TENANCY.MODE = "multi")`);
    } else if (organizations === 1) {
        const [row] = await dataSource.query("SELECT id, name FROM organizations WHERE is_deleted = 0 LIMIT 1");
        reuse = { id: String(row.id), name: String(row.name) };
    }
    const owner = await ownerOf(dataSource, options.ownerEmail ?? null);
    if (owner === null) {
        problems.push(options.ownerEmail
            ? `there is no account with the email of --owner`
            : "there is no active super admin to own the default organization: name one with --owner=<email>");
    }
    const tenantTables: TenantTablePlan[] = [];
    for (const { table, column } of tenantTablesOf(dataSource, registry)) {
        const [{ total }] = await dataSource.query(`SELECT COUNT(*) AS total FROM ${quoted(table)} WHERE ${quoted(column)} IS NULL`);
        tenantTables.push({ table, column, rowsWithoutOrganization: Number(total) });
    }
    const [{ total }] = await dataSource.query(
        "SELECT COUNT(*) AS total FROM users u WHERE u.is_deleted = 0 AND NOT EXISTS " +
        "(SELECT 1 FROM organization_members m WHERE m.user_id = u.id AND m.organization_id = ?)", [reuse?.id ?? ""]);
    return { organizations, reuse, owner, accountsWithoutMembership: Number(total), tenantTables, problems };
}

/**
 * Moves the data to multi-tenant (see the comment at the top). [ownerRole] is TENANCY.OWNER_ROLE (the
 * role must exist: the seed creates it in multi-tenant mode). Throws TenancyMigrationError when
 * something stops it (nothing is changed then).
 */
export async function migrateToMulti(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities" | "permissions">, config: AppConfig,
                                     options: { confirmation: string | null; backupDir: string; ownerEmail?: string | null;
                                                name?: string | null; now?: Date }): Promise<ToMultiResult> {
    const plan = await planToMulti(dataSource, registry, options);
    if (plan.problems.length > 0) {
        throw new TenancyMigrationError(plan.problems);
    }
    if ((options.confirmation ?? "").trim() !== TO_MULTI_CONFIRMATION) {
        throw new TenancyMigrationError([`write "${TO_MULTI_CONFIRMATION}" to confirm`]);
    }
    const ownerRole = config.TENANCY.OWNER_ROLE;
    const [role] = await dataSource.query("SELECT id FROM roles WHERE code = ? AND is_deleted = 0 AND organization_id IS NULL", [ownerRole]);
    if (!role) {
        throw new TenancyMigrationError([`the owner role "${ownerRole}" does not exist: start once in multi-tenant mode or run the seed`]);
    }

    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const tables = ["organizations", "organization_members", "roles", "role_permissions", ...plan.tenantTables.map(table => table.table)];
    const backupFile = await backupTables(dataSource, [...new Set(tables)], path.join(options.backupDir, `tenancy-to-multi-${stamp}.sql`));

    const owner = plan.owner!;
    const result = await dataSource.transaction(async (manager) => {
        let organizationId = plan.reuse?.id ?? "";
        if (plan.reuse === null) {
            organizationId = randomUUID();
            const name = String(options.name ?? "").trim().slice(0, 150) || "Default organization";
            await manager.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', ?)",
                [organizationId, name, owner.id]);
        }
        const rowsFilled: Array<{ table: string; rows: number }> = [];
        for (const { table, column } of plan.tenantTables) {
            const updated = await manager.query(`UPDATE ${quoted(table)} SET ${quoted(column)} = ? WHERE ${quoted(column)} IS NULL`, [organizationId]);
            rowsFilled.push({ table, rows: Number(updated?.affectedRows ?? 0) });
        }
        // Every account with its current role; the owner with the owner role
        const inserted = await manager.query(
            "INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) " +
            "SELECT ?, u.id, CASE WHEN u.id = ? THEN ? ELSE u.role_code END, 'active', ? FROM users u " +
            "WHERE u.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id = ? AND m.user_id = u.id)",
            [organizationId, owner.id, ownerRole, owner.id, organizationId]);
        await manager.query("UPDATE organization_members SET role_code = ?, status = 'active' WHERE organization_id = ? AND user_id = ?",
            [ownerRole, organizationId, owner.id]);
        const membershipsCreated = Number(inserted?.affectedRows ?? 0);
        // The admin becomes the administrator of an organization (level 60, organization permissions only)
        const adminRole = await applyAdminRole(manager, "multi", permissionCatalog(registry.permissions()));
        await recordAudit({
            action: "organization.created", entity: "Organization", entityId: organizationId, context: systemContext(), security: true,
            changes: { via: "tenancy:to-multi", reused: plan.reuse !== null, owner_id: owner.id, memberships: membershipsCreated, rows: rowsFilled, admin_role: adminRole },
        }, manager);
        return { organizationId, organizationCreated: plan.reuse === null, membershipsCreated, rowsFilled, adminRole };
    });
    return { ...result, backupFile };
}

/** Whether the data can go back to single-tenant: refused with more than one organization (nothing is changed). */
export async function planToSingle(dataSource: DataSource): Promise<{ organizations: number; problems: string[] }> {
    const organizations = await countOrganizations(dataSource);
    return {
        organizations,
        problems: organizations > 1
            ? [`there are ${organizations} organizations: single-tenant would mix their rows (close or merge them first; nothing is deleted)`]
            : [],
    };
}

/** What a change of the admin role did. */
export interface AdminRoleChange {
    backupFile: string;
    result: AdminRoleResult;
}

/**
 * Brings the admin role to the shape of [mode] ("multi": the administrator of an organization; "single": the
 * helper of the super admin), after a written confirmation ([confirmation] must be [expected]) and a backup of the
 * roles. Never deletes a role, a permission or a user. Can run again: the second run changes nothing.
 */
async function changeAdminRole(dataSource: DataSource, registry: Pick<ModuleRegistry, "permissions">, mode: "single" | "multi",
                               expected: string, options: { confirmation: string | null; backupDir: string; now?: Date }): Promise<AdminRoleChange> {
    if ((options.confirmation ?? "").trim() !== expected) {
        throw new TenancyMigrationError([`write "${expected}" to confirm`]);
    }
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const backupFile = await backupTables(dataSource, ["roles", "role_permissions"], path.join(options.backupDir, `tenancy-admin-role-${mode}-${stamp}.sql`));
    const result = await dataSource.transaction(async (manager) => {
        const changed = await applyAdminRole(manager, mode, permissionCatalog(registry.permissions()));
        await recordAudit({
            action: "role.permissions_changed", entity: "Role", entityId: "admin", context: systemContext(), security: true,
            changes: { via: `tenancy:${mode === "multi" ? "admin-role" : "to-single"}`, ...changed },
        }, manager);
        return changed;
    });
    return { backupFile, result };
}

/** `npm run tenancy:admin-role` (the mode of the configuration): the admin role of an application of 2.0 that already is multi-tenant. */
export function adjustAdminRole(dataSource: DataSource, registry: Pick<ModuleRegistry, "permissions">, mode: "single" | "multi",
                                options: { confirmation: string | null; backupDir: string; now?: Date }): Promise<AdminRoleChange> {
    return changeAdminRole(dataSource, registry, mode, ADMIN_ROLE_CONFIRMATION, options);
}

/**
 * multi -> single: refused while there are several organizations; else, after "migrate to single" and a backup, the
 * admin role goes back to its single-mode shape. Then set TENANCY.MODE = "single" and restart.
 */
export async function migrateToSingle(dataSource: DataSource, registry: Pick<ModuleRegistry, "permissions">,
                                      options: { confirmation: string | null; backupDir: string; now?: Date }): Promise<AdminRoleChange> {
    const plan = await planToSingle(dataSource);
    if (plan.problems.length > 0) {
        throw new TenancyMigrationError(plan.problems);
    }
    return changeAdminRole(dataSource, registry, "single", TO_SINGLE_CONFIRMATION, options);
}

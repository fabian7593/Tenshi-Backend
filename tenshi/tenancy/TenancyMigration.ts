import path from "path";
import { randomUUID } from "crypto";
import { DataSource, EntityManager } from "typeorm";
import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { backupTables } from "tenshi/modules/ModuleData";
import { getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { systemContext } from "tenshi/events/EventContext";
import { permissionCatalog } from "tenshi/rbac/PermissionCatalog";
import { AdminRoleResult, adminRoleProblems, applyAdminRole } from "tenshi/rbac/AdminRole";
import { moveMemberPermissions } from "tenshi/rbac/RbacSeeder";
import { BillingMoveSummary, existingBillingTables, moveBillingOwners } from "tenshi/tenancy/BillingOwnerMove";
import { fillMissingSlugs } from "tenshi/tenancy/OrgSlugFill";
import { LeftOutRows, PerUserTablePlan, planPerUser, runPerUser, tenantTableInfos } from "tenshi/tenancy/PerUserMove";
import type { TenancyStrategy } from "tenshi/tenancy/TenancyStrategy";
import { realignRagSpacesWith } from "tenshi/ai/rag/RagScopeKeys";

/*
    Moving an application between single and multi-tenant. Nothing is ever deleted.

        npm run tenancy:to-multi -- --strategy=shared|per-user [--confirm="migrate to multi"] [--owner=<email>] [--name="<organization>"]

      single -> multi   1. refuses when there is more than one organization (the data is already split);
                        2. asks for a written confirmation and writes a backup (.sql) of the tables it
                           changes;
                        3. in one transaction, by the strategy you choose (--strategy; without it a terminal asks
                           and a script is stopped with both options):
                           shared    (an internal app: one team) creates the default organization (or reuses the
                                     only one there is), fills the empty tenant column of every tenant entity with
                                     it and makes every account a member with its current role (the owner, by
                                     default the oldest active super admin, gets the owner role);
                           per-user  (a SaaS: one company per customer) gives every account that is not the super
                                     admin and not yet an active member of an organization an organization of its
                                     own (it is the owner; named after the account) and puts the rows without
                                     organization of every tenant entity in the organization of the account they
                                     belong to (tenantEntities `ownedBy`, see tenshi/modules/defineModule.ts and
                                     tenshi/tenancy/PerUserMove.ts). A table whose rows have no declared owner
                                     stops the move; rows whose account is missing, deleted or the super admin stay
                                     without organization and are listed. Nothing is guessed, nothing is deleted;
                           then the admin role becomes the administrator of an organization (tenshi/rbac/AdminRole.ts:
                           level 60, a role an organization may give, only organization-scope permissions);
                           4. the billing records of a user (subscription, usage, trial, coupons, credit wallet)
                           go to the organization the user owns (tenshi/tenancy/BillingOwnerMove.ts); a case
                           with no clear answer is left as it is and listed.
                        It can run again: it only fills what is still empty and adds what is missing. Then set
                        TENANCY.MODE = "multi" and restart.
      multi -> single   refused while there is more than one organization (the rows of several
                        organizations would mix). With one or none it asks for "migrate to single", writes a
                        backup, gives the admin role back its single-mode shape (level 80, its permissions) and
                        moves the billing records of the organization to its owner (BillingOwnerMove.ts);
                        then set TENANCY.MODE = "single" and restart (the organization and its members stay).

    MySQL and MariaDB only, like the purge of a module.
*/

/** The exact text the person writes to confirm the move to multi-tenant. */
export const TO_MULTI_CONFIRMATION = "migrate to multi";
/** The exact text the person writes to confirm the move back to single-tenant. */
export const TO_SINGLE_CONFIRMATION = "migrate to single";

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
    strategy: TenancyStrategy;
    /** The organizations that exist (not deleted) */
    organizations: number;
    /** The only organization there is, reused as the default one (shared) or kept with its members (per-user); null: none exists */
    reuse: { id: string; name: string } | null;
    /** shared: the owner of the default organization. per-user: null (every account owns its own) */
    owner: { id: string; email: string } | null;
    /** shared: the accounts (not deleted) that are not members of the default organization yet. per-user: the accounts that get an organization of their own */
    accountsWithoutMembership: number;
    tenantTables: TenantTablePlan[];
    /** per-user: what happens to the rows of each table (filled, left out, moved with the billing records) */
    perUser: PerUserTablePlan[];
    /** Empty = it can be done */
    problems: string[];
}

/** What the move did. */
export interface ToMultiResult {
    strategy: TenancyStrategy;
    /** shared: the default organization. per-user: null (one per account) */
    organizationId: string | null;
    /** shared: the default organization was created now. per-user: any organization was created */
    organizationCreated: boolean;
    /** per-user: how many organizations were created (shared: 1 or 0) */
    organizationsCreated: number;
    membershipsCreated: number;
    rowsFilled: Array<{ table: string; rows: number }>;
    /** per-user: rows that stay without organization because their account is missing, deleted or the super admin (nothing is deleted) */
    leftOut: LeftOutRows[];
    /** What the change of the admin role did */
    adminRole: AdminRoleResult;
    /** The billing records that went from their user to the organization, and the owners that were left as they are */
    billing: BillingMoveSummary;
    backupFile: string;
}

/** `name` with backticks (the names come from the entity metadata, never from a request). */
function quoted(name: string): string {
    return `\`${String(name).replace(/`/g, "")}\``;
}

/** The tables and tenant columns of the tenant entities this connection knows. */
export function tenantTablesOf(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities">): Array<{ table: string; column: string }> {
    return tenantTableInfos(dataSource, registry).map(({ table, column }) => ({ table, column }));
}

/** The number of organizations (not deleted). */
async function countOrganizations(dataSource: DataSource): Promise<number> {
    const [{ total }] = await dataSource.query("SELECT COUNT(*) AS total FROM organizations WHERE is_deleted = 0");
    return Number(total);
}

/** Runs the tenancyMoved of every module inside the move; returns the rows each one moved (only the ones that moved some). */
async function runTenancyMoves(registry: Partial<Pick<ModuleRegistry, "tenancyMoves">>, to: "multi" | "single",
                               manager: EntityManager): Promise<Record<string, number>> {
    const moved: Record<string, number> = {};
    for (const { module, run } of registry.tenancyMoves?.() ?? []) {
        const rows = await run({ to, query: (sql, params) => manager.query(sql, params as any[]) });
        if (rows > 0) moved[module] = rows;
    }
    return moved;
}

/** The owner of the default organization: the account of [ownerEmail], else the oldest active super admin. */
async function ownerOf(dataSource: DataSource, ownerEmail: string | null): Promise<{ id: string; email: string } | null> {
    const rows = ownerEmail
        ? await dataSource.query("SELECT id, email FROM users WHERE email = ? AND is_deleted = 0 LIMIT 1", [ownerEmail.trim().toLowerCase()])
        : await dataSource.query("SELECT id, email FROM users WHERE role_code = ? AND account_status = 'active' AND is_deleted = 0 " +
                                 "ORDER BY created_date, id LIMIT 1", [getSuperAdminRole() ?? ""]);
    return rows.length > 0 ? { id: String(rows[0].id), email: String(rows[0].email) } : null;
}

/**
 * What `npm run tenancy:to-multi` would do (nothing is changed). [options.strategy] is "shared" by default (the one
 * of before); --owner and --name are only for "shared".
 */
export async function planToMulti(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities">,
                                  options: { ownerEmail?: string | null; name?: string | null; strategy?: TenancyStrategy } = {}): Promise<ToMultiPlan> {
    const strategy = options.strategy ?? "shared";
    const problems: string[] = [];
    const organizations = await countOrganizations(dataSource);
    let reuse: ToMultiPlan["reuse"] = null;
    // per-user may run again with many organizations (the ones it made): it only gives one to the accounts that have none
    if (organizations > 1 && strategy === "shared") {
        problems.push(`there are ${organizations} organizations already: the data is multi-tenant (set TENANCY.MODE = "multi")`);
    } else if (organizations === 1) {
        const [row] = await dataSource.query("SELECT id, name FROM organizations WHERE is_deleted = 0 LIMIT 1");
        reuse = { id: String(row.id), name: String(row.name) };
    }
    const infos = tenantTableInfos(dataSource, registry);
    const tenantTables: TenantTablePlan[] = [];
    for (const { table, column } of infos) {
        const [{ total }] = await dataSource.query(`SELECT COUNT(*) AS total FROM ${quoted(table)} WHERE ${quoted(column)} IS NULL`);
        tenantTables.push({ table, column, rowsWithoutOrganization: Number(total) });
    }

    if (strategy === "per-user") {
        if (options.ownerEmail || options.name) {
            problems.push("--owner and --name are only for --strategy=shared: with per-user every account owns an organization named after it (rename them later)");
        }
        const perUser = await planPerUser(dataSource, infos, getSuperAdminRole());
        problems.push(...perUser.problems);
        return { strategy, organizations, reuse, owner: null, accountsWithoutMembership: perUser.newOrganizations, tenantTables, perUser: perUser.tables, problems };
    }

    const owner = await ownerOf(dataSource, options.ownerEmail ?? null);
    if (owner === null) {
        problems.push(options.ownerEmail
            ? `there is no account with the email of --owner`
            : "there is no active super admin to own the default organization: name one with --owner=<email>");
    }
    const [{ total }] = await dataSource.query(
        "SELECT COUNT(*) AS total FROM users u WHERE u.is_deleted = 0 AND NOT EXISTS " +
        "(SELECT 1 FROM organization_members m WHERE m.user_id = u.id AND m.organization_id = ?)", [reuse?.id ?? ""]);
    return { strategy, organizations, reuse, owner, accountsWithoutMembership: Number(total), tenantTables, perUser: [], problems };
}

/**
 * Moves the data to multi-tenant (see the comment at the top). [ownerRole] is TENANCY.OWNER_ROLE (the
 * role must exist: the seed creates it in multi-tenant mode). Throws TenancyMigrationError when
 * something stops it (nothing is changed then).
 */
export async function migrateToMulti(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities" | "permissions"> & Partial<Pick<ModuleRegistry, "tenancyMoves">>, config: AppConfig,
                                     options: { confirmation: string | null; backupDir: string; strategy?: TenancyStrategy; ownerEmail?: string | null;
                                                name?: string | null; now?: Date }): Promise<ToMultiResult> {
    const strategy = options.strategy ?? "shared";
    const plan = await planToMulti(dataSource, registry, { ...options, strategy });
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
    const tables = ["organizations", "organization_members", "roles", "role_permissions", ...plan.tenantTables.map(table => table.table),
                    ...await existingBillingTables(dataSource.manager)];
    const backupFile = await backupTables(dataSource, [...new Set(tables)], path.join(options.backupDir, `tenancy-to-multi-${stamp}.sql`));

    const result = await dataSource.transaction(async (manager): Promise<Omit<ToMultiResult, "backupFile">> => {
        let organizationId: string | null = plan.reuse?.id ?? "";
        let organizationsCreated = 0;
        let membershipsCreated = 0;
        let rowsFilled: Array<{ table: string; rows: number }> = [];
        let leftOut: LeftOutRows[] = [];
        let ownerId: string | null = null;
        if (strategy === "per-user") {
            // One organization per account, its rows in it (the billing records follow below, once the memberships exist)
            const done = await runPerUser(manager, tenantTableInfos(dataSource, registry),
                { newOrganizations: plan.accountsWithoutMembership, tables: plan.perUser, problems: [] }, { ownerRole, superRole: getSuperAdminRole() });
            organizationId = null;
            organizationsCreated = done.organizationsCreated;
            membershipsCreated = done.membershipsCreated;
            rowsFilled = done.rowsFilled;
            leftOut = done.leftOut;
        } else {
            const owner = plan.owner!;
            ownerId = owner.id;
            if (plan.reuse === null) {
                organizationId = randomUUID();
                const name = String(options.name ?? "").trim().slice(0, 150) || "Default organization";
                await manager.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', ?)",
                    [organizationId, name, owner.id]);
                await fillMissingSlugs(manager);
                organizationsCreated = 1;
            }
            for (const { table, column } of plan.tenantTables) {
                const updated = await manager.query(`UPDATE ${quoted(table)} SET ${quoted(column)} = ? WHERE ${quoted(column)} IS NULL`, [organizationId]);
                rowsFilled.push({ table, rows: Number(updated?.affectedRows ?? 0) });
            }
            // The quota of a row of the organization (ownedBy.billingColumn: an account in single mode) is the
            // organization's now, as with per-user; a value that is not an account id is left as it is
            for (const info of tenantTableInfos(dataSource, registry)) {
                const billingColumn = info.owner?.billingColumn ?? null;
                if (billingColumn === null || info.problem !== null) continue;
                await manager.query(
                    `UPDATE ${quoted(info.table)} t INNER JOIN users u ON u.id = t.${quoted(billingColumn)} ` +
                    `SET t.${quoted(billingColumn)} = ? WHERE t.${quoted(info.column)} = ?`, [organizationId, organizationId]);
            }
            // Every account with its current role; the owner with the owner role
            const inserted = await manager.query(
                "INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) " +
                "SELECT ?, u.id, CASE WHEN u.id = ? THEN ? ELSE u.role_code END, 'active', ? FROM users u " +
                "WHERE u.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id = ? AND m.user_id = u.id)",
                [organizationId, owner.id, ownerRole, owner.id, organizationId]);
            await manager.query("UPDATE organization_members SET role_code = ?, status = 'active' WHERE organization_id = ? AND user_id = ?",
                [ownerRole, organizationId, owner.id]);
            membershipsCreated = Number(inserted?.affectedRows ?? 0);
        }
        // 3.1.8: the sources of the RAG are their organization's now (their space, key and scopes follow; it can be undone by moving back)
        const ragSources = await realignRagSpacesWith((sql, params) => manager.query(sql, params as any[]), true);
        // Phase 4: what each module rewrites itself (the chat for the customers follows the sources of its company)
        const modulesMoved = await runTenancyMoves(registry, "multi", manager);
        // The admin becomes the administrator of an organization (level 60, organization permissions only)
        // The members of the companies get what the modules give them (before the admin role: it holds what the client role has).
        // Only when it really moves: run again on a database that already has companies, what somebody took from the members stays taken
        const catalog = permissionCatalog(registry.permissions());
        const moves = (await adminRoleProblems(manager, "multi")).length > 0;
        const memberPermissions = moves ? await moveMemberPermissions(manager, "multi", catalog) : 0;
        const adminRole = await applyAdminRole(manager, "multi", catalog);
        // The billing of a user goes to the organization the user owns (the memberships above exist by now)
        const billing = await moveBillingOwners(manager, "to-organization", ownerRole);
        await recordAudit({
            action: "organization.created", entity: "Organization", entityId: organizationId ?? "per-user", context: systemContext(), security: true,
            changes: { via: "tenancy:to-multi", strategy, reused: plan.reuse !== null, owner_id: ownerId, organizations_created: organizationsCreated,
                       memberships: membershipsCreated, rows: rowsFilled, left_out: leftOut.map(item => ({ table: item.table, rows: item.rows })),
                       admin_role: adminRole, member_permissions: memberPermissions, billing_moved: billing.moved.length, billing_skipped: billing.skipped.length,
                       rag_sources: ragSources.documents, modules_moved: modulesMoved },
        }, manager);
        return { strategy, organizationId, organizationCreated: organizationsCreated > 0, organizationsCreated, membershipsCreated, rowsFilled, leftOut, adminRole, billing };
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

/** What the move back to single-tenant did. */
export interface ToSingleResult {
    backupFile: string;
    /** What the change of the admin role did */
    result: AdminRoleResult;
    /** The billing records that went from the organization to its owner, and the organizations that were left as they are */
    billing: BillingMoveSummary;
}

/**
 * multi -> single: refused while there are several organizations; else, after "migrate to single" and a backup, the
 * admin role goes back to its single-mode shape and the billing records of the organization go to its owner (a case
 * with no clear answer is left as it is and listed). [ownerRole] is TENANCY.OWNER_ROLE (default: the one of the
 * configuration). Then set TENANCY.MODE = "single" and restart.
 */
export async function migrateToSingle(dataSource: DataSource, registry: Pick<ModuleRegistry, "permissions"> & Partial<Pick<ModuleRegistry, "tenancyMoves">>,
                                      options: { confirmation: string | null; backupDir: string; ownerRole?: string; now?: Date }): Promise<ToSingleResult> {
    const plan = await planToSingle(dataSource);
    if (plan.problems.length > 0) {
        throw new TenancyMigrationError(plan.problems);
    }
    if ((options.confirmation ?? "").trim() !== TO_SINGLE_CONFIRMATION) {
        throw new TenancyMigrationError([`write "${TO_SINGLE_CONFIRMATION}" to confirm`]);
    }
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const ownerRole = options.ownerRole ?? ConfigManager.getInstance().getConfig().TENANCY.OWNER_ROLE;
    const tables = ["roles", "role_permissions", "organization_members", ...await existingBillingTables(dataSource.manager)];
    const backupFile = await backupTables(dataSource, tables, path.join(options.backupDir, `tenancy-to-single-${stamp}.sql`));
    const { result, billing } = await dataSource.transaction(async (manager) => {
        const catalog = permissionCatalog(registry.permissions());
        // Without companies nothing is filtered by company: what the members had for its rows is taken from every account
        const memberPermissions = await moveMemberPermissions(manager, "single", catalog);
        const changed = await applyAdminRole(manager, "single", catalog);
        const moved = await moveBillingOwners(manager, "to-user", ownerRole);
        // 3.1.8: each source of the RAG goes to the person who added it (tenant_id stays: moving back gives it to the organization again)
        const ragSources = await realignRagSpacesWith((sql, params) => manager.query(sql, params as any[]), false);
        const modulesMoved = await runTenancyMoves(registry, "single", manager);
        await recordAudit({
            action: "role.permissions_changed", entity: "Role", entityId: "admin", context: systemContext(), security: true,
            changes: { via: "tenancy:to-single", ...changed, member_permissions: memberPermissions, billing_moved: moved.moved.length, billing_skipped: moved.skipped.length,
                       rag_sources: ragSources.documents, modules_moved: modulesMoved },
        }, manager);
        return { result: changed, billing: moved };
    });
    return { backupFile, result, billing };
}

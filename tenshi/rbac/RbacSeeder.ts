import { DataSource, EntityManager, QueryRunner } from "typeorm";
import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { bumpStamp } from "tenshi/cache/VersionStamps";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { CatalogEntry, SystemRoleKey, permissionCatalog } from "tenshi/rbac/PermissionCatalog";
import { systemRoleLevel } from "tenshi/rbac/PermissionService";
import { factoryRoleText } from "tenshi/rbac/RoleTexts";
import { tenancyModeIn } from "tenshi/tenancy/Tenancy";
import { adminRoleProblems } from "tenshi/rbac/AdminRole";

/*
    The seed of the roles and permissions in the database. It runs at every start (and
    in npm run setup) and only ADDS what is missing, so it is safe to run again and again, and from
    several processes at once (a named lock of the server):

      1. the system roles: super_admin (SERVER.SUPER_ADMIN_ROLE, level 100), admin (ROLES.ADMIN_ROLE,
         level 80) and client (ROLES.CLIENT_ROLE, level 10, public, the default role of new accounts),
         (a role that already exists is never changed, only marked as the system role the first time);
      2. the catalog: the permissions the modules declare (defineModule);
      3. the grants, only for a role created now or a permission created now: the admin, client and
         owner roles get the permissions declared with grantTo (default: admin).
         So a permission an administrator removed from a role is never given back, and a module
         installed later brings its permissions to the admin role.
      4. The roles admin and owner hold every permission of the client role (they give it).

    After the first start the roles are managed with the /roles endpoints. The roles.json of Tenshi
    1.x is brought in once with npm run roles:import (tenshi/rbac/RolesImport.ts).
*/

/** What the seed created. */
export interface RbacSeedResult {
    rolesCreated: string[];
    permissionsCreated: string[];
    grantsAdded: number;
}

interface DesiredRole {
    code: string;
    name: string;
    description: string | null;
    level: number;
    systemKey: SystemRoleKey | null;
    isPublic: boolean;
}

const cut = (value: unknown, max: number): string | null =>
    value === undefined || value === null || String(value).trim() === "" ? null : String(value).trim().slice(0, max);

/** The roles that must exist: the system roles. */
export function desiredRoles(config: AppConfig): DesiredRole[] {
    const roles: DesiredRole[] = [];
    const add = (role: DesiredRole) => {
        if (role.code !== "" && !roles.some(existing => existing.code === role.code)) roles.push(role);
    };
    const mode = tenancyModeIn(config);
    // The row keeps the English texts; what a person reads comes in their language while nobody changes them (texts_key, RoleTexts.ts)
    const system = (code: string, systemKey: SystemRoleKey, isPublic: boolean) => {
        add({ code: cut(code, 100) ?? "", ...factoryRoleText(systemKey, "en", mode), level: systemRoleLevel(systemKey, mode) as number, systemKey, isPublic });
    };
    system(getSuperAdminRole() ?? "super_admin", "super_admin", false);
    // Multi-tenant: the administrator of an organization (level 60, below its owner); single: the helper of the super admin
    system(config.ROLES.ADMIN_ROLE, "admin", false);
    system(config.ROLES.CLIENT_ROLE, "client", true);
    // The owner of an organization, only in multi-tenant mode (what a client can do, and manage its organization)
    if (mode === "multi") system(config.TENANCY.OWNER_ROLE, "owner", false);
    return roles;
}

/** Runs [work] holding a named lock of the server. */
async function withSeedLock<T>(dataSource: DataSource, work: () => Promise<T>): Promise<T> {
    const lockName = `tenshi_rbac_seed:${String(dataSource.options.database ?? "")}`.slice(0, 64);
    const queryRunner: QueryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
        const rows = await queryRunner.query("SELECT GET_LOCK(?, ?) AS acquired", [lockName, 60]);
        if (Number(rows?.[0]?.acquired) !== 1) {
            throw new Error("Another process is seeding the roles (waited 60 s for the lock).");
        }
        try {
            return await work();
        } finally {
            await queryRunner.query("SELECT RELEASE_LOCK(?)", [lockName]);
        }
    } finally {
        await queryRunner.release();
    }
}

interface RoleRow { id: number; code: string; system_key: SystemRoleKey | null }
interface PermissionRow { id: number; code: string; module: string; description: string | null; is_scoped: boolean; scope: string }

async function roleRows(dataSource: DataSource): Promise<Map<string, RoleRow>> {
    // Only the global roles: a company's copy has the code of its template (roles.organization_id)
    const rows = await dataSource.query("SELECT id, code, system_key FROM roles WHERE organization_id IS NULL");
    return new Map(rows.map((row: any) => [String(row.code), { id: Number(row.id), code: String(row.code), system_key: row.system_key ?? null }]));
}

async function permissionRows(dataSource: DataSource): Promise<Map<string, PermissionRow>> {
    const rows = await dataSource.query("SELECT id, code, module, description, is_scoped, scope FROM permissions");
    return new Map(rows.map((row: any) => [String(row.code), {
        id: Number(row.id), code: String(row.code), module: String(row.module), description: row.description ?? null,
        is_scoped: Number(row.is_scoped) === 1, scope: String(row.scope ?? "platform"),
    }]));
}

/** 1. The roles that are missing (and the system roles marked). Returns the codes created. */
async function seedRoles(dataSource: DataSource, desired: DesiredRole[], mode: "single" | "multi"): Promise<{ created: Set<string>; changed: boolean }> {
    const existing = await roleRows(dataSource);
    const systemTaken = new Set([...existing.values()].map(row => row.system_key).filter(key => key !== null));
    const defaultRows = await dataSource.query("SELECT COUNT(*) AS n FROM roles WHERE is_default = 1 AND is_deleted = 0 AND organization_id IS NULL");
    let hasDefault = Number(defaultRows?.[0]?.n) > 0;
    const created = new Set<string>();
    let changed = false;

    for (const role of desired) {
        const row = existing.get(role.code);
        const systemFree = role.systemKey !== null && !systemTaken.has(role.systemKey);
        if (row) {
            // A role that already exists (made by hand, or imported) becomes the system role once, with the texts somebody gave it
            if (systemFree && row.system_key === null) {
                await dataSource.query("UPDATE roles SET system_key = ?, level = ?, is_org_assignable = ? WHERE id = ? AND system_key IS NULL",
                    [role.systemKey, role.level, orgAssignable(role.systemKey, mode) ? 1 : 0, row.id]);
                systemTaken.add(role.systemKey!);
                changed = true;
            }
            continue;
        }
        if (role.systemKey !== null && !systemFree) {
            // That system role exists with another code (the configuration changed): this code is not created
            debuggingMessage(`The system role ${role.systemKey} already exists with another code: "${role.code}" is not created.`);
            continue;
        }
        const isDefault = role.systemKey === "client" && !hasDefault;
        const result = await dataSource.query(
            "INSERT IGNORE INTO roles (code, name, description, texts_key, level, system_key, is_public, is_default, is_org_assignable, org_editable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [role.code, role.name, role.description, role.systemKey, role.level, role.systemKey, role.isPublic ? 1 : 0, isDefault ? 1 : 0,
             orgAssignable(role.systemKey, mode) ? 1 : 0, role.systemKey === "client" || role.systemKey === "admin" ? 1 : 0]);
        if (Number(result?.affectedRows ?? 0) === 1) {
            created.add(role.code);
            if (role.systemKey) systemTaken.add(role.systemKey);
            hasDefault = hasDefault || isDefault;
            changed = true;
        }
    }
    return { created, changed };
}

/** 2. The permissions that are missing (and the description of the ones a module declares, kept up to date). */
async function seedPermissions(dataSource: DataSource, catalog: CatalogEntry[]): Promise<{ created: Set<string>; changed: boolean }> {
    const existing = await permissionRows(dataSource);
    const created = new Set<string>();
    let changed = false;
    for (const entry of catalog) {
        const row = existing.get(entry.key);
        if (!row) {
            const result = await dataSource.query(
                "INSERT IGNORE INTO permissions (code, module, description, is_scoped, scope) VALUES (?, ?, ?, ?, ?)",
                [entry.key, entry.module.slice(0, 60), entry.description ? entry.description.slice(0, 500) : null, entry.scoped ? 1 : 0, entry.scope]);
            if (Number(result?.affectedRows ?? 0) === 1) {
                created.add(entry.key);
                changed = true;
            }
        } else if ((row.module !== entry.module || row.description !== entry.description || row.is_scoped !== entry.scoped || row.scope !== entry.scope)) {
            await dataSource.query("UPDATE permissions SET module = ?, description = ?, is_scoped = ?, scope = ? WHERE id = ?",
                [entry.module.slice(0, 60), entry.description ? entry.description.slice(0, 500) : null, entry.scoped ? 1 : 0, entry.scope, row.id]);
            changed = true;
        }
    }
    return { created, changed };
}

/**
 * The grants a seed gives: for every role created now or permission created now, the permissions the
 * modules declare for its system role (grantTo with every row, grantOwn with its own ones; the owner also gets what the client
 * gets; grantMembers gives it to the client role only with companies). Items of [role code, permission key, scope]. The super
 * admin has none: it has every permission without rows.
 */
export function plannedGrants(roles: Iterable<{ code: string; system_key: SystemRoleKey | null }>, catalog: CatalogEntry[],
                              newRoles: Set<string>, newPermissions: Set<string>, mode: "single" | "multi" = "single"): Array<[string, string, "all" | "own"]> {
    const grants: Array<[string, string, "all" | "own"]> = [];
    for (const role of roles) {
        if (role.system_key === null || role.system_key === "super_admin") continue;
        const roleIsNew = newRoles.has(role.code);
        for (const entry of catalog) {
            if (!roleIsNew && !newPermissions.has(entry.key)) continue;
            // Multi-tenant: the admin of an organization never gets what reaches the whole platform
            if (mode === "multi" && role.system_key === "admin" && entry.scope === "platform") continue;
            const systemKey = role.system_key;
            const given = (list: CatalogEntry["grantTo"]) => list.includes(systemKey) || (systemKey === "owner" && list.includes("client"));
            const asMember = mode === "multi" && entry.grantMembers === true && entry.scope === "organization";
            if (given(entry.grantTo) || asMember) grants.push([role.code, entry.key, "all"]);
            else if (given(entry.grantOwn ?? [])) grants.push([role.code, entry.key, "own"]);
        }
    }
    return grants;
}

/** 3. The grants of the roles and permissions created now. Returns how many were added. */
async function seedGrants(dataSource: DataSource, catalog: CatalogEntry[],
                          newRoles: Set<string>, newPermissions: Set<string>, mode: "single" | "multi"): Promise<number> {
    if (newRoles.size === 0 && newPermissions.size === 0) return 0;
    const roles = await roleRows(dataSource);
    const permissions = await permissionRows(dataSource);

    const values: Array<[number, number, string]> = [];
    for (const [roleCode, key, scope] of plannedGrants(roles.values(), catalog, newRoles, newPermissions, mode)) {
        const permission = permissions.get(key);
        if (permission) values.push([roles.get(roleCode)!.id, permission.id, scope]);
    }
    let added = 0;
    for (let start = 0; start < values.length; start += 200) {
        const batch = values.slice(start, start + 200);
        // Only "(?, ?, ?)" groups: every value goes as a parameter
        const placeholders = batch.map(() => "(?, ?, ?)").join(", ");
        const result = await dataSource.query(`INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) VALUES ${placeholders}`,
            batch.flat());
        added += Number(result?.affectedRows ?? 0);
    }
    return added;
}

/** The system roles that an organization may give (roles.is_org_assignable): the admin too in multi-tenant mode (an owner gives it). */
function orgAssignable(systemKey: SystemRoleKey | null, mode: "single" | "multi"): boolean {
    return systemKey === "client" || systemKey === "owner" || (mode === "multi" && systemKey === "admin");
}

/**
 * The roles admin and owner always hold every permission of the client role, with a scope at
 * least as wide: they give the client role, and giving a role is giving its permissions (RoleGuard,
 * rule 2). Runs at every start and when the permissions of the client role change. Returns how many
 * grants it added or widened.
 */
export async function holdClientPermissions(manager: EntityManager): Promise<number> {
    // The permissions they miss (INSERT IGNORE: only the new rows count)
    const inserted = await manager.query(
        "INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) " +
        "SELECT r.id, rp.permission_id, rp.scope FROM role_permissions rp " +
        "INNER JOIN roles c ON c.id = rp.role_id AND c.system_key = 'client' " +
        "INNER JOIN roles r ON r.system_key IN ('admin', 'owner') AND r.is_deleted = 0");
    // The ones they have only for their own rows while the client has them for every row
    const widened = await manager.query(
        "UPDATE role_permissions h " +
        "INNER JOIN roles r ON r.id = h.role_id AND r.system_key IN ('admin', 'owner') " +
        "INNER JOIN role_permissions rp ON rp.permission_id = h.permission_id AND rp.scope = 'all' " +
        "INNER JOIN roles c ON c.id = rp.role_id AND c.system_key = 'client' " +
        "SET h.scope = 'all' WHERE h.scope = 'own'");
    return Number(inserted?.affectedRows ?? 0) + Number(widened?.affectedRows ?? 0);
}

/**
 * What changes for the client role when the data moves between the two modes (see ModulePermission.grantMembers). To "multi": the
 * members of the companies get what the modules give them. To "single": it is taken from them, because without companies the same
 * permission would open the rows of everybody to every account; what grantTo gives the client stays. Only the moves call it, never
 * the start: a permission the owner of the application took from the role stays taken. Returns how many it gave or took.
 */
export async function moveMemberPermissions(manager: EntityManager, mode: "single" | "multi", catalog: ReadonlyArray<CatalogEntry>): Promise<number> {
    const keys = catalog.filter(entry => entry.grantMembers === true && entry.scope === "organization" && !entry.grantTo.includes("client")).map(entry => entry.key);
    let changed = 0;
    for (let start = 0; start < keys.length; start += 200) {
        const batch = keys.slice(start, start + 200);
        if (mode === "multi") {
            const added = await manager.query(
                "INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) " +
                "SELECT r.id, p.id, 'all' FROM roles r INNER JOIN permissions p ON p.code IN (?) AND p.is_deleted = 0 " +
                "WHERE r.system_key = 'client' AND r.is_deleted = 0", [batch]);
            changed += Number(added?.affectedRows ?? 0);
            continue;
        }
        // Selected first and deleted by their ids (a DELETE that reads its own table fails on MySQL, error 1093)
        const rows: Array<{ role_id: number; permission_id: number }> = await manager.query(
            "SELECT rp.role_id, rp.permission_id FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = 'client' " +
            "INNER JOIN permissions p ON p.id = rp.permission_id AND p.code IN (?) WHERE rp.scope = 'all'", [batch]);
        for (const roleId of new Set(rows.map(row => Number(row.role_id)))) {
            const ids = rows.filter(row => Number(row.role_id) === roleId).map(row => row.permission_id);
            const removed = await manager.query("DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (?)", [roleId, ids]);
            changed += Number(removed?.affectedRows ?? 0);
        }
    }
    return changed;
}

/**
 * The owner role holds every organization-scope permission of the admin role, with a scope at least as wide
 * (multi-tenant): an owner gives the admin role, and giving a role is giving its permissions (RoleGuard, rule 2).
 * Never a permission that reaches the whole platform (an admin of a database made in single mode may still hold some:
 * the owner must not get them). Returns how many grants it added or widened.
 */
export async function holdAdminPermissions(manager: EntityManager): Promise<number> {
    const inserted = await manager.query(
        "INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) " +
        "SELECT o.id, rp.permission_id, rp.scope FROM role_permissions rp " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.scope = 'organization' " +
        "INNER JOIN roles a ON a.id = rp.role_id AND a.system_key = 'admin' " +
        "INNER JOIN roles o ON o.system_key = 'owner' AND o.is_deleted = 0");
    const widened = await manager.query(
        "UPDATE role_permissions h " +
        "INNER JOIN roles o ON o.id = h.role_id AND o.system_key = 'owner' " +
        "INNER JOIN permissions p ON p.id = h.permission_id AND p.scope = 'organization' " +
        "INNER JOIN role_permissions rp ON rp.permission_id = h.permission_id AND rp.scope = 'all' " +
        "INNER JOIN roles a ON a.id = rp.role_id AND a.system_key = 'admin' " +
        "SET h.scope = 'all' WHERE h.scope = 'own'");
    return Number(inserted?.affectedRows ?? 0) + Number(widened?.affectedRows ?? 0);
}

/**
 * Seeds the system roles, the catalog of permissions of the modules and their first
 * grants (only what is missing). Moves the stamp "permissions" when something changed.
 */
export async function seedRolesAndPermissions(dataSource: DataSource, config: AppConfig = ConfigManager.getInstance().getConfig(),
                                              registry: Pick<ModuleRegistry, "permissions"> = require("tenshi/modules/ModuleRegistry").moduleRegistry): Promise<RbacSeedResult> {
    const catalog = permissionCatalog(registry.permissions());
    const mode = tenancyModeIn(config);
    return withSeedLock(dataSource, async () => {
        const roles = await seedRoles(dataSource, desiredRoles(config), mode);
        const permissions = await seedPermissions(dataSource, catalog);
        const grantsAdded = await seedGrants(dataSource, catalog, roles.created, permissions.created, mode) +
            await holdClientPermissions(dataSource.manager) + (mode === "multi" ? await holdAdminPermissions(dataSource.manager) : 0);
        if (roles.changed || permissions.changed || grantsAdded > 0) {
            // The other processes load the roles again; a database without the stamps table (synchronize) only logs it
            await bumpStamp("permissions", dataSource.manager).catch((error: any) =>
                debuggingMessage(`The permissions stamp could not be moved: ${String(error?.message ?? error)}`));
        }
        // Multi-tenant on a database made in single mode: the admin role is not changed here (it asks for a backup and a written
        // confirmation): tenancy:to-multi does it while it moves the data, tenancy:repair-roles when the database is already multi-tenant
        const adminProblems = mode === "multi" && !roles.created.has(config.ROLES.ADMIN_ROLE) ? await adminRoleProblems(dataSource.manager, mode) : [];
        if (adminProblems.length > 0) {
            console.warn(`Multi-tenant: ${adminProblems.join("; ")}. Run npm run tenancy:repair-roles (npm run tenancy:repair-roles:prod after the build): it gives the admin role its multi-tenant shape after a backup and a written confirmation. A database that is still single-tenant uses npm run tenancy:to-multi instead.`);
        }
        return { rolesCreated: [...roles.created], permissionsCreated: [...permissions.created], grantsAdded };
    });
}

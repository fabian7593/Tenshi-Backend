import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { isSuperAdminRole, getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isolatedNamespace } from "tenshi/cache/CacheFactory";
import { ICacheStore } from "tenshi/cache/ICacheStore";
import { isMultiTenant, tenancyMode } from "tenshi/tenancy/Tenancy";
import { PermissionArea, PermissionScope, ROLE_LEVELS, SystemRoleKey, isUiKey, screenNameOf } from "tenshi/rbac/PermissionCatalog";

/*
    The permissions of the roles, kept in memory (RBAC).

        const decision = await getPermissionService().check(jwt.role, "payment.update");
        if (!decision.allowed) -> 403;   decision.scope = "own" | "all"

    The roles come from the tables roles, permissions and role_permissions. They are kept in a cache
    namespace (tenshi/cache) with its own memory in the process, because the snapshot holds
    Maps and is read on every request. The namespace follows the version stamp "permissions"
    (tenshi/cache/VersionStamps.ts): a process compares it at most every ROLES.CACHE_CHECK_SECONDS and
    empties the snapshot when another process moved it; the process that made a change empties its
    own at once (invalidate()).

    The super admin (SERVER.SUPER_ADMIN_ROLE, the system role super_admin) has every permission,
    always: it can never lose one.

    Multi-tenant: the roles of a request come from rolesOf(); today it is the role of
    the JWT. The roles of an organization will be added there.
*/

/** A role as the checks see it. */
export interface RoleInfo {
    id: number | null;
    code: string;
    name: string;
    description: string | null;
    level: number;
    systemKey: SystemRoleKey | null;
    isPublic: boolean;
    isDefault: boolean;
    /** An organization may give it to its members (roles.is_org_assignable) */
    isOrgAssignable?: boolean;
    /** permission key -> scope */
    permissions: ReadonlyMap<string, PermissionScope>;
}

/** A permission of the catalog as the API lists it. */
export interface PermissionInfo {
    key: string;
    module: string;
    description: string | null;
    scoped: boolean;
    /** Where it reaches (multi-tenant): "platform" or "organization" */
    scope?: PermissionArea;
}

/** The answer of a check. */
export interface PermissionDecision {
    allowed: boolean;
    /** "own" = only the rows of the user; null when not allowed */
    scope: PermissionScope | null;
}

interface Snapshot {
    roles: Map<string, RoleInfo>;
    catalog: PermissionInfo[];
}

const DENIED: PermissionDecision = Object.freeze({ allowed: false, scope: null });
const EVERYTHING: PermissionDecision = Object.freeze({ allowed: true, scope: "all" as PermissionScope });

/**
 * The level of a system role (null for the others). In multi-tenant mode the admin is the administrator of an
 * organization and sits below its owner (60 < 70), so an owner can give the role; in single mode it is 80.
 */
export function systemRoleLevel(systemKey: SystemRoleKey | null, mode: "single" | "multi" = tenancyMode()): number | null {
    if (systemKey === "super_admin") return ROLE_LEVELS.SUPER_ADMIN;
    if (systemKey === "admin") return mode === "multi" ? ROLE_LEVELS.ORGANIZATION_ADMIN : ROLE_LEVELS.ADMIN;
    if (systemKey === "client") return ROLE_LEVELS.CLIENT;
    if (systemKey === "owner") return ROLE_LEVELS.ORGANIZATION_OWNER;
    return null;
}

/**
 * Which system role a code is in this configuration (super admin, ROLES.ADMIN_ROLE, ROLES.CLIENT_ROLE,
 * and in multi-tenant mode TENANCY.OWNER_ROLE).
 */
export function systemKeyOfCode(code: string, config: AppConfig = ConfigManager.getInstance().getConfig()): SystemRoleKey | null {
    if (code === (getSuperAdminRole() ?? "super_admin")) return "super_admin";
    if (code === config.ROLES.ADMIN_ROLE) return "admin";
    if (code === config.ROLES.CLIENT_ROLE) return "client";
    if (isMultiTenant() && code === config.TENANCY?.OWNER_ROLE) return "owner";
    return null;
}

/** The roles of the database (three small queries; only when the stamp moved). */
async function databaseSnapshot(): Promise<Snapshot> {
    const dataSource = await Database.getInstance();
    const roleRows = await dataSource.query(
        "SELECT id, code, name, description, level, system_key, is_public, is_default, is_org_assignable FROM roles WHERE is_deleted = 0");
    const grantRows = await dataSource.query(
        "SELECT rp.role_id, p.code, rp.scope FROM role_permissions rp " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.is_deleted = 0");
    const permissionRows = await dataSource.query(
        "SELECT code, module, description, is_scoped, scope FROM permissions WHERE is_deleted = 0 ORDER BY code");

    const grantsByRole = new Map<number, Map<string, PermissionScope>>();
    for (const row of grantRows) {
        const roleId = Number(row.role_id);
        if (!grantsByRole.has(roleId)) grantsByRole.set(roleId, new Map());
        grantsByRole.get(roleId)!.set(String(row.code), row.scope === "own" ? "own" : "all");
    }
    const roles = new Map<string, RoleInfo>();
    for (const row of roleRows) {
        const id = Number(row.id);
        roles.set(String(row.code), {
            id,
            code: String(row.code),
            name: String(row.name),
            description: row.description ?? null,
            level: Number(row.level) || 0,
            systemKey: (row.system_key ?? null) as SystemRoleKey | null,
            isPublic: Number(row.is_public) === 1,
            isDefault: Number(row.is_default) === 1,
            isOrgAssignable: Number(row.is_org_assignable) === 1,
            permissions: grantsByRole.get(id) ?? new Map(),
        });
    }
    const catalog = permissionRows.map((row: any) => ({
        key: String(row.code), module: String(row.module), description: row.description ?? null, scoped: Number(row.is_scoped) === 1,
        scope: (row.scope === "organization" ? "organization" : "platform") as PermissionArea,
    }));
    return { roles, catalog };
}

export class PermissionService {

    /**
     * @param cache where the snapshot lives. The default is a namespace with its own memory that
     *              follows the stamp "permissions" (a second PermissionService stands for another
     *              process of the cluster in the tests).
     */
    constructor(private readonly cache: ICacheStore = isolatedNamespace("permissions", {
        stamp: "permissions",
        checkSeconds: () => ConfigManager.getInstance().getConfig().ROLES.CACHE_CHECK_SECONDS,
    })) {}

    /** The roles and permissions in use (loaded again only when they changed). Never expires: the stamp decides. */
    private current(): Promise<Snapshot> {
        return this.cache.wrap("snapshot", 0, databaseSnapshot);
    }

    /** Forgets what was loaded: the next check reads the roles again (call it after a change). */
    invalidate(): Promise<void> {
        return this.cache.invalidateLocal();
    }

    /**
     * The role codes of the user of a request (its effective role). Single mode: the role of the
     * token. Multi-tenant: with an active organization, the role of its membership there (claim
     * org_role); the platform super admin keeps its own role in every organization; without an
     * organization, the role of the platform.
     */
    rolesOf(jwt: { role?: string | null; platform_role?: string | null; org?: string | null; org_role?: string | null } | null | undefined): string[] {
        const platform = typeof jwt?.platform_role === "string" && jwt.platform_role !== "" ? jwt.platform_role : jwt?.role;
        if (typeof platform !== "string" || platform === "") return [];
        if (!isMultiTenant() || isSuperAdminRole(platform)) return [platform];
        const inOrganization = typeof jwt?.org === "string" && jwt.org !== "" && typeof jwt.org_role === "string" && jwt.org_role !== "";
        return [inOrganization ? jwt!.org_role as string : platform];
    }

    /** Whether [code] is the super admin (the code of SERVER.SUPER_ADMIN_ROLE or the system role super_admin). */
    async isSuperAdmin(code: string | null | undefined): Promise<boolean> {
        if (typeof code !== "string" || code === "") return false;
        if (isSuperAdminRole(code)) return true;
        return (await this.current()).roles.get(code)?.systemKey === "super_admin";
    }

    /** Whether the role [code] has the permission [key], and with which scope. */
    async check(code: string | null | undefined, key: string): Promise<PermissionDecision> {
        if (typeof code !== "string" || code === "") return DENIED;
        if (await this.isSuperAdmin(code)) return EVERYTHING;
        const scope = (await this.current()).roles.get(code)?.permissions.get(key);
        return scope ? { allowed: true, scope } : DENIED;
    }

    /** The role [code], or null when it does not exist (or was deleted). */
    async roleOf(code: string | null | undefined): Promise<RoleInfo | null> {
        if (typeof code !== "string" || code === "") return null;
        return (await this.current()).roles.get(code) ?? null;
    }

    /** The level of the role [code]: the super admin 100, an unknown role 0. */
    async levelOf(code: string | null | undefined): Promise<number> {
        if (await this.isSuperAdmin(code)) return ROLE_LEVELS.SUPER_ADMIN;
        return (await this.roleOf(code))?.level ?? 0;
    }

    /** Every permission of the role [code] (the super admin: the whole catalog), sorted by key. */
    async permissionsOf(code: string | null | undefined): Promise<Array<{ key: string; scope: PermissionScope }>> {
        const snapshot = await this.current();
        if (await this.isSuperAdmin(code)) {
            return snapshot.catalog.map(permission => ({ key: permission.key, scope: "all" as PermissionScope }));
        }
        const role = typeof code === "string" ? snapshot.roles.get(code) : undefined;
        return [...(role?.permissions ?? new Map<string, PermissionScope>()).entries()]
            .map(([key, scope]) => ({ key, scope }))
            .sort((a, b) => a.key.localeCompare(b.key));
    }

    /** The screens of the role [code] with the names of 1.x (the "ui.*" keys, for the answer of the login). */
    async screensOf(code: string | null | undefined): Promise<string[]> {
        return (await this.permissionsOf(code)).filter(permission => isUiKey(permission.key)).map(permission => screenNameOf(permission.key));
    }

    /** Every role, the highest level first. */
    async roles(): Promise<RoleInfo[]> {
        return [...(await this.current()).roles.values()].sort((a, b) => b.level - a.level || a.code.localeCompare(b.code));
    }

    /** The catalog of permissions, sorted by key. */
    async catalog(): Promise<PermissionInfo[]> {
        return [...(await this.current()).catalog];
    }

    /** The role of a new account that does not choose one: the default role, else the client role. */
    async defaultRole(): Promise<RoleInfo | null> {
        const roles = [...(await this.current()).roles.values()];
        return roles.find(role => role.isDefault) ?? roles.find(role => role.systemKey === "client") ?? null;
    }
}

let instance: PermissionService | null = null;

/** The permissions of this process. */
export function getPermissionService(): PermissionService {
    if (instance === null) {
        instance = new PermissionService();
    }
    return instance;
}

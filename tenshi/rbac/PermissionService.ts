import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { isSuperAdminRole, getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { readerInCourse } from "tenshi/persistance/TransactionScope";
import { isolatedNamespace } from "tenshi/cache/CacheFactory";
import { refreshStamps, stampOf, stampsAgeMs } from "tenshi/cache/VersionStamps";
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
    /** The texts of the row. What a person reads is roleTextIn(role, language) (tenshi/rbac/RoleTexts.ts) */
    name: string;
    description: string | null;
    /** The texts of Tenshi the role shows (roles.texts_key); null or undefined: the ones of the row, somebody wrote them */
    textsKey?: SystemRoleKey | null;
    level: number;
    systemKey: SystemRoleKey | null;
    isPublic: boolean;
    isDefault: boolean;
    /** An organization may give it to its members (roles.is_org_assignable) */
    isOrgAssignable?: boolean;
    /** Global template: a company may copy and edit it (roles.org_editable) */
    orgEditable?: boolean;
    /** The company this role belongs to (a copy of a template, or an own role); null/undefined: a global role */
    organizationId?: string | null;
    /** The template a company's copy comes from (its code is the same); null for a template and for an own role */
    basedOn?: string | null;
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
/**
 * What a permission needs to be of any use, held by whoever has it: nobody can change or give roles (creating an account gives one) without seeing them. It is worked
 * out when the permission is checked, never written in the role.
 */
const COMES_WITH: Readonly<Record<string, readonly string[]>> = Object.freeze({ "role.get_all": ["role.manage", "role.assign", "user.create"] });

/** The permissions of a role plus the ones that come with them. */
function withWhatComes(permissions: ReadonlyMap<string, PermissionScope>): ReadonlyMap<string, PermissionScope> {
    const missing = Object.entries(COMES_WITH).filter(([key, holders]) => !permissions.has(key) && holders.some(holder => permissions.has(holder)));
    return missing.length === 0 ? permissions : new Map([...permissions, ...missing.map(([key]) => [key, "all"] as [string, PermissionScope])]);
}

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
    const reader = readerInCourse(await Database.getInstance());
    const roleRows = await reader.query(
        "SELECT id, code, name, description, texts_key, level, system_key, is_public, is_default, is_org_assignable, org_editable FROM roles WHERE is_deleted = 0 AND organization_id IS NULL");
    const grantRows = await reader.query(
        "SELECT rp.role_id, p.code, rp.scope FROM role_permissions rp " +
        "INNER JOIN roles r ON r.id = rp.role_id AND r.organization_id IS NULL " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.is_deleted = 0");
    const permissionRows = await reader.query(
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
            textsKey: row.texts_key ?? null,
            level: Number(row.level) || 0,
            systemKey: (row.system_key ?? null) as SystemRoleKey | null,
            isPublic: Number(row.is_public) === 1,
            isDefault: Number(row.is_default) === 1,
            isOrgAssignable: Number(row.is_org_assignable) === 1,
            orgEditable: Number(row.org_editable) === 1,
            organizationId: null,
            basedOn: null,
            permissions: grantsByRole.get(id) ?? new Map(),
        });
    }
    const catalog = permissionRows.map((row: any) => ({
        key: String(row.code), module: String(row.module), description: row.description ?? null, scoped: Number(row.is_scoped) === 1,
        scope: (row.scope === "organization" ? "organization" : "platform") as PermissionArea,
    }));
    return { roles, catalog };
}

/** The roles of one company (its copies of the templates and its own roles), by code. */
async function organizationSnapshot(organizationId: string): Promise<Map<string, RoleInfo>> {
    const reader = readerInCourse(await Database.getInstance());
    const roleRows = await reader.query(
        "SELECT id, code, name, description, texts_key, level, system_key, is_public, is_default, is_org_assignable, org_editable, based_on FROM roles WHERE is_deleted = 0 AND organization_id = ?",
        [organizationId]);
    const grantRows = roleRows.length === 0 ? [] : await reader.query(
        "SELECT rp.role_id, p.code, rp.scope FROM role_permissions rp " +
        "INNER JOIN roles r ON r.id = rp.role_id AND r.organization_id = ? AND r.is_deleted = 0 " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.is_deleted = 0", [organizationId]);
    const grantsByRole = new Map<number, Map<string, PermissionScope>>();
    for (const row of grantRows) {
        const roleId = Number(row.role_id);
        if (!grantsByRole.has(roleId)) grantsByRole.set(roleId, new Map());
        grantsByRole.get(roleId)!.set(String(row.code), row.scope === "own" ? "own" : "all");
    }
    const roles = new Map<string, RoleInfo>();
    for (const row of roleRows) {
        roles.set(String(row.code), {
            id: Number(row.id), code: String(row.code), name: String(row.name), description: row.description ?? null, textsKey: row.texts_key ?? null,
            level: Number(row.level) || 0, systemKey: null, isPublic: false, isDefault: false,
            isOrgAssignable: Number(row.is_org_assignable) === 1, orgEditable: false, organizationId, basedOn: row.based_on ?? null,
            permissions: grantsByRole.get(Number(row.id)) ?? new Map(),
        });
    }
    return roles;
}

/** How many companies keep their roles in memory (the least recently used one leaves first). */
const ORGANIZATION_CACHE_MAX = 500;

interface OrganizationEntry { roles: Map<string, RoleInfo>; version: number; globalVersion: number; checkedAt: number }

export class PermissionService {

    /** The roles of the companies read lately: each follows the stamp "roles:<id>" (and "permissions"), checked like the snapshot. */
    private readonly organizations = new Map<string, OrganizationEntry>();

    /**
     * @param cache where the snapshot lives. The default is a namespace with its own memory that
     *              follows the stamp "permissions" (a second PermissionService stands for another
     *              process of the cluster in the tests).
     */
    constructor(private readonly cache: ICacheStore = isolatedNamespace("permissions", {
        stamp: "permissions",
        checkSeconds: () => ConfigManager.getInstance().getConfig().ROLES.CACHE_CHECK_SECONDS,
    })) {}

    /**
     * The roles of the company [organizationId], kept per company with the stamp "roles:<id>": a change in one company moves
     * only its stamp, so the other companies keep their memory. At most every ROLES.CACHE_CHECK_SECONDS it compares the stamp.
     */
    private async companyRoles(organizationId: string): Promise<Map<string, RoleInfo>> {
        const entry = this.organizations.get(organizationId);
        const every = ConfigManager.getInstance().getConfig().ROLES.CACHE_CHECK_SECONDS * 1000;
        const now = Date.now();
        if (entry && now - entry.checkedAt < every) return entry.roles;
        if (entry) {
            if (stampsAgeMs() >= every) await refreshStamps();
            if (stampOf(`roles:${organizationId}`) === entry.version && stampOf("permissions") === entry.globalVersion) {
                entry.checkedAt = now;
                this.organizations.delete(organizationId);
                this.organizations.set(organizationId, entry);
                return entry.roles;
            }
        } else if (stampsAgeMs() >= every) {
            await refreshStamps();
        }
        // The versions are read BEFORE the rows: a change that lands in between is seen at the next comparison
        const version = stampOf(`roles:${organizationId}`);
        const globalVersion = stampOf("permissions");
        const roles = await organizationSnapshot(organizationId);
        this.organizations.delete(organizationId);
        this.organizations.set(organizationId, { roles, version, globalVersion, checkedAt: now });
        while (this.organizations.size > ORGANIZATION_CACHE_MAX) {
            this.organizations.delete(this.organizations.keys().next().value as string);
        }
        return roles;
    }

    /** The roles the company [organizationId] has of its own (copies of templates and own roles), sorted by level then code. */
    async organizationRoles(organizationId: string): Promise<RoleInfo[]> {
        return [...(await this.companyRoles(organizationId)).values()].sort((a, b) => b.level - a.level || a.code.localeCompare(b.code));
    }

    /** Forgets the roles of the company [organizationId] (or of every company): the next check reads them again. */
    invalidateOrganization(organizationId: string | null = null): void {
        if (organizationId === null) this.organizations.clear();
        else this.organizations.delete(organizationId);
    }

    /**
     * The role [code] as it works in the company [organizationId] (roles per company):
     *  - TENANCY.ORG_CUSTOM_ROLES on: the company's own version when it has one (a copy of the template with the same code, or a
     *    role of its own), else the global role;
     *  - off: the global role (the template); a role of the company's own falls back to the template it came from, or to
     *    TENANCY.MEMBER_ROLE. Nothing is deleted: turning the switch on again brings the company's roles back.
     * Without a company (single mode, or no organization chosen) it is the global role.
     */
    async effectiveRole(code: string | null | undefined, organizationId?: string | null): Promise<RoleInfo | null> {
        if (typeof code !== "string" || code === "") return null;
        const global = (await this.current()).roles.get(code) ?? null;
        if (typeof organizationId !== "string" || organizationId === "" || !isMultiTenant()) return global;
        const tenancy = ConfigManager.getInstance().getConfig().TENANCY;
        // Switch off and a template with this code exists: the template, without reading the company at all
        if (!tenancy.ORG_CUSTOM_ROLES && global !== null) return global;
        const own = (await this.companyRoles(organizationId)).get(code);
        if (own === undefined) return global;
        if (tenancy.ORG_CUSTOM_ROLES) return own;
        const snapshot = (await this.current()).roles;
        return (own.basedOn !== null && own.basedOn !== undefined ? snapshot.get(own.basedOn) : undefined) ?? snapshot.get(tenancy.MEMBER_ROLE) ?? null;
    }

    /** The roles and permissions in use (loaded again only when they changed). Never expires: the stamp decides. */
    private current(): Promise<Snapshot> {
        return this.cache.wrap("snapshot", 0, databaseSnapshot);
    }

    /** Forgets what was loaded: the next check reads the roles again (call it after a change). */
    invalidate(): Promise<void> {
        this.organizations.clear();
        return this.cache.invalidateLocal();
    }

    /**
     * The role codes of the user of a request (its effective role). Single mode: the role of the
     * token. Multi-tenant: with an active organization, the role of its membership there (claim
     * org_role); the platform super admin keeps its own role in every organization (on a support visit it has the role of the owner
     * there instead); without an organization, the role of the platform.
     */
    rolesOf(jwt: { role?: string | null; platform_role?: string | null; org?: string | null; org_role?: string | null; sup?: unknown } | null | undefined): string[] {
        const platform = typeof jwt?.platform_role === "string" && jwt.platform_role !== "" ? jwt.platform_role : jwt?.role;
        if (typeof platform !== "string" || platform === "") return [];
        // A support visit of the super admin has the role of the owner of the company, not the power of the super admin
        const onSupportVisit = typeof jwt?.sup === "object" && jwt.sup !== null;
        if (!isMultiTenant() || (isSuperAdminRole(platform) && !onSupportVisit)) return [platform];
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
    async check(code: string | null | undefined, key: string, organizationId: string | null = null): Promise<PermissionDecision> {
        if (typeof code !== "string" || code === "") return DENIED;
        if (await this.isSuperAdmin(code)) return EVERYTHING;
        const role = await this.effectiveRole(code, organizationId);
        const scope = role === null ? undefined : withWhatComes(role.permissions).get(key);
        return scope ? { allowed: true, scope } : DENIED;
    }

    /**
     * Multi-tenant: whether [code] holds [key] as a role of a company (any role inside one, or the client, the admin or the owner) while the
     * permission reaches the whole platform (scope "platform"). The rows behind it belong to people of every company, so a route that
     * knows who owns its rows gives such a role only its own (GenericValidation).
     */
    async isPlatformPermissionOfCompanyRole(code: string | null | undefined, key: string, organizationId: string | null = null): Promise<boolean> {
        if (!isMultiTenant() || await this.isSuperAdmin(code)) return false;
        const systemKey = (await this.roleOf(code, organizationId))?.systemKey ?? null;
        if (organizationId === null && systemKey !== "client" && systemKey !== "admin" && systemKey !== "owner") return false;
        return (await this.current()).catalog.find(permission => permission.key === key)?.scope !== "organization";
    }

    /** The role [code], or null when it does not exist (or was deleted). */
    async roleOf(code: string | null | undefined, organizationId: string | null = null): Promise<RoleInfo | null> {
        if (typeof code !== "string" || code === "") return null;
        return this.effectiveRole(code, organizationId);
    }

    /** The level of the role [code]: the super admin 100, an unknown role 0. */
    async levelOf(code: string | null | undefined, organizationId: string | null = null): Promise<number> {
        if (await this.isSuperAdmin(code)) return ROLE_LEVELS.SUPER_ADMIN;
        return (await this.roleOf(code, organizationId))?.level ?? 0;
    }

    /** Every permission of the role [code] (the super admin: the whole catalog), sorted by key. */
    async permissionsOf(code: string | null | undefined, organizationId: string | null = null): Promise<Array<{ key: string; scope: PermissionScope }>> {
        if (await this.isSuperAdmin(code)) {
            return (await this.current()).catalog.map(permission => ({ key: permission.key, scope: "all" as PermissionScope }));
        }
        const role = await this.effectiveRole(code, organizationId);
        return [...withWhatComes(role?.permissions ?? new Map<string, PermissionScope>()).entries()]
            .map(([key, scope]) => ({ key, scope }))
            .sort((a, b) => a.key.localeCompare(b.key));
    }

    /** The screens of the role [code] with the names of 1.x (the "ui.*" keys, for the answer of the login). */
    async screensOf(code: string | null | undefined, organizationId: string | null = null): Promise<string[]> {
        return (await this.permissionsOf(code, organizationId)).filter(permission => isUiKey(permission.key)).map(permission => screenNameOf(permission.key));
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

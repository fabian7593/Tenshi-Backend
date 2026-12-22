import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { getSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { PermissionInfo, PermissionService, RoleInfo, getPermissionService } from "tenshi/rbac/PermissionService";
import { PermissionScope } from "tenshi/rbac/PermissionCatalog";
import { ConstMessagesJson } from "tenshi/consts/Const";
import { getMessage } from "tenshi/utils/jsonUtils";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    The rules of the roles with levels (RBAC). They throw RoleRuleError; the controllers
    answer it with 403 (a rule of the levels), 409 (the last super admin, a role in use) or 400.

      1. Nobody manages a role, or a user whose role is, of their level or higher. The super admin
         is the only exception: it manages everything (other super admins too).
      2. Nobody gives a permission they do not have (anti-escalation), nor a wider scope ("all"
         when they only have "own"). Giving a role is giving its permissions: the same rule.
      3. Nobody changes their own role (an admin cannot raise itself), and only a super admin gives
         the role super_admin.
      4. There is always at least one active user with the super admin role: the last one cannot
         lose the role, be suspended, closed or deleted. The check locks the rows of the super
         admins (index of users.role_code), so two changes at the same time are done one after
         the other and never leave zero.
      5. Multi-tenant: an organization always keeps an active owner (the same pattern as 4,
         per organization). Inside an organization the rules 1 to 3 use the effective role of the
         actor there (actorOf), so nobody gives a role of their level or higher in it.
*/

export type RoleRuleCode =
    | "forbidden_level" | "self_change" | "permission_not_held" | "scope_not_held" | "scope_not_supported"
    | "system_role" | "last_super_admin" | "role_in_use" | "unknown_role" | "unknown_permission"
    | "code_taken" | "invalid" | "not_found"
    // An organization would stay without an active owner; a role an organization cannot give
    | "last_owner" | "not_assignable"
    // Roles per company: a platform permission given to a company's role; a template a company may not edit
    | "platform_permission" | "not_editable"
    // Multi-tenant: a role made for the people of a company, given to an account of the platform (it would open nothing)
    | "company_role";

/** A rule of the roles that refuses the change. The message is safe to show. */
export class RoleRuleError extends RuleError<RoleRuleCode> {}

/** Who does the change, as the rules see it. */
export interface RoleActor {
    userId: string;
    roleCode: string;
    level: number;
    isSuperAdmin: boolean;
    /** The company the actor acts in (multi-tenant): its role is the company's version of it (roles per company) */
    organizationId?: string | null;
}

/**
 * The actor of a request (its JWT), with its effective role (rolesOf): in an organization of a
 * multi-tenant app, the role of its membership there (the platform super admin keeps its own).
 */
export async function actorOf(jwt: { id: string | number; role?: string | null; platform_role?: string | null; org?: string | null; org_role?: string | null },
                              service: PermissionService = getPermissionService()): Promise<RoleActor> {
    const roleCode = service.rolesOf(jwt)[0] ?? "";
    const organizationId = isMultiTenant() && typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
    return {
        userId: String(jwt.id),
        roleCode,
        level: await service.levelOf(roleCode, organizationId),
        isSuperAdmin: await service.isSuperAdmin(roleCode),
        organizationId,
    };
}

/** Whether [actor] may manage a role of [level], or a user whose role has [level] (rule 1). */
export function canManageLevel(actor: RoleActor, level: number): boolean {
    return actor.isSuperAdmin || level < actor.level;
}

/** Rule 1, or RoleRuleError("forbidden_level"). */
export function assertCanManageLevel(actor: RoleActor, level: number, what: "role" | "user" = "role"): void {
    if (!canManageLevel(actor, level)) {
        throw new RoleRuleError("forbidden_level", what === "role"
            ? "You can only manage roles of a level lower than yours"
            : "You can only manage users whose role has a level lower than yours");
    }
}

/**
 * Multi-tenant: whether [role] is only for the people INSIDE a company (its admin, its owner). On the platform it opens nothing, so
 * nobody gives it to an account there: it is given in the company, with an invitation or in its members.
 */
export function isCompanyRole(role: Pick<RoleInfo, "systemKey">): boolean {
    return isMultiTenant() && (role.systemKey === "admin" || role.systemKey === "owner");
}

/** Refuses (RoleRuleError "company_role") to give to an account of the platform a role that opens nothing there. */
export function assertOpensThePlatform(role: RoleInfo): void {
    if (isCompanyRole(role)) {
        throw new RoleRuleError("company_role", getMessage(ConstMessagesJson.ROLE_ONLY_INSIDE_A_COMPANY));
    }
}

/**
 * Whether [actor] may give [role] to an account of the platform, with the same rules that refuse it (the level, the permissions it
 * holds, a role of a company): a screen offers only these.
 */
export function canGiveOnPlatform(actor: RoleActor, role: RoleInfo, held: ReadonlyMap<string, PermissionScope>): boolean {
    if (isCompanyRole(role) || !canManageLevel(actor, role.level)) return false;
    try {
        assertHoldsPermissionsOf(actor, role, held);
        return true;
    } catch {
        return false;
    }
}

/**
 * Rules 1, 2 and 3 for giving [role] to the user [targetUserId] (whose role has [targetLevel] now).
 * [held] are the permissions of the effective role of the actor (permissionsHeldBy): giving a role
 * is giving its permissions, so the role cannot have one the actor lacks.
 */
export function assertCanAssignRole(actor: RoleActor, targetUserId: string, targetLevel: number, role: RoleInfo,
                                    held: ReadonlyMap<string, PermissionScope> = new Map()): void {
    if (String(targetUserId) === actor.userId) {
        throw new RoleRuleError("self_change", "Nobody can change their own role");
    }
    assertCanManageLevel(actor, targetLevel, "user");
    if (!actor.isSuperAdmin && (role.systemKey === "super_admin" || role.level >= actor.level)) {
        throw new RoleRuleError("forbidden_level", "You can only give roles of a level lower than yours");
    }
    assertHoldsPermissionsOf(actor, role, held);
}

/** The permissions of the effective role of [actor]: key -> scope (the super admin: the whole catalog). */
export async function permissionsHeldBy(actor: RoleActor, service: PermissionService = getPermissionService()): Promise<Map<string, PermissionScope>> {
    return new Map((await service.permissionsOf(actor.roleCode, actor.organizationId ?? null)).map(permission => [permission.key, permission.scope]));
}

/**
 * Rule 2 for a whole role: [role] has no permission that [actor] lacks ([held]), nor one with
 * a wider scope ("all" when the actor has it only for its own rows). The super admin has everything.
 * The default role of new accounts is the exception: anybody gets it by signing up, so giving it opens nothing new and
 * whoever may create accounts or give roles gives it (its level must still be below theirs: rule 1).
 */
export function assertHoldsPermissionsOf(actor: RoleActor, role: RoleInfo, held: ReadonlyMap<string, PermissionScope>): void {
    if (actor.isSuperAdmin || role.isDefault === true) return;
    for (const [key, scope] of role.permissions) {
        const mine = held.get(key);
        if (mine === undefined) {
            throw new RoleRuleError("permission_not_held", `You cannot give the role "${role.code}": it has the permission "${key}", which you do not have`);
        }
        if (mine === "own" && scope === "all") {
            throw new RoleRuleError("scope_not_held", `You cannot give the role "${role.code}": it has "${key}" for every row, and you only for your own`);
        }
    }
}

/**
 * Multi-tenant: inside an organization only the roles marked is_org_assignable can be given
 * (to a member or in an invitation); a role of the platform never. The platform super admin gives any.
 */
export function assertCanGiveInOrganization(actor: RoleActor, role: RoleInfo): void {
    if (!actor.isSuperAdmin && role.isOrgAssignable !== true) {
        throw new RoleRuleError("not_assignable", getMessage(ConstMessagesJson.ROLE_NOT_ORG_ASSIGNABLE));
    }
}

/** One permission to give, with its scope. */
export interface PermissionGrant {
    key: string;
    scope: PermissionScope;
}

/**
 * Rule 2 for the permissions [grants] that [actor] gives: every key must exist in [catalog], "own"
 * only for the permissions that support it, and the actor must have each one with a scope at least
 * as wide (the super admin has everything).
 */
export function assertCanGrant(actor: RoleActor, actorPermissions: ReadonlyMap<string, PermissionScope>,
                               grants: PermissionGrant[], catalog: ReadonlyArray<PermissionInfo>): void {
    const known = new Map(catalog.map(permission => [permission.key, permission]));
    for (const grant of grants) {
        const permission = known.get(grant.key);
        if (!permission) {
            throw new RoleRuleError("unknown_permission", `The permission "${grant.key.slice(0, 150)}" does not exist (see GET /permissions)`);
        }
        if (grant.scope === "own" && !permission.scoped) {
            throw new RoleRuleError("scope_not_supported", `The permission "${grant.key}" cannot be limited to the rows of the user (scope "own")`);
        }
        if (actor.isSuperAdmin) continue;
        const held = actorPermissions.get(grant.key);
        if (held === undefined) {
            throw new RoleRuleError("permission_not_held", `You cannot give the permission "${grant.key}": you do not have it`);
        }
        if (held === "own" && grant.scope === "all") {
            throw new RoleRuleError("scope_not_held", `You can give the permission "${grant.key}" only with the scope "own", the one you have`);
        }
    }
}

/** What a change does to a user, for the guard of the last super admin. */
export interface UserChangeForGuard {
    /** The new role code (undefined = the role does not change) */
    roleCode?: string | null;
    /** false = the account stops being active (suspended, closed or deleted) */
    active?: boolean;
}

/**
 * Rule 4: refuses (RoleRuleError "last_super_admin") a change that would leave no active super
 * admin. Call it INSIDE the transaction of the change ([manager]): it locks the rows of the super
 * admins until the commit.
 */
export async function assertKeepsAnActiveSuperAdmin(manager: EntityManager, userId: string | number, change: UserChangeForGuard): Promise<void> {
    // An account that stops being active may not be the last owner of an organization either
    if (change.active === false && isMultiTenant()) {
        await assertKeepsOrganizationOwners(manager, userId);
    }
    const superAdminRole = getSuperAdminRole();
    if (superAdminRole === null) return;
    const staysSuperAdmin = (change.roleCode === undefined || change.roleCode === superAdminRole) && change.active !== false;
    if (staysSuperAdmin) return;

    const rows: Array<{ id: unknown }> = await manager.query(
        "SELECT id FROM users WHERE role_code = ? AND account_status = 'active' AND is_deleted = 0 FOR UPDATE", [superAdminRole]);
    const ids = rows.map(row => String(row.id).toLowerCase());
    if (!ids.includes(String(userId).toLowerCase())) {
        // Not an active super admin: nothing to keep
        return;
    }
    if (ids.length <= 1) {
        throw new RoleRuleError("last_super_admin",
            "This is the last active super admin: give the role to another user first (there must always be one)");
    }
}

//*************************************** */
//   Organizations (multi-tenant)
//*************************************** */

/** The code of the role of the owners of an organization (TENANCY.OWNER_ROLE). */
export function ownerRoleCode(): string {
    return ConfigManager.getInstance().getConfig().TENANCY?.OWNER_ROLE ?? "org_owner";
}

/**
 * Rule 5 (multi-tenant): an organization never stays without an active member with the owner role
 * (whose account is active too). Call it INSIDE the transaction of the change to the membership of
 * [userId] in [organizationId]: like rule 4, it locks the rows of the owners until the commit, so two
 * changes at the same time are done one after the other and never leave zero.
 */
export async function assertKeepsAnActiveOwner(manager: EntityManager, organizationId: string, userId: string | number,
                                               change: UserChangeForGuard): Promise<void> {
    const ownerRole = ownerRoleCode();
    const staysOwner = (change.roleCode === undefined || change.roleCode === ownerRole) && change.active !== false;
    if (staysOwner) return;

    const rows: Array<{ user_id: unknown }> = await manager.query(
        "SELECT m.user_id FROM organization_members m " +
        "INNER JOIN users u ON u.id = m.user_id AND u.account_status = 'active' AND u.is_deleted = 0 " +
        "WHERE m.organization_id = ? AND m.role_code = ? AND m.status = 'active' AND m.is_deleted = 0 FOR UPDATE",
        [organizationId, ownerRole]);
    const ids = rows.map(row => String(row.user_id).toLowerCase());
    if (ids.includes(String(userId).toLowerCase()) && ids.length <= 1) {
        throw new RoleRuleError("last_owner",
            "This is the last active owner of the organization: give the owner role to another member first (there must always be one)");
    }
}

/** Rule 5 for an account that stops being active: it may not be the last owner of an active organization. */
export async function assertKeepsOrganizationOwners(manager: EntityManager, userId: string | number): Promise<void> {
    const owned: Array<{ organization_id: unknown }> = await manager.query(
        "SELECT m.organization_id FROM organization_members m " +
        "INNER JOIN organizations o ON o.id = m.organization_id AND o.status = 'active' AND o.is_deleted = 0 " +
        "WHERE m.user_id = ? AND m.role_code = ? AND m.status = 'active' AND m.is_deleted = 0",
        [String(userId), ownerRoleCode()]);
    for (const row of owned) {
        await assertKeepsAnActiveOwner(manager, String(row.organization_id), userId, { active: false });
    }
}

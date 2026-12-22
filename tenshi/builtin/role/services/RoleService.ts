import { EntityManager } from "typeorm";
import { Role } from "@TenshiJS/entity/Role";
import { User } from "@TenshiJS/entity/User";
import { PermissionScope } from "@TenshiJS/entity/RolePermission";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { bumpStamp } from "@TenshiJS/cache/VersionStamps";
import { closeSessionsSignedBefore, markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { PermissionService, RoleInfo, getPermissionService } from "@TenshiJS/rbac/PermissionService";
import {
    PermissionGrant, RoleActor, RoleRuleError, assertCanAssignRole, assertOpensThePlatform, canGiveOnPlatform, assertCanGrant, assertCanManageLevel, canManageLevel,
    assertKeepsAnActiveSuperAdmin, permissionsHeldBy,
} from "@TenshiJS/rbac/RoleGuard";
import { holdClientPermissions } from "@TenshiJS/rbac/RbacSeeder";
import { roleTextChange } from "@TenshiJS/rbac/RoleTexts";
import type { SystemRoleKey } from "@TenshiJS/rbac/PermissionCatalog";
import { Language } from "@TenshiJS/i18n/Languages";
import { defaultLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { getMessage } from "@TenshiJS/utils/jsonUtils";
import RoleDbRepository from "@TenshiJS/builtin/role/repositories/RoleDbRepository";
import { RoleInput } from "@TenshiJS/builtin/role/validations/RoleValidations";
import UserSessionRepository from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";

/*
    The administration of the roles: create, change and delete roles, set their
    permissions and give roles to users, with the rules of tenshi/rbac/RoleGuard.ts (levels,
    anti-escalation, the last super admin).

    Every change is one transaction that also moves the version stamp "permissions": the other
    processes of a cluster load the roles again, and this process forgets its cache at once. The
    events (role.*, user.role_changed) are published inside it, so they arrive after the commit
    (the audit writes them).
*/

const notFound = () => new RoleRuleError("not_found", "The role does not exist");

/** Only the super admin marks which roles the organizations can give (is_org_assignable). */
function assertMayMarkOrgAssignable(actor: RoleActor, input: RoleInput): void {
    if ((input.is_org_assignable !== undefined || input.org_editable !== undefined) && !actor.isSuperAdmin) {
        throw new RoleRuleError("forbidden_level", getMessage(ConstMessagesJson.ORG_ASSIGNABLE_SUPER_ADMIN_ONLY));
    }
}

export class RoleService {

    constructor(private readonly roles: RoleDbRepository = new RoleDbRepository(),
                private readonly sessions: UserSessionRepository = new UserSessionRepository(),
                private readonly permissions: PermissionService = getPermissionService()) {}

    /** The role [code] with its permissions, or RoleRuleError("not_found"). */
    async getRole(code: string): Promise<RoleInfo> {
        const role = await this.permissions.roleOf(code);
        if (role === null) throw notFound();
        return role;
    }

    /**
     * The roles [actor] may see: the ones of a level lower than its own (nobody sees the roles of its level or higher; the super admin sees
     * all). The same level rule that decides who manages a role.
     */
    async visibleRoles(actor: RoleActor): Promise<RoleInfo[]> {
        return (await this.permissions.roles()).filter(role => canManageLevel(actor, role.level));
    }

    /** The codes of [roles] that [actor] may give to an account of the platform (what a select of roles offers). */
    async givableCodes(actor: RoleActor, roles: readonly RoleInfo[]): Promise<Set<string>> {
        const held = await permissionsHeldBy(actor, this.permissions);
        return new Set(roles.filter(role => canGiveOnPlatform(actor, role, held)).map(role => role.code));
    }

    /** The role [code] for [actor]: one of its level or higher is 404, like a role that does not exist (it does not even say it is there). */
    async visibleRole(actor: RoleActor, code: string): Promise<RoleInfo> {
        const role = await this.getRole(code);
        if (!canManageLevel(actor, role.level)) throw notFound();
        return role;
    }

    /** A change of the roles was committed: this process loads them again at once. */
    private changed(): void {
        this.permissions.invalidate();
    }

    /** POST /roles: a role below the level of the actor. */
    async createRole(actor: RoleActor, input: RoleInput, context: EventContext): Promise<RoleInfo> {
        assertCanManageLevel(actor, input.level as number);
        assertMayMarkOrgAssignable(actor, input);
        if (await this.roles.findByCodeOrNull(input.code as string, true)) {
            throw new RoleRuleError("code_taken", "A role with this code already exists");
        }
        await withTransaction(async (manager) => {
            const roles = this.roles.withManager(manager);
            if (input.is_default === true) await roles.clearDefault();
            await roles.add(Object.assign(new Role(), {
                code: input.code, name: input.name, description: input.description ?? null, level: input.level,
                system_key: null, is_public: input.is_public === true, is_default: input.is_default === true,
                is_org_assignable: input.is_org_assignable === true, org_editable: input.org_editable === true,
            }));
            await bumpStamp("permissions", manager);
            await eventBus.publish("role.created", { roleCode: input.code as string, level: input.level as number, context });
        }).catch((error: any) => {
            // Two requests with the same code at once: the second one finds it taken
            if (error?.code === "ER_DUP_ENTRY") throw new RoleRuleError("code_taken", "A role with this code already exists");
            throw error;
        });
        this.changed();
        return this.getRole(input.code as string);
    }

    /**
     * The new permissions of the role admin or owner still have every permission of the client
     * role, with a scope at least as wide (they give the client role, so they must hold all of it).
     */
    private async assertKeepsClientPermissions(grants: PermissionGrant[]): Promise<void> {
        const client = (await this.permissions.roles()).find(role => role.systemKey === "client");
        const next = new Map(grants.map(grant => [grant.key, grant.scope]));
        for (const [key, scope] of client?.permissions ?? new Map<string, PermissionScope>()) {
            const kept = next.get(key);
            if (kept === undefined || (kept === "own" && scope === "all")) {
                throw new RoleRuleError("system_role", getMessage(ConstMessagesJson.ROLES_KEEP_CLIENT_PERMISSIONS));
            }
        }
    }

    /** The role row [code] that [actor] may manage (below its level), or a RoleRuleError. */
    private async manageable(actor: RoleActor, code: string): Promise<Role> {
        const role = await this.roles.findByCodeOrNull(code);
        if (role === null) throw notFound();
        assertCanManageLevel(actor, Number(role.level));
        return role;
    }

    /**
     * PUT /roles/:code: name, description, level, is_public, is_default. The super admin role keeps its level and flags. [language]: the one
     * the person read the role in (a role Tenshi ships keeps its texts by language until somebody writes another one, see RoleTexts.ts).
     */
    async updateRole(actor: RoleActor, code: string, input: RoleInput, context: EventContext, language: Language = defaultLanguage()): Promise<RoleInfo> {
        const role = await this.manageable(actor, code);
        const touchesRules = input.level !== undefined || input.is_public !== undefined || input.is_default !== undefined;
        if (role.system_key === "super_admin" && touchesRules) {
            throw new RoleRuleError("system_role", "The super admin role keeps its level: only its name and description change");
        }
        if (input.level !== undefined) assertCanManageLevel(actor, input.level);
        assertMayMarkOrgAssignable(actor, input);

        // The owner role is never editable by a company: its owners always hold everything of the organization
        if (input.org_editable === true && role.system_key === "owner") {
            throw new RoleRuleError("system_role", "The owner role cannot be edited by a company");
        }
        const texts = roleTextChange({ name: role.name, description: role.description, textsKey: role.texts_key as SystemRoleKey | null }, input, language);
        const changes: Record<string, { from: unknown; to: unknown }> = { ...texts.changes };
        const next: Record<string, unknown> = { ...texts.columns };
        for (const field of ["level", "is_public", "is_default", "is_org_assignable", "org_editable"] as const) {
            const value = input[field];
            const current = field === "level" ? role.level : Boolean(Number(role[field]));
            if (value !== undefined && value !== current) {
                changes[field] = { from: current, to: value };
                next[field] = value;
            }
        }
        if (Object.keys(next).length > 0) {
            await withTransaction(async (manager) => {
                const roles = this.roles.withManager(manager);
                if (next.is_default === true) await roles.clearDefault();
                await roles.update(role.id, next, false);
                await bumpStamp("permissions", manager);
                await eventBus.publish("role.updated", { roleCode: code, changes, context });
            });
            this.changed();
        }
        return this.getRole(code);
    }

    /** DELETE /roles/:code: never a system role, never a role that users still have. */
    async deleteRole(actor: RoleActor, code: string, context: EventContext): Promise<void> {
        const role = await this.manageable(actor, code);
        if (role.system_key !== null) {
            throw new RoleRuleError("system_role", "A system role (super_admin, admin, client) cannot be deleted");
        }
        await withTransaction(async (manager) => {
            const roles = this.roles.withManager(manager);
            if (await roles.countUsers(code) > 0) {
                throw new RoleRuleError("role_in_use", "The role still has users: give them another role first");
            }
            await roles.removeRole(role.id);
            await bumpStamp("permissions", manager);
            await eventBus.publish("role.deleted", { roleCode: code, context });
        });
        this.changed();
    }

    /**
     * PUT /roles/:code/permissions: the permissions of the role become [grants]. The actor gives only
     * permissions it has (with a scope at least as wide); it may take away any of them.
     */
    async setPermissions(actor: RoleActor, code: string, grants: PermissionGrant[], context: EventContext): Promise<RoleInfo> {
        const role = await this.manageable(actor, code);
        if (role.system_key === "super_admin") {
            throw new RoleRuleError("system_role", "The super admin role has every permission, always");
        }
        const held = new Map((await this.permissions.permissionsOf(actor.roleCode)).map(permission => [permission.key, permission.scope]));
        assertCanGrant(actor, held, grants, await this.permissions.catalog());
        if (role.system_key === "admin" || role.system_key === "owner") {
            await this.assertKeepsClientPermissions(grants);
        }

        const before = await this.roles.grantsOf(role.id);
        const after = new Map<string, PermissionScope>(grants.map(grant => [grant.key, grant.scope]));
        const added = [...after.keys()].filter(key => !before.has(key)).sort();
        const removed = [...before.keys()].filter(key => !after.has(key)).sort();
        const scoped = [...after.keys()].filter(key => before.has(key) && before.get(key) !== after.get(key)).sort();
        if (added.length + removed.length + scoped.length > 0) {
            await withTransaction(async (manager) => {
                await this.roles.withManager(manager).replaceGrants(role.id, grants);
                // The roles admin and owner keep what the client has (they give the client role)
                if (role.system_key === "client") await holdClientPermissions(manager);
                await bumpStamp("permissions", manager);
                await eventBus.publish("role.permissions_changed", { roleCode: code, added, removed, changed: scoped, context });
            });
            this.changed();
        }
        return this.getRole(code);
    }

    /**
     * Changes the role of a user inside the transaction [manager]: the guard of the last super admin,
     * the new role, every token signed until now refused and every session ended. Returns the ids of
     * the sessions that ended (call afterRoleChange() with them after the commit).
     */
    async changeUserRole(manager: EntityManager, user: User, roleCode: string, actorId: string, sessionsFrom: number, context: EventContext): Promise<string[]> {
        await assertKeepsAnActiveSuperAdmin(manager, user.id, { roleCode });
        await manager.query(
            "UPDATE users SET role_code = ?, sessions_valid_after = GREATEST(COALESCE(sessions_valid_after, 0), ?) WHERE id = ?",
            [roleCode, sessionsFrom, user.id]);
        const ended = await this.sessions.withManager(manager).endAllOf(String(user.id), "role_changed", actorId);
        await eventBus.publish("user.role_changed", { userId: String(user.id), from: user.role_code ?? null, to: roleCode, context });
        return ended;
    }

    /** After the commit of a change of role: this process refuses the old tokens at once. */
    async afterRoleChange(userId: string | number, sessionsFrom: number, endedSessions: string[]): Promise<void> {
        await closeSessionsSignedBefore(userId, sessionsFrom);
        await markSessionsEnded(endedSessions);
    }

    /** PUT /users/:id/role: the rules of the levels, never the own role, never without a super admin. */
    async assignRole(actor: RoleActor, user: User, roleCode: string, context: EventContext): Promise<User> {
        const role = await this.permissions.roleOf(roleCode);
        if (role === null) {
            throw new RoleRuleError("unknown_role", "Unknown role code: use one of the codes of GET /roles");
        }
        assertOpensThePlatform(role);
        assertCanAssignRole(actor, String(user.id), await this.permissions.levelOf(user.role_code), role, await permissionsHeldBy(actor, this.permissions));
        if (user.role_code === roleCode) return user;

        const sessionsFrom = Math.floor(Date.now() / 1000);
        const ended = await withTransaction((manager) => this.changeUserRole(manager, user, roleCode, actor.userId, sessionsFrom, context));
        await this.afterRoleChange(user.id, sessionsFrom, ended);
        return Object.assign(user, { role_code: roleCode });
    }
}

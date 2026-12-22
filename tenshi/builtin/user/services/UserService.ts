import { randomBytes } from "crypto";
import { FindManyOptions } from "typeorm";
import { User } from "@TenshiJS/entity/User";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import JWTService from "@TenshiJS/helpers/JWT";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { pickLanguage, syncLanguagePreference } from "@TenshiJS/i18n/PersonLanguage";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import IGenericService from "@TenshiJS/generics/Services/IGenericService";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { closeSessionsSignedBefore, markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { hashPassword } from "@TenshiJS/utils/encryptionUtils";
import { SessionEndReason } from "@TenshiJS/entity/UserSession";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import {
    RoleActor, actorOf, assertCanAssignRole, assertCanManageLevel, assertHoldsPermissionsOf, assertKeepsAnActiveSuperAdmin,
    assertOpensThePlatform, permissionsHeldBy,
} from "@TenshiJS/rbac/RoleGuard";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserSessionRepository from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";

/*
    The rules of the accounts (UserController only reads the request and answers). The levels of the
    roles decide who manages whom (tenshi/rbac/RoleGuard.ts): a user edits its own profile (never its
    role or status); another account only when its role is below the level of the actor (the super
    admin manages everybody); a role is given only below the own level; the last active super admin
    cannot lose the role, be suspended or be deleted.

    A refusal is a UserRuleError (USER_RULES, utils/UserErrorRules.ts) or a RoleRuleError of the guard
    (ROLE_RULES of the role module).
*/

export type UserRuleCode =
    | "invalid_token"    // the request has no JWT
    | "not_found"        // no account with that id inside the scope of the route
    | "unknown_role"     // the role of the body does not exist
    | "role_forbidden";  // the role of the body is not below the level of the actor

export class UserRuleError extends RuleError<UserRuleCode> {}

/** Where a route looks for accounts: its logical delete and its filters. */
export interface UserScope {
    logicalDelete: boolean;
    filters: FindManyOptions | null;
}

/** The generic events of the entity (entity.created / updated / deleted, the audit writes them). */
export type EntityNotifier = Pick<IGenericService, "notifyCreated" | "notifyUpdated" | "notifyDeleted">;

/**
 * Fields a user can never change on their own account with this route: the privileges (only someone of a higher level can), and the email
 * and the password, which have their own routes that ask for the current password (POST /me/email, POST /me/password).
 */
const PRIVILEGED_FIELDS = [
    "email", "password",
    "role_code", "account_status", "is_active_from_email", "fail_login_number", "is_deleted",
    "forgot_password_token", "active_register_token", "verified_at", "locked_until", "sessions_valid_after",
    "two_factor_enabled", "two_factor_type", "two_factor_secret", "two_factor_last_step", "has_password",
    "pending_email", "pending_email_token_hash", "pending_email_expires_at", "email_status", "email_status_updated_at"
];

/** Fields nobody changes through this route: 2FA has its own routes, sessions and locks their own flows. */
const NEVER_FROM_BODY = ["two_factor_enabled", "two_factor_type", "two_factor_secret", "two_factor_last_step", "sessions_valid_after",
    "pending_email", "pending_email_token_hash", "pending_email_expires_at", "email_status", "email_status_updated_at"];

/** Whether a change of [body] leaves the account active (false: suspended, closed or deleted), undefined = not touched. */
function activeAfter(body: any): boolean | undefined {
    if (body.is_deleted === true || body.is_deleted === 1) return false;
    if (typeof body.account_status === "string" && body.account_status !== "active") return false;
    return undefined;
}

/** Why the sessions of an account end after an administrator changed it (null: they stay open). */
function sessionsEndReason(before: User, after: User, passwordChangedByOther: boolean): SessionEndReason | null {
    if (before.account_status !== after.account_status && after.account_status !== "active") {
        return after.account_status === "suspended" ? "account_suspended" : "account_closed";
    }
    if (before.role_code !== after.role_code) return "role_changed";
    return passwordChangedByOther ? "password_changed" : null;
}

/** The account a PUT /user/edit changes: ?id= when it is given, else the user of the JWT. */
function targetIdOf(rawId: unknown, actor: JWTObject): number | string {
    if (typeof rawId === 'string' && rawId !== '') {
        return !isNaN(Number(rawId)) ? parseInt(rawId, 10) : rawId;
    }
    return actor.id;
}

export class UserService {

    constructor(private readonly users: UserRepository,
                private readonly notifier: EntityNotifier,
                private readonly sessions: UserSessionRepository = new UserSessionRepository()) {}

    /** The level of the role of the account [user]. */
    private levelOf(user: User): Promise<number> {
        return getPermissionService().levelOf(user.role_code);
    }

    /**
     * PUT /user/edit[?id=]. Without ?id (or with the own id) the user edits its own profile; with the
     * id of another account, the actor needs a level above the role of that account.
     *
     * A change of role closes the sessions of that user in the same transaction: the role travels in
     * the JWT, so the old tokens would keep the old permissions until they expire. The same happens when another
     * person suspends or closes the account, or changes its password: whoever was inside is out at once.
     */
    async update(reqHandler: RequestHandler, jwtData: JWTObject | null, rawTargetId: unknown, userBody: any, scope: UserScope): Promise<User> {
        if (jwtData == null) {
            throw new UserRuleError("invalid_token", "The request has no valid token");
        }
        const targetId = targetIdOf(rawTargetId, jwtData);
        const isSelf = String(targetId) === String(jwtData.id);

        for (const field of isSelf ? PRIVILEGED_FIELDS : NEVER_FROM_BODY) {
            // No privilege escalation through the body (role, status, counters, tokens, 2FA)
            delete userBody[field];
        }

        let target: User | null = null;
        if (!isSelf) {
            target = await this.users.findById(targetId, scope.logicalDelete, scope.filters);
            if (!target) {
                throw new UserRuleError("not_found", "The account does not exist");
            }
            const actor = await actorOf(jwtData);
            const targetLevel = await this.levelOf(target);
            assertCanManageLevel(actor, targetLevel, "user");
            if (userBody.role_code !== undefined && userBody.role_code !== null && userBody.role_code !== target.role_code) {
                // A role that does not exist would leave the user without any permission
                const role = await getPermissionService().roleOf(userBody.role_code);
                if (role === null) {
                    throw new UserRuleError("unknown_role", "The role does not exist");
                }
                assertOpensThePlatform(role);
                assertCanAssignRole(actor, String(target.id), targetLevel, role, await permissionsHeldBy(actor));
            }
        }

        const passwordChanged = userBody.password !== undefined && userBody.password !== null;
        if (passwordChanged) {
            userBody.password = await hashPassword(userBody.password);
            userBody.has_password = true;
        }

        // Inside the scope of the route filters, in one transaction with the guard of the last super
        // admin and the closing of the sessions when the role, the status or the password change
        const sessionsFrom = Math.floor(Date.now() / 1000);
        let endedSessions: string[] = [];
        const changed = await withTransaction(async (manager) => {
            if (target !== null) {
                await assertKeepsAnActiveSuperAdmin(manager, target.id, { roleCode: userBody.role_code, active: activeAfter(userBody) });
            }
            const result = await this.users.withManager(manager).updateWithChanges(targetId, userBody, scope.logicalDelete, scope.filters);
            const reason = result ? sessionsEndReason(result.before, result.after, passwordChanged && !isSelf) : null;
            if (result && reason !== null) {
                await this.users.withManager(manager).markSessionsValidAfter(result.after.id, sessionsFrom);
                endedSessions = await this.sessions.withManager(manager).endAllOf(String(result.after.id), reason, String(jwtData.id));
            }
            return result;
        });
        if (changed === null || changed.after === null || changed.after === undefined) {
            throw new UserRuleError("not_found", "The account does not exist");
        }
        const user: User = changed.after;
        // One language per account: a stored preference follows the account an admin edited
        if (userBody.language !== undefined && changed.before.language !== user.language) await syncLanguagePreference(String(user.id), user.language);

        // After the commit: the events (the audit writes them) and the sessions cache of this process
        const context = eventContextOf(reqHandler.getResponse());
        await this.notifier.notifyUpdated?.(reqHandler, user.id, changed.before, user);
        if (sessionsEndReason(changed.before, user, passwordChanged && !isSelf) !== null) {
            await closeSessionsSignedBefore(user.id, sessionsFrom);
            await markSessionsEnded(endedSessions);
        }
        if (changed.before.role_code !== user.role_code) {
            await eventBus.publish("user.role_changed", { userId: String(user.id), from: changed.before.role_code ?? null, to: user.role_code, context });
        }
        if (passwordChanged) {
            await eventBus.publish("user.password_changed", { userId: String(user.id), via: "profile", context });
        }
        await this.noticeAccess(changed.before, user, passwordChanged);
        return user;
    }

    /**
     * POST /user/add: the new account gets a role below the level of the actor (the super admin: any). Without a password nobody knows
     * one: the person chooses it with the link of the email (a password that no one ever saw is stored until then).
     */
    async create(reqHandler: RequestHandler, jwtData: JWTObject, userBody: any): Promise<User> {
        const role = await getPermissionService().roleOf(userBody.role_code);
        if (role === null) {
            throw new UserRuleError("unknown_role", "The role does not exist");
        }
        const actor: RoleActor = await actorOf(jwtData);
        if (!actor.isSuperAdmin && (role.systemKey === "super_admin" || role.level >= actor.level)) {
            throw new UserRuleError("role_forbidden", "The role is not below the level of the actor");
        }
        assertOpensThePlatform(role);
        // Giving a role is giving its permissions (none the actor lacks)
        assertHoldsPermissionsOf(actor, role, await permissionsHeldBy(actor));
        const withPassword = typeof userBody.password === "string" && userBody.password !== "";
        userBody.password = await hashPassword(withPassword ? userBody.password : randomBytes(48).toString("base64url"));
        userBody.has_password = withPassword;
        userBody.language = pickLanguage(userBody.language);
        const user: User = await this.users.add(userBody);
        await this.notifier.notifyCreated?.(reqHandler, user);
        await this.noticeCreatedByAdmin(user);
        return user;
    }

    /**
     * 3.1.27: an admin changed how the person signs in: they are told at the address they had, the one that is surely theirs. Security
     * emails, so they do not depend on the preferences of the person.
     */
    private async noticeAccess(before: User, after: User, passwordChanged: boolean): Promise<void> {
        const receiver = { email: before.email, language: after.language, first_name: after.first_name, last_name: after.last_name };
        if (before.email !== after.email) await sendAccountEmail(receiver, ConstTemplate.EMAIL_CHANGED_EMAIL, { newEmail: after.email });
        if (passwordChanged) await sendAccountEmail(receiver, ConstTemplate.PASSWORD_CHANGED_EMAIL);
    }

    /**
     * Tells the owner of an account an admin created that it exists, with the link of the reset password page to
     * choose a password of its own. A courtesy: a failure never undoes the account.
     */
    private async noticeCreatedByAdmin(user: User): Promise<void> {
        try {
            if (!user.email) return;
            const token = JWTService.generateFirstPasswordToken(user.email);
            // Stored so the link works once, like the one of "forgot password"
            await this.users.update(user.id, { forgot_password_token: token }, false);
            await sendAccountEmail(user, ConstTemplate.ACCOUNT_CREATED_BY_ADMIN_EMAIL, { token });
        } catch {
            // The account stays; the user can still use "forgot password"
        }
    }

    /**
     * DELETE /user/delete?id= (logical): only an account below the level of the actor (the super
     * admin: any, but never the last active super admin). Its sessions end.
     */
    async remove(reqHandler: RequestHandler, jwtData: JWTObject, id: number | string, scope: UserScope): Promise<User> {
        const target: User | null = await this.users.findById(id, scope.logicalDelete, scope.filters);
        if (!target) {
            throw new UserRuleError("not_found", "The account does not exist");
        }
        assertCanManageLevel(await actorOf(jwtData), await this.levelOf(target), "user");

        let endedSessions: string[] = [];
        const deleted = await withTransaction(async (manager) => {
            await assertKeepsAnActiveSuperAdmin(manager, target.id, { active: false });
            const removed = await this.users.withManager(manager).logicalRemove(id, scope.filters);
            endedSessions = await this.sessions.withManager(manager).endAllOf(String(target.id), "account_closed", String(jwtData.id));
            return removed;
        });
        if (deleted === null || deleted === undefined) {
            throw new UserRuleError("not_found", "The account does not exist");
        }
        await this.notifier.notifyDeleted?.(reqHandler, deleted, true);
        await closeSessionsSignedBefore(target.id, Math.floor(Date.now() / 1000) + 1);
        await markSessionsEnded(endedSessions);
        return deleted;
    }
}

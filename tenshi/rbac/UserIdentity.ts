import { EntityManager } from "typeorm";
import JWTObject from "tenshi/objects/JWTObject";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { effectiveMembershipIn } from "tenshi/tenancy/AgencyAccess";
import { requestIdentityOf } from "tenshi/tenancy/TenantClaims";
import { getPermissionService } from "tenshi/rbac/PermissionService";

/*
    The identity of a user when there is no JWT in hand: an MCP token, or the worker of a
    run of agents, acts for a user and needs what a token of that user would say, read again from the
    database every time (a role that changed, an account that was suspended or a membership that
    ended apply at once).

        const identity = await identityOfUser(userId, organizationId);    // null: the user cannot act
        const allowed = await identityCan(identity, "ai.create");
*/

/** What decides whether a user can still act. */
export interface IdentityOptions {
    /**
     * Refuse the user when it closed all its sessions (logout of every session, a password reset)
     * after this moment: an MCP token created before such a close stops working with the sessions.
     */
    notBefore?: Date | null;
    manager?: EntityManager | null;
}

/**
 * The identity of [userId] as a request would have it: its role, and in multi-tenant mode
 * [organizationId] and its role there (the effective role, see requestIdentityOf). Null when the
 * account does not exist, was deleted, is not active, closed its sessions after [notBefore], or (multi)
 * has no active membership in an active [organizationId]. In single mode the organization is ignored.
 */
export async function identityOfUser(userId: string, organizationId: string | null, options: IdentityOptions = {}): Promise<JWTObject | null> {
    const manager = options.manager ?? (await Database.getInstance()).manager;
    const rows = await manager.query(
        "SELECT id, email, user_name, role_code, account_status, is_deleted, sessions_valid_after FROM users WHERE id = ? LIMIT 1", [userId]);
    const user = rows[0];
    if (!user || Number(user.is_deleted) === 1 || user.account_status !== "active") return null;
    const closedAt = user.sessions_valid_after === null || user.sessions_valid_after === undefined ? null : Number(user.sessions_valid_after) * 1000;
    if (closedAt !== null && options.notBefore && options.notBefore.getTime() < closedAt) return null;

    const claims: JWTObject = { id: String(user.id), email: String(user.email), role: String(user.role_code) };
    if (user.user_name) claims.user_name = String(user.user_name);
    if (isMultiTenant() && organizationId) {
        // A direct membership, or (agency shape) the access of its agency to a client workspace, worked out now
        const membership = await effectiveMembershipIn(String(user.id), organizationId, manager);
        if (membership === null) return null;
        claims.org = membership.id;
        claims.org_role = membership.roleCode;
    }
    return requestIdentityOf(claims);
}

/** Whether [identity] has [permission] (the effective role; the super admin always). */
export async function identityCan(identity: JWTObject | null, permission: string): Promise<boolean> {
    if (identity === null) return false;
    return (await getPermissionService().check(identity.role, permission, typeof identity.org === "string" ? identity.org : null)).allowed;
}

/**
 * A check of the permissions of [userId] in [organizationId] for the code that acts for it (the tools
 * of a run of agents, AIToolContext.can). The identity is read once, the first time it is asked.
 */
export function permissionCheckOf(userId: string | null | undefined, organizationId: string | null | undefined): (permission: string) => Promise<boolean> {
    let identity: Promise<JWTObject | null> | null = null;
    return async (permission: string) => {
        if (!userId) return false;
        identity = identity ?? identityOfUser(userId, organizationId ?? null);
        return identityCan(await identity, permission);
    };
}

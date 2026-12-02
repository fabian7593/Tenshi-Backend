import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { Organization } from "@TenshiJS/entity/Organization";
import { User } from "@TenshiJS/entity/User";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import JWTService from "@TenshiJS/helpers/JWT";
import JWTObject from "@TenshiJS/objects/JWTObject";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { RoleActor, ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { ActiveMembership, activeMembershipIn, activeMembershipsOf, touchMembership } from "@TenshiJS/tenancy/Memberships";
import { OrganizationClaim } from "@TenshiJS/tenancy/TenantClaims";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserDTO from "@TenshiJS/builtin/user/dtos/UserDTO";
import { claimsOf } from "@TenshiJS/builtin/auth/services/SessionService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationMemberRepository, OrganizationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The organizations (multi-tenant): create one (its creator is its first owner), rename
    the active one, close one (nothing is deleted: nobody can enter it any more and its sessions end),
    the organizations of a user, and the change of organization of a session.

    Every change is one transaction; its events (organization.*) arrive after the commit and the
    security audit writes them.
*/

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");

export class OrganizationService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly members: OrganizationMemberRepository = new OrganizationMemberRepository(),
                private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly users: UserRepository = new UserRepository()) {}

    /** The organization [id] while it is active (closed or missing: a rule error). */
    async activeOrganization(id: string): Promise<Organization> {
        const organization = await this.organizations.findOrganization(id);
        if (organization === null) throw notFound();
        if (organization.status !== "active") {
            throw new OrganizationRuleError("organization_closed", "The organization is closed");
        }
        return organization;
    }

    /** POST /organization/add: a new organization whose owner is [userId] (TENANCY.OWNER_ROLE). */
    async create(userId: string, name: string, context: EventContext): Promise<Organization> {
        const ownerRole = ownerRoleCode();
        if ((await getPermissionService().roleOf(ownerRole)) === null) {
            // The seed creates it at the start in multi-tenant mode (npm run setup)
            throw new Error(`The owner role "${ownerRole}" does not exist: start the app in multi-tenant mode once (or run npm run setup)`);
        }
        const id = randomUUID();
        await withTransaction(async () => {
            await this.organizations.add(Object.assign(new Organization(), { id, name, status: "active", created_by: userId }));
            await runWithTenant(id, () => this.members.add({ user_id: userId, role_code: ownerRole, status: "active", added_by: userId }));
            await eventBus.publish("organization.created", { organizationId: id, name, ownerId: userId, context });
            await eventBus.publish("organization.member_added", { organizationId: id, userId, roleCode: ownerRole, via: "creator", context });
        });
        return this.activeOrganization(id);
    }

    /** PUT /organization/edit: renames the active organization [id]. */
    async rename(id: string, name: string, context: EventContext): Promise<Organization> {
        const organization = await this.activeOrganization(id);
        if (organization.name !== name) {
            await withTransaction(async () => {
                await this.organizations.update(id, { name }, false);
                await eventBus.publish("organization.updated", { organizationId: id, changes: { name: { from: organization.name, to: name } }, context });
            });
        }
        return this.activeOrganization(id);
    }

    /**
     * DELETE /organization/delete?id=: closes [id], which must be the active organization of the actor
     * (the platform super admin closes any). Its data stays; every session in it ends.
     */
    async close(actor: RoleActor, id: string, activeOrganizationId: string | null, context: EventContext): Promise<number> {
        if (!actor.isSuperAdmin && id !== activeOrganizationId) {
            // Never says whether another organization exists
            throw notFound();
        }
        await this.activeOrganization(id);
        const ended = await withTransaction(async () => {
            await this.organizations.update(id, { status: "closed", closed_date: new Date(), closed_by: actor.userId }, false);
            const sessions = await this.sessions.endInOrganization(id, null, "organization_closed", actor.userId);
            await eventBus.publish("organization.closed", { organizationId: id, sessionsEnded: sessions.length, context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return ended.length;
    }

    /** GET /me/organizations: the active memberships of the user (the one used last first). */
    mine(userId: string): Promise<ActiveMembership[]> {
        return activeMembershipsOf(userId);
    }

    /**
     * POST /me/organization: the session of [jwt] goes on in [target] (null = no organization). The
     * user must be an active member of an active organization (the platform super admin enters any).
     * The session of the token ends and a new one starts there, with new tokens: a token is only for
     * one organization.
     */
    async switchTo(jwt: JWTObject, target: string | null, reqHandler: RequestHandler, context: EventContext): Promise<any> {
        const userId = String(jwt.id);
        const platformRole = jwt.platform_role ?? jwt.role;
        const platformAdmin = isSuperAdminRole(platformRole);
        const sessionId = typeof jwt.sid === "string" ? jwt.sid : "";
        const previous = sessionId === "" ? null : await this.sessions.get(userId, sessionId);
        if (previous === null || previous.ended_at !== null) {
            throw new OrganizationRuleError("invalid", "This token has no open session: log in again");
        }
        const user: User | null = await this.users.findById(userId, true);
        if (!user) throw notFound();

        let organization: OrganizationClaim | null = null;
        if (target !== null) {
            const membership = await activeMembershipIn(userId, target);
            if (membership !== null) {
                organization = { id: target, roleCode: membership.roleCode };
            } else if (platformAdmin) {
                await this.activeOrganization(target);
                organization = { id: target, roleCode: platformRole };
            } else {
                throw new OrganizationRuleError("not_member", "You are not an active member of that organization");
            }
        }

        const newSessionId = await withTransaction(async () => {
            const id = await this.sessions.continueIn(previous, user, reqHandler, organization?.id ?? null);
            if (organization !== null) await touchMembership(userId, organization.id);
            await eventBus.publish("organization.switched", {
                userId, from: previous.organization_id ?? null, to: organization?.id ?? null,
                platformAdmin: platformAdmin && organization !== null, context,
            });
            return id;
        });
        await markSessionsEnded([previous.id]);

        const claims = claimsOf(user, user.id, newSessionId, organization);
        const permissions = getPermissionService();
        const screens = await permissions.screensOf(permissions.rolesOf(claims)[0]);
        const refreshToken = JWTService.generateRefreshToken(claims);
        await this.sessions.recordRefreshToken(newSessionId, refreshToken);
        const answer = new UserDTO(reqHandler.getRequest()).tokenToResponse(JWTService.generateToken(claims), refreshToken, screens);
        return { ...answer, organization_id: organization?.id ?? null, organization_role: organization?.roleCode ?? null };
    }

    /** The answer of GET /me/organizations ([current] marks the organization of the token). */
    static toResponse(membership: ActiveMembership, current: string | null): any {
        return {
            organization_id: membership.id, name: membership.name, role_code: membership.roleCode,
            last_used_at: membership.lastUsedAt, current: membership.id === current,
        };
    }

    /** The member role of the configuration (TENANCY.MEMBER_ROLE). */
    static memberRoleCode(): string {
        return config.TENANCY.MEMBER_ROLE;
    }
}

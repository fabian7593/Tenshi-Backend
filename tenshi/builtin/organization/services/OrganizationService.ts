import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";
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
import { assertKeepsAnActiveOwner, ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { MyMembership, activeMembershipIn, myMembershipsOf, touchMembership } from "@TenshiJS/tenancy/Memberships";
import { AgencyAccess, agencyAccessOf, effectiveMembershipIn, isAgencyTeamOf, lockAccessFacts } from "@TenshiJS/tenancy/AgencyAccess";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { OrganizationClaim } from "@TenshiJS/tenancy/TenantClaims";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserDTO from "@TenshiJS/builtin/user/dtos/UserDTO";
import { claimsOf } from "@TenshiJS/builtin/auth/services/SessionService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationMemberRepository, OrganizationRepository, OrganizationSupportVisitRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { assertCanOwnAnother } from "@TenshiJS/builtin/organization/services/OrganizationCreation";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { OrganizationKind } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";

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
                private readonly users: UserRepository = new UserRepository(),
                private readonly visits: OrganizationSupportVisitRepository = new OrganizationSupportVisitRepository()) {}

    /** The organization [id] while it is not closed: active or suspended (a closed or missing one: a rule error). */
    async liveOrganization(id: string): Promise<Organization> {
        const organization = await this.organizations.findOrganization(id);
        if (organization === null) throw notFound();
        if (organization.status === "closed") {
            throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        }
        return organization;
    }

    /** The organization [id] while it is active (closed, suspended or missing: a rule error). */
    async activeOrganization(id: string): Promise<Organization> {
        const organization = await this.liveOrganization(id);
        if (organization.status === "suspended") {
            throw organizationRule("organization_suspended", ConstMessagesJson.ORGANIZATION_IS_SUSPENDED);
        }
        return organization;
    }

    /**
     * Creating a company is an ACCOUNT action, not an action inside a company: it is checked against the role of the
     * platform ([platformRole]: the permission organization.create), never against the role the person has in the company
     * they happen to be in. Then TENANCY.USERS_CAN_CREATE_ORGANIZATIONS (off = only the platform super admin creates).
     */
    private async assertMayCreate(platformRole: string): Promise<boolean> {
        const permissions = getPermissionService();
        const superAdmin = await permissions.isSuperAdmin(platformRole);
        if (!superAdmin && !(await permissions.check(platformRole, ORGANIZATION_PERMISSIONS.CREATE)).allowed) {
            throw new OrganizationRuleError("creation_not_allowed", "Your account may not create organizations");
        }
        if (!superAdmin && !config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS) {
            throw new OrganizationRuleError("creation_not_allowed", "Creating organizations is turned off: ask an administrator");
        }
        return superAdmin;
    }

    /** POST /organization/add: a new organization whose owner is [userId] (TENANCY.OWNER_ROLE); [platformRole] is the platform role of the account. */
    async create(userId: string, name: string, context: EventContext, platformRole: string): Promise<Organization> {
        const ownerRole = ownerRoleCode();
        if ((await getPermissionService().roleOf(ownerRole)) === null) {
            // The seed creates it at the start in multi-tenant mode (npm run setup)
            throw new Error(`The owner role "${ownerRole}" does not exist: start the app in multi-tenant mode once (or run npm run setup)`);
        }
        const superAdmin = await this.assertMayCreate(platformRole);
        const id = randomUUID();
        // 2.1l.1: every company has a slug, the address of its sign-in page (white label); it is editable later
        const slug = await new OrganizationBrandingService(this.organizations).newSlugFor(id, name);
        await withTransaction(async (manager) => {
            // The row of the account is locked: two creations at the same moment are done one after the other, so the
            // count is never stale and the limit cannot be passed
            await assertCanOwnAnother(manager, userId, superAdmin);
            await this.organizations.add(Object.assign(new Organization(), { id, name, slug, status: "active", created_by: userId }));
            await runWithTenant(id, () => this.members.add({ user_id: userId, role_code: ownerRole, status: "active", added_by: userId }));
            await eventBus.publish("organization.created", { organizationId: id, name, ownerId: userId, context });
            await eventBus.publish("organization.member_added", { organizationId: id, userId, roleCode: ownerRole, via: "creator", context });
        });
        return this.activeOrganization(id);
    }

    /**
     * PUT /organization/edit: renames the organization [id] (active or suspended; a closed one cannot be renamed). [via] "platform":
     * the super admin renamed a company that is not its active one (the audit says so).
     */
    async rename(id: string, name: string, context: EventContext, via: "platform" | null = null): Promise<Organization> {
        const organization = await this.liveOrganization(id);
        if (organization.name !== name) {
            await withTransaction(async () => {
                await this.organizations.update(id, { name }, false);
                await eventBus.publish("organization.updated", {
                    organizationId: id, changes: { name: { from: organization.name, to: name } }, ...(via !== null ? { via } : {}), context,
                });
            });
        }
        return this.liveOrganization(id);
    }

    /**
     * GET /me/organizations: the active memberships of the user, in companies that are active or suspended (the one used last first).
     * [withOnHold] adds the companies that suspended the user.
     */
    mine(userId: string, withOnHold = false): Promise<MyMembership[]> {
        return myMembershipsOf(userId, null, withOnHold);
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

        let organization = null as OrganizationClaim | null;
        let viaAgency = null as AgencyAccess | null;
        const newSessionId = await withTransaction(async manager => {
            // The rows the access depends on are locked FIRST, in the order of the transfer and the revocations (company, agency, memberships,
            // rules, assignments), and only then the row of the session that is replaced: a revocation locks the rule and then the session, so
            // taking the session first here would be a deadlock. Both are locking reads, before any plain read, so no snapshot exists yet:
            // a late touch of the session row (last activity) cannot make the update that ends it fail with "record has changed since last read"
            if (target !== null) await lockAccessFacts(manager, userId, target);
            await manager.query("SELECT id FROM user_sessions WHERE id = ? FOR UPDATE", [previous.id]);
            if (target !== null) {
                // The access is read INSIDE the transaction that makes the session, with the rows locked (2.1l.2): a removal of the access
                // cannot happen between the check and the new session. A direct membership, else the access through the agency.
                const membership = await effectiveMembershipIn(userId, target, manager);
                if (membership !== null) {
                    organization = { id: target, roleCode: membership.roleCode };
                    viaAgency = membership.viaAgency;
                } else if (await this.pausedFor(userId, target, platformAdmin, manager)) {
                    // 2.1p: nobody enters a paused client workspace, the platform super admin neither (its data stays as it was)
                    throw organizationRule("workspace_paused", ConstMessagesJson.WORKSPACE_PAUSED);
                } else if (platformAdmin) {
                    // A suspended company is entered as support (POST /organization/support_session), never by switching
                    await this.activeOrganization(target);
                    organization = { id: target, roleCode: platformRole };
                } else if ((await myMembershipsOf(userId)).some(item => item.id === target && item.status === "suspended")
                    || (await agencyAccessOf(userId, target, manager))?.clientStatus === "suspended") {
                    throw organizationRule("organization_suspended", ConstMessagesJson.ORGANIZATION_IS_SUSPENDED);
                } else {
                    throw new OrganizationRuleError("not_member", "You are not an active member of that organization");
                }
            }
            const id = await this.sessions.continueIn(previous, user, reqHandler, organization?.id ?? null, "switch", viaAgency?.agencyId ?? null);
            if (organization !== null && viaAgency === null) await touchMembership(userId, organization.id, manager);
            // Leaving a support visit (to the platform view or to another company) ends the visit
            const visit = await this.visits.endBySession(previous.id, new Date());
            if (visit !== null) await eventBus.publish("organization.support_ended", { organizationId: visit.organization_id, visitId: visit.id, context });
            await eventBus.publish("organization.switched", {
                userId, from: previous.organization_id ?? null, to: organization?.id ?? null,
                platformAdmin: platformAdmin && organization !== null, context,
            });
            if (viaAgency !== null && organization !== null) {
                await eventBus.publish("organization.client_entered", {
                    organizationId: organization.id, userId, agencyId: viaAgency.agencyId, agencyRole: viaAgency.agencyRole,
                    roleCode: viaAgency.roleCode, context,
                });
            }
            return id;
        });
        await markSessionsEnded([previous.id]);

        const claims = claimsOf(user, user.id, newSessionId, organization);
        const permissions = getPermissionService();
        const screens = await permissions.screensOf(permissions.rolesOf(claims)[0], organization?.id ?? null);
        const refreshToken = JWTService.generateRefreshToken(claims);
        await this.sessions.recordRefreshToken(newSessionId, refreshToken);
        const answer = new UserDTO(reqHandler.getRequest()).tokenToResponse(JWTService.generateToken(claims), refreshToken, screens);
        return { ...answer, organization_id: organization?.id ?? null, organization_role: organization?.roleCode ?? null };
    }

    /**
     * 2.1p: whether [target] is a paused client workspace that [userId] would enter if it were not paused (a direct active member, a person
     * of the agency whose rule reaches it, or the platform super admin). Anybody else gets the usual not_member: the pause tells nothing.
     */
    private async pausedFor(userId: string, target: string, platformAdmin: boolean, manager: EntityManager): Promise<boolean> {
        const rows: Array<{ paused_at: unknown }> = await manager.query(
            "SELECT paused_at FROM organizations WHERE id = ? AND status = 'active' AND is_deleted = 0 LIMIT 1", [target]);
        if (rows.length === 0 || rows[0].paused_at === null || rows[0].paused_at === undefined) return false;
        if (platformAdmin) return true;
        const direct = await activeMembershipIn(userId, target, manager);
        if (direct !== null && !(await isAgencyTeamOf(userId, target, manager))) return true;
        const access = await agencyAccessOf(userId, target, manager);
        return access !== null && access.clientStatus === "active";
    }

    /**
     * POST /me/organization/leave: the member [userId] leaves [organizationId] on their own (the row stays as removed; nothing
     * else is deleted). The last active owner cannot leave (409 last_owner: hand the ownership over first). The sessions of
     * the person in that organization end.
     */
    async leave(userId: string, organizationId: string, context: EventContext): Promise<{ organization_id: string; left: true }> {
        const membership = await activeMembershipIn(userId, organizationId);
        if (membership === null) throw new OrganizationRuleError("not_member", "You are not an active member of that organization");
        const ended = await withTransaction(() => runWithTenant(organizationId, async () => {
            const manager = await this.members.getEntityManager();
            await assertKeepsAnActiveOwner(manager, organizationId, userId, { active: false });
            const mine = await this.members.findOfUser(userId);
            if (mine === null || mine.status !== "active") throw new OrganizationRuleError("not_member", "You are not an active member of that organization");
            await this.members.update(mine.id, { status: "removed" }, false);
            const sessions = [
                ...await this.sessions.endInOrganization(organizationId, userId, "organization_removed", userId),
                ...await endAgencyTeamSessions(this.sessions, organizationId, userId, "organization_removed", userId),
            ];
            await eventBus.publish("organization.member_removed", { organizationId, userId, via: "leave", context });
            return sessions;
        }));
        await markSessionsEnded(ended);
        return { organization_id: organizationId, left: true };
    }

    /**
     * The answer of GET /me/organizations ([current] marks the organization of the token; [roleName] is the name of its role there;
     * [kind] what kind of company it is for this person, 2.1p: OrganizationKinds).
     */
    static toResponse(membership: MyMembership, current: string | null, roleName: string | null,
                      kind: OrganizationKind = { kind: "standard", agency: null, paused: membership.paused === true }): any {
        return {
            organization_id: membership.id, name: membership.name, role_code: membership.roleCode, role_name: roleName,
            last_used_at: membership.lastUsedAt, current: membership.id === current,
            status: membership.status,
            // Only the owner of a suspended company is told why
            suspended_reason: membership.status === "suspended" && membership.roleCode === ownerRoleCode() ? membership.suspendedReason : null,
            kind: kind.kind, agency: kind.agency, paused: kind.paused, on_hold: membership.onHold,
        };
    }

    /** The member role of the configuration (TENANCY.MEMBER_ROLE). */
    static memberRoleCode(): string {
        return config.TENANCY.MEMBER_ROLE;
    }
}

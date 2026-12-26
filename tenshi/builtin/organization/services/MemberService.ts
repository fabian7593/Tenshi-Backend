import ConfigManager from "@TenshiJS/config/ConfigManager";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { User } from "@TenshiJS/entity/User";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { PermissionService, RoleInfo, getPermissionService } from "@TenshiJS/rbac/PermissionService";
import {
    RoleActor, RoleRuleError, assertCanAssignRole, assertCanGiveInOrganization, assertCanManageLevel, assertHoldsPermissionsOf,
    assertKeepsAnActiveOwner, ownerRoleCode, permissionsHeldBy,
} from "@TenshiJS/rbac/RoleGuard";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationMemberRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { assertCanOwnAnother } from "@TenshiJS/builtin/organization/services/OrganizationCreation";
import { assertSeatFree } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { isAgencyTeamOf } from "@TenshiJS/tenancy/AgencyAccess";
import { releasePayers } from "@TenshiJS/payments/PayerChange";

/*
    The members of an organization (multi-tenant): add one, change its role or state,
    remove it. The rules of tenshi/rbac/RoleGuard.ts apply with the effective role of the actor in
    the organization (its membership): nobody manages a member of its level or higher, nobody gives a
    role of its level or higher, nobody changes itself, and the organization always keeps an active
    owner (rule 5, with the rows of the owners locked inside the transaction).

    A change of role, a suspension or a removal ends the sessions of that member in the organization:
    its tokens there stop at once in every process (the stamp "sessions" of).
*/

const notFound = () => new OrganizationRuleError("not_found", "The member does not exist");

export class MemberService {

    constructor(private readonly members: OrganizationMemberRepository = new OrganizationMemberRepository(),
                private readonly users: UserRepository = new UserRepository(),
                private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly organizations: OrganizationService = new OrganizationService(),
                private readonly permissions: PermissionService = getPermissionService()) {}

    /** The role [code] a member would get, or RoleRuleError("unknown_role"). */
    async roleToGive(code: string, organizationId: string | null): Promise<RoleInfo> {
        // The role as it works in the company (its own version of a template, or a role of its own)
        const role = await this.permissions.roleOf(code, organizationId);
        if (role === null) {
            throw new RoleRuleError("unknown_role", "Unknown role code: use one of the codes of GET /roles");
        }
        return role;
    }

    /**
     * Whether [actor] may give the role [code] inside an organization to [targetUserId] (whose role
     * there has [targetLevel]): a role marked is_org_assignable (the platform super admin gives any),
     * below the level of the actor, with no permission the actor lacks.
     */
    async assertCanGive(actor: RoleActor, targetUserId: string, targetLevel: number, code: string): Promise<void> {
        const role = await this.roleToGive(code, actor.organizationId ?? null);
        assertCanGiveInOrganization(actor, role);
        assertCanAssignRole(actor, targetUserId, targetLevel, role, await permissionsHeldBy(actor, this.permissions));
    }

    /** The member [memberId] of [organizationId] (a removed one counts as missing). */
    private async memberOf(organizationId: string, memberId: number): Promise<OrganizationMember> {
        const member: OrganizationMember | null = await runWithTenant(organizationId, () => this.members.findById(memberId, true));
        if (!member || member.status === "removed") throw notFound();
        // 2.1l.2: a person of the agency of this workspace is not managed from the workspace (golden rule: a client role never affects them)
        if (await isAgencyTeamOf(member.user_id, organizationId)) throw notFound();
        return member;
    }

    /** POST /organization_member/add: an existing account joins [organizationId] with [roleCode]. */
    async add(actor: RoleActor, organizationId: string, input: { userId: string | null; email: string | null; roleCode: string | null },
              context: EventContext): Promise<OrganizationMember> {
        await this.organizations.activeOrganization(organizationId);
        const user: User | null = input.userId !== null
            ? await this.users.findById(input.userId, true)
            : await this.users.findByOptions(true, false, { where: { email: input.email as string } });
        if (!user) {
            throw new OrganizationRuleError("not_found", "There is no account with that user_id or email");
        }
        const roleCode = input.roleCode ?? OrganizationService.memberRoleCode();
        await this.assertCanGive(actor, String(user.id), 0, roleCode);
        // 2.1l.2: a person of the agency of this workspace is never added as a member of it (and the answer does not say why)
        if (await isAgencyTeamOf(String(user.id), organizationId)) {
            throw new OrganizationRuleError("not_found", "There is no account with that user_id or email");
        }

        const memberId = await withTransaction(() => runWithTenant(organizationId, async () => {
            const existing = await this.members.findOfUser(String(user.id));
            if (existing !== null && existing.status !== "removed") {
                throw new OrganizationRuleError("already_member", "The user is already a member of the organization");
            }
            await assertSeatFree(await this.members.getEntityManager(), organizationId, 1);
            let id: number;
            if (existing !== null) {
                // A member removed before gets its row back
                await this.members.update(existing.id, { role_code: roleCode, status: "active", added_by: actor.userId }, false);
                id = existing.id;
            } else {
                id = (await this.members.add({ user_id: String(user.id), role_code: roleCode, status: "active", added_by: actor.userId })).id;
            }
            await eventBus.publish("organization.member_added", { organizationId, userId: String(user.id), roleCode, via: "direct", context });
            return id;
        }));
        return this.memberOf(organizationId, memberId);
    }

    /** PUT /organization_member/edit?id=: a new role and / or state (active, suspended) for a member. */
    async change(actor: RoleActor, organizationId: string, memberId: number,
                 input: { roleCode: string | null; status: "active" | "suspended" | null }, context: EventContext): Promise<OrganizationMember> {
        const member = await this.memberOf(organizationId, memberId);
        const currentLevel = await this.permissions.levelOf(member.role_code, organizationId);
        if (member.user_id === actor.userId) {
            throw new RoleRuleError("self_change", "Nobody can change their own role or state");
        }
        assertCanManageLevel(actor, currentLevel, "user");
        if (input.roleCode !== null) {
            await this.assertCanGive(actor, member.user_id, currentLevel, input.roleCode);
        }

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (input.roleCode !== null && input.roleCode !== member.role_code) changes.role_code = { from: member.role_code, to: input.roleCode };
        if (input.status !== null && input.status !== member.status) changes.status = { from: member.status, to: input.status };
        if (Object.keys(changes).length === 0) return member;

        const ended = await withTransaction(() => runWithTenant(organizationId, async () => {
            const manager = await this.members.getEntityManager();
            // A suspended member that comes back takes a seat again
            if (member.status !== "active" && (input.status ?? member.status) === "active") await assertSeatFree(manager, organizationId, 1);
            await assertKeepsAnActiveOwner(manager, organizationId, member.user_id,
                { roleCode: input.roleCode ?? undefined, active: (input.status ?? member.status) === "active" });
            // 2.1p: a state set by a person is never one of the plan: the motive "plan_limit" goes (so the plan never brings it back by itself)
            const stateOfPerson = changes.status ? { suspended_reason: null, suspended_at: changes.status.to === "suspended" ? new Date() : null } : {};
            await this.members.update(member.id, { role_code: input.roleCode ?? member.role_code, status: input.status ?? member.status, ...stateOfPerson }, false);
            const reason = changes.status ? "organization_removed" : "organization_role_changed";
            const sessions = [
                ...await this.sessions.endInOrganization(organizationId, member.user_id, reason, actor.userId),
                // If this company is an agency, the person also loses the tokens they hold in its client workspaces
                ...await endAgencyTeamSessions(this.sessions, organizationId, member.user_id, reason, actor.userId),
            ];
            await eventBus.publish("organization.member_changed", { organizationId, userId: member.user_id, changes, context });
            return sessions;
        }));
        await markSessionsEnded(ended);
        return this.memberOf(organizationId, memberId);
    }

    /**
     * The role the owner [actor] keeps after handing [organizationId] over. [requested] when it is sent: a role the
     * organization can give, below the owner, with no permission the owner lacks. Without it: the admin role when the
     * organization can give it, else the member role (not every organization has admins).
     */
    async previousOwnerRole(actor: RoleActor, organizationId: string, requested: string | null): Promise<string> {
        const ownerRole = ownerRoleCode();
        const ownerLevel = await this.permissions.levelOf(ownerRole, organizationId);
        const held = await permissionsHeldBy(actor, this.permissions);
        const below = (role: RoleInfo) => role.code !== ownerRole && role.systemKey !== "super_admin" && role.level < ownerLevel;
        if (requested !== null) {
            const role = await this.roleToGive(requested, organizationId);
            assertCanGiveInOrganization(actor, role);
            if (!below(role)) throw new RoleRuleError("forbidden_level", "The previous owner gets a role below the owner");
            assertHoldsPermissionsOf(actor, role, held);
            return role.code;
        }
        const admin = await this.permissions.roleOf(ConfigManager.getInstance().getConfig().ROLES.ADMIN_ROLE, organizationId);
        if (admin !== null && admin.isOrgAssignable === true && below(admin)) {
            try {
                assertHoldsPermissionsOf(actor, admin, held);
                return admin.code;
            } catch {
                // An admin role with a permission the owner lacks is not given: the member role is
            }
        }
        return OrganizationService.memberRoleCode();
    }

    /**
     * POST /organization_member/:id/transfer_ownership: the owner [actor] hands the ownership of [organizationId] to
     * the active member [memberId] and keeps [previousOwnerRole] (or the role previousOwnerRole() chooses), in one
     * transaction: the organization always keeps an owner. The sessions of both in the organization end (they enter
     * again with the new role). Only an owner transfers (the permission organization.transfer is only theirs). The new owner must be
     * under TENANCY.MAX_OWNED_ORGANIZATIONS (409 organization_limit), as when creating a company. The cards that [actor] saved in the
     * company are taken out and never charged again: the plan goes on until the day it is paid (tenshi/payments/PayerChange.ts).
     */
    async transferOwnership(actor: RoleActor, organizationId: string, memberId: number, context: EventContext,
                            previousOwnerRole: string | null = null): Promise<OrganizationMember> {
        const target = await this.memberOf(organizationId, memberId);
        if (target.user_id === actor.userId) {
            throw new RoleRuleError("self_change", "You are the owner already: choose another member");
        }
        if (target.status !== "active") {
            throw new OrganizationRuleError("not_found", "The new owner must be an active member");
        }
        const ownerRole = ownerRoleCode();
        const keptRole = await this.previousOwnerRole(actor, organizationId, previousOwnerRole);
        // Read before the transaction: a plain read inside it, before the account row is locked, would make the snapshot that the count of
        // the owned companies reads, and two transfers to the same person at the same moment could pass the limit
        const recipientIsSuperAdmin = target.role_code === ownerRole ? false
            : await this.permissions.isSuperAdmin((await this.users.findById(target.user_id, true))?.role_code);
        const ended = await withTransaction(() => runWithTenant(organizationId, async () => {
            const manager = await this.members.getEntityManager();
            // The owner that hands it over must still be an owner (rows locked: two transfers at once go one after the other)
            const owners: Array<{ user_id: unknown }> = await manager.query(
                "SELECT user_id FROM organization_members WHERE organization_id = ? AND role_code = ? AND status = 'active' AND is_deleted = 0 FOR UPDATE",
                [organizationId, ownerRole]);
            if (!owners.some(row => String(row.user_id) === actor.userId)) {
                throw new RoleRuleError("forbidden_level", "Only an owner of the organization transfers it");
            }
            // The new owner owns one more company: the limit of the account applies here too (a member who is an owner already adds none)
            if (target.role_code !== ownerRole) await assertCanOwnAnother(manager, target.user_id, recipientIsSuperAdmin);
            await this.members.update(target.id, { role_code: ownerRole }, false);
            const mine = await this.members.findOfUser(actor.userId);
            if (mine !== null) await this.members.update(mine.id, { role_code: keptRole }, false);
            const sessions = [
                ...await this.sessions.endInOrganization(organizationId, target.user_id, "organization_role_changed", actor.userId),
                ...await this.sessions.endInOrganization(organizationId, actor.userId, "organization_role_changed", actor.userId),
                ...await endAgencyTeamSessions(this.sessions, organizationId, target.user_id, "organization_role_changed", actor.userId),
                ...await endAgencyTeamSessions(this.sessions, organizationId, actor.userId, "organization_role_changed", actor.userId),
            ];
            const payment = await releasePayers({ organizationId, from: [actor.userId], to: target.user_id }, context);
            await eventBus.publish("organization.ownership_transferred",
                { organizationId, fromUserId: actor.userId, toUserId: target.user_id, previousOwnerRole: keptRole, payment, context });
            return sessions;
        }));
        await markSessionsEnded(ended);
        return this.memberOf(organizationId, memberId);
    }

    /** DELETE /organization_member/delete?id=: the member leaves the organization (its row stays as removed). */
    async remove(actor: RoleActor, organizationId: string, memberId: number, context: EventContext): Promise<OrganizationMember> {
        const member = await this.memberOf(organizationId, memberId);
        // Removing yourself is leaving the organization; anybody else needs a higher level
        if (member.user_id !== actor.userId) {
            assertCanManageLevel(actor, await this.permissions.levelOf(member.role_code, organizationId), "user");
        }
        const ended = await withTransaction(() => runWithTenant(organizationId, async () => {
            const manager = await this.members.getEntityManager();
            await assertKeepsAnActiveOwner(manager, organizationId, member.user_id, { active: false });
            await this.members.update(member.id, { status: "removed" }, false);
            // An agency: the clients the person was assigned to go too, so coming back one day does not open them again by itself
            await manager.query("UPDATE organization_client_assignments SET is_deleted = 1, updated_date = ? WHERE agency_id = ? AND user_id = ? AND is_deleted = 0",
                [new Date(), organizationId, member.user_id]);
            const sessions = [
                ...await this.sessions.endInOrganization(organizationId, member.user_id, "organization_removed", actor.userId),
                ...await endAgencyTeamSessions(this.sessions, organizationId, member.user_id, "organization_removed", actor.userId),
            ];
            await eventBus.publish("organization.member_removed", { organizationId, userId: member.user_id, context });
            return sessions;
        }));
        await markSessionsEnded(ended);
        return Object.assign(member, { status: "removed" });
    }
}

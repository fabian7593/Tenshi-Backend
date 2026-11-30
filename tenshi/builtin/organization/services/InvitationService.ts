import { config } from "@TenshiJS/index";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { RoleActor } from "@TenshiJS/rbac/RoleGuard";
import { randomToken, sha256Hex } from "@TenshiJS/security/randomTokens";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { OrganizationInvitationRepository, OrganizationMemberRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { MemberService } from "@TenshiJS/builtin/organization/services/MemberService";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The invitations to an organization (multi-tenant).

      invite   a random token (256 bits) shown ONCE to whoever invites; only its SHA-256 is kept. The
               role it gives follows the rules of the members (a role marked is_org_assignable, below
               the own level, with no permission the actor lacks). It works until
               TENANCY.INVITATION_TTL_HOURS.
      accept   the logged-in user whose email is the invited one, once: the invitation is locked in
               the transaction, so two accepts at the same time give one member. An expired, used or
               revoked invitation, or one for another email, is refused.
      revoke   a pending invitation stops working.
*/

const notFound = () => new OrganizationRuleError("not_found", "The invitation does not exist");

export class InvitationService {

    constructor(private readonly invitations: OrganizationInvitationRepository = new OrganizationInvitationRepository(),
                private readonly members: OrganizationMemberRepository = new OrganizationMemberRepository(),
                private readonly users: UserRepository = new UserRepository(),
                private readonly organizations: OrganizationService = new OrganizationService(),
                private readonly memberRules: MemberService = new MemberService()) {}

    /** POST /organization_invitation/add: the invitation and its token (shown only now). */
    async invite(actor: RoleActor, organizationId: string, input: { email: string; roleCode: string | null },
                 context: EventContext): Promise<{ invitation: OrganizationInvitation; token: string }> {
        await this.organizations.activeOrganization(organizationId);
        const roleCode = input.roleCode ?? OrganizationService.memberRoleCode();
        // The same rules as adding a member: a role the organizations may give, below the own level, no permission the actor lacks
        await this.memberRules.assertCanGive(actor, "", 0, roleCode);

        const invited = await this.users.findByOptions(true, false, { where: { email: input.email } });
        if (invited) {
            const member = await runWithTenant(organizationId, () => this.members.findOfUser(String(invited.id)));
            if (member !== null && member.status !== "removed") {
                throw new OrganizationRuleError("already_member", "That email is already a member of the organization");
            }
        }

        const token = randomToken(32);
        const hours = Number(config.TENANCY.INVITATION_TTL_HOURS);
        const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
        const invitation: OrganizationInvitation = await withTransaction(() => runWithTenant(organizationId, async () => {
            const saved = await this.invitations.add({
                email: input.email, role_code: roleCode, token_hash: sha256Hex(token), status: "pending",
                expires_at: expiresAt, invited_by: actor.userId,
            });
            await eventBus.publish("organization.invitation_created", {
                organizationId, invitationId: saved.id, roleCode, expiresAt: expiresAt.toISOString(), context,
            });
            return saved;
        }));
        return { invitation: await runWithTenant(organizationId, () => this.invitations.findById(invitation.id, true)), token };
    }

    /** DELETE /organization_invitation/delete?id=: a pending invitation of [organizationId] stops working. */
    async revoke(actorId: string, organizationId: string, invitationId: number, context: EventContext): Promise<OrganizationInvitation> {
        return withTransaction(() => runWithTenant(organizationId, async () => {
            const invitation: OrganizationInvitation | null = await this.invitations.findById(invitationId, true);
            if (!invitation) throw notFound();
            if (invitation.status !== "pending") {
                throw new OrganizationRuleError("invitation_used", "Only a pending invitation can be revoked");
            }
            await this.invitations.update(invitation.id, { status: "revoked", revoked_by: actorId, revoked_date: new Date() }, false);
            await eventBus.publish("organization.invitation_revoked", { organizationId, invitationId: invitation.id, context });
            return this.invitations.findById(invitation.id, true);
        }));
    }

    /** POST /organization_invitation/accept: [userId] (whose email is [email]) joins with the token [token]. */
    async accept(userId: string, email: string, token: string, context: EventContext): Promise<{ organization_id: string; role_code: string }> {
        return withTransaction(async () => {
            const invitation = await this.invitations.lockByTokenHash(sha256Hex(token));
            if (invitation === null) throw notFound();
            if (invitation.status === "revoked") {
                throw new OrganizationRuleError("invitation_revoked", "The invitation was revoked");
            }
            if (invitation.status === "accepted") {
                throw new OrganizationRuleError("invitation_used", "The invitation was already used");
            }
            if (new Date(invitation.expires_at).getTime() <= Date.now()) {
                throw new OrganizationRuleError("invitation_expired", "The invitation expired: ask for a new one");
            }
            if (invitation.email !== String(email ?? "").trim().toLowerCase()) {
                throw new OrganizationRuleError("invitation_email", "The invitation is for another email");
            }
            const organizationId = invitation.organization_id;
            await this.organizations.activeOrganization(organizationId);

            await runWithTenant(organizationId, async () => {
                const existing = await this.members.findOfUser(userId);
                if (existing !== null && existing.status !== "removed") {
                    throw new OrganizationRuleError("already_member", "You are already a member of the organization");
                }
                if (existing !== null) {
                    await this.members.update(existing.id, { role_code: invitation.role_code, status: "active", added_by: invitation.invited_by }, false);
                } else {
                    await this.members.add({ user_id: userId, role_code: invitation.role_code, status: "active", added_by: invitation.invited_by });
                }
                await this.invitations.update(invitation.id, { status: "accepted", accepted_by: userId, accepted_date: new Date() }, false);
            });
            await eventBus.publish("organization.member_added", { organizationId, userId, roleCode: invitation.role_code, via: "invitation", context });
            await eventBus.publish("organization.invitation_accepted", { organizationId, invitationId: invitation.id, userId, context });
            return { organization_id: organizationId, role_code: invitation.role_code };
        });
    }
}

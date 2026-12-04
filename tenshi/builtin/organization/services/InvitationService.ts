import { config } from "@TenshiJS/index";
import { ConstMessagesJson, ConstTemplate } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { RoleActor } from "@TenshiJS/rbac/RoleGuard";
import { randomToken, sha256Hex } from "@TenshiJS/security/randomTokens";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { displayName, sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { OrganizationInvitationRepository, OrganizationMemberRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { MemberService } from "@TenshiJS/builtin/organization/services/MemberService";
import { assertSeatFree } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The invitations to an organization (multi-tenant).

      invite   a random token (256 bits) made now: only its SHA-256 is kept (never the token), so it
               can be shown ONLY in the answer of the call that made it. The role it gives follows the
               rules of the members (a role marked is_org_assignable, below the own level, with no
               permission the actor lacks). It works until TENANCY.INVITATION_TTL_HOURS. The invitation
               goes by email unless the caller says send_email false (then it only shares the link).
      resend   a pending or expired invitation gets a NEW token (the old link stops working) and a new
               period, at most TENANCY.INVITATION_MAX_RESENDS times; an accepted or canceled one cannot.
               The role is checked again with the rules of the actor of the resend.
      accept   the logged-in user whose email is the invited one, once: the invitation is locked in
               the transaction, so two accepts at the same time give one member. An expired, used or
               revoked invitation, or one for another email, is refused.
      revoke   a pending invitation stops working (the API calls it canceled).

    The answer of invite and resend carries the link to accept (accept_url, built like the one of the
    email) for who holds organization.invite, and email_sent: whether the transport took the email.
*/

const notFound = () => organizationRule("not_found", ConstMessagesJson.INVITATION_NOT_FOUND);

/** What invite and resend answer: the row, the token (shown only now), its link and whether the email went. */
export interface InvitationDelivery {
    invitation: OrganizationInvitation;
    token: string;
    acceptUrl: string;
    emailSent: boolean;
}

export class InvitationService {

    constructor(private readonly invitations: OrganizationInvitationRepository = new OrganizationInvitationRepository(),
                private readonly members: OrganizationMemberRepository = new OrganizationMemberRepository(),
                private readonly users: UserRepository = new UserRepository(),
                private readonly organizations: OrganizationService = new OrganizationService(),
                private readonly memberRules: MemberService = new MemberService()) {}

    /** A new token and the end of its period. */
    private newToken(): { token: string; expiresAt: Date } {
        const hours = Number(config.TENANCY.INVITATION_TTL_HOURS);
        return { token: randomToken(32), expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000) };
    }

    /** Whether [email] already is an active (or suspended) member of [organizationId]. */
    private async isMember(organizationId: string, email: string): Promise<boolean> {
        const invited = await this.users.findByOptions(true, false, { where: { email } });
        if (!invited) return false;
        const member = await runWithTenant(organizationId, () => this.members.findOfUser(String(invited.id)));
        return member !== null && member.status !== "removed";
    }

    /** POST /organization_invitation/add: the invitation, its token (shown only now), its link and the email. */
    async invite(actor: RoleActor, organizationId: string, input: { email: string; roleCode: string | null; sendEmail: boolean },
                 context: EventContext, language: string | null): Promise<InvitationDelivery> {
        const organization = await this.organizations.activeOrganization(organizationId);
        const roleCode = input.roleCode ?? OrganizationService.memberRoleCode();
        // The same rules as adding a member: a role the organizations may give, below the own level, no permission the actor lacks
        await this.memberRules.assertCanGive(actor, "", 0, roleCode);

        if (await this.isMember(organizationId, input.email)) {
            throw organizationRule("already_member", ConstMessagesJson.INVITED_ALREADY_MEMBER);
        }

        const { token, expiresAt } = this.newToken();
        const invitation: OrganizationInvitation = await withTransaction(() => runWithTenant(organizationId, async () => {
            // The plan limit of members (active + pending invitations): checked with the row of the company locked
            await assertSeatFree(await this.members.getEntityManager(), organizationId, 1);
            const saved = await this.invitations.add({
                email: input.email, role_code: roleCode, token_hash: sha256Hex(token), status: "pending",
                expires_at: expiresAt, last_sent_at: new Date(), invited_by: actor.userId,
            });
            await eventBus.publish("organization.invitation_created", {
                organizationId, invitationId: saved.id, roleCode, expiresAt: expiresAt.toISOString(), sendEmail: input.sendEmail, context,
            });
            return saved;
        }));
        const stored = await runWithTenant(organizationId, () => this.invitations.findById(invitation.id, true));
        return { invitation: stored, token, ...(await this.deliver(stored, token, organization, actor.userId, input.sendEmail, language)) };
    }

    /**
     * POST /organization_invitation/:id/resend: a new token and period for a pending or expired invitation (the old
     * link stops working at once). Accepted or canceled: 409. Over TENANCY.INVITATION_MAX_RESENDS: 409.
     */
    async resend(actor: RoleActor, organizationId: string, invitationId: number, input: { sendEmail: boolean },
                 context: EventContext, language: string | null): Promise<InvitationDelivery> {
        const organization = await this.organizations.activeOrganization(organizationId);
        const { token, expiresAt } = this.newToken();
        const stored: OrganizationInvitation = await withTransaction(() => runWithTenant(organizationId, async () => {
            // The row is locked until the commit: two resends at the same time make two tokens, never two answers with the same count
            const current = await this.invitations.lockInOrganization(organizationId, invitationId);
            if (current === null) throw notFound();
            if (current.status === "accepted") throw organizationRule("invitation_used", ConstMessagesJson.INVITATION_USED);
            if (current.status === "revoked") throw organizationRule("invitation_revoked", ConstMessagesJson.INVITATION_REVOKED);
            if (Number(current.resend_count) >= Number(config.TENANCY.INVITATION_MAX_RESENDS)) {
                throw organizationRule("resend_limit", ConstMessagesJson.INVITATION_RESEND_LIMIT);
            }
            // The role may have changed since: the actor of the resend gives it under the same rules as an invitation
            await this.memberRules.assertCanGive(actor, "", 0, current.role_code);
            if (await this.isMember(organizationId, current.email)) {
                throw organizationRule("already_member", ConstMessagesJson.INVITED_ALREADY_MEMBER);
            }
            // An expired invitation sent again holds a seat again; one still pending already has it
            if (new Date(current.expires_at).getTime() <= Date.now() || current.status !== "pending") {
                await assertSeatFree(await this.members.getEntityManager(), organizationId, 1);
            }
            const count = Number(current.resend_count) + 1;
            await this.invitations.update(current.id, {
                token_hash: sha256Hex(token), expires_at: expiresAt, resend_count: count, last_sent_at: new Date(),
            }, false);
            await eventBus.publish("organization.invitation_resent", {
                organizationId, invitationId: current.id, expiresAt: expiresAt.toISOString(), resendCount: count, sendEmail: input.sendEmail, context,
            });
            return this.invitations.findById(current.id, true);
        }));
        return { invitation: stored, token, ...(await this.deliver(stored, token, organization, actor.userId, input.sendEmail, language)) };
    }

    /** The link to accept [token] and, when [sendEmail], the email of the invitation (a courtesy: a failure only says emailSent false). */
    private async deliver(invitation: OrganizationInvitation, token: string, organization: Organization, inviterId: string,
                          sendEmail: boolean, language: string | null): Promise<{ acceptUrl: string; emailSent: boolean }> {
        const acceptUrl = emailLink("accept_invitation", token);
        if (!sendEmail) return { acceptUrl, emailSent: false };
        const [inviter, invited] = await Promise.all([
            this.users.findById(inviterId, true),
            this.users.findByOptions(true, false, { where: { email: invitation.email } }),
        ]);
        const emailSent = await sendAccountEmail(
            { email: invitation.email, language: invited?.language ?? language, first_name: invited?.first_name, last_name: invited?.last_name },
            ConstTemplate.ORGANIZATION_INVITATION_EMAIL,
            { token, organization: organization.name, inviter: inviter ? (displayName(inviter) || inviter.email) : "", role: invitation.role_code });
        return { acceptUrl, emailSent };
    }

    /** DELETE /organization_invitation/delete?id=: a pending invitation of [organizationId] stops working. */
    async revoke(actorId: string, organizationId: string, invitationId: number, context: EventContext): Promise<OrganizationInvitation> {
        return withTransaction(() => runWithTenant(organizationId, async () => {
            const invitation: OrganizationInvitation | null = await this.invitations.findById(invitationId, true);
            if (!invitation) throw notFound();
            if (invitation.status !== "pending") {
                throw organizationRule("invitation_used", ConstMessagesJson.INVITATION_NOT_PENDING);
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
                throw organizationRule("invitation_revoked", ConstMessagesJson.INVITATION_REVOKED);
            }
            if (invitation.status === "accepted") {
                throw organizationRule("invitation_used", ConstMessagesJson.INVITATION_USED);
            }
            if (new Date(invitation.expires_at).getTime() <= Date.now()) {
                throw organizationRule("invitation_expired", ConstMessagesJson.INVITATION_EXPIRED);
            }
            if (invitation.email !== String(email ?? "").trim().toLowerCase()) {
                throw organizationRule("invitation_email", ConstMessagesJson.INVITATION_OTHER_EMAIL);
            }
            const organizationId = invitation.organization_id;
            await this.organizations.activeOrganization(organizationId);

            await runWithTenant(organizationId, async () => {
                // The invitation holds its seat already: it must still fit (a plan that went down since may not allow it)
                await assertSeatFree(await this.members.getEntityManager(), organizationId, 0);
                const existing = await this.members.findOfUser(userId);
                if (existing !== null && existing.status !== "removed") {
                    throw organizationRule("already_member", ConstMessagesJson.YOU_ALREADY_MEMBER);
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

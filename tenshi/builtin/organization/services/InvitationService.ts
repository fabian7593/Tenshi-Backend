import { EntityManager } from "typeorm";
import { config } from "@TenshiJS/index";
import { ConstMessagesJson, ConstTemplate } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { RoleActor } from "@TenshiJS/rbac/RoleGuard";
import { randomToken, sha256Hex } from "@TenshiJS/security/randomTokens";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { companyLink, emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { displayName, sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { roleNameIn } from "@TenshiJS/rbac/RoleTexts";
import { resolveBrand } from "@TenshiJS/services/EmailServices/Layout/EmailBrand";
import { Language } from "@TenshiJS/i18n/Languages";
import { pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { OrganizationInvitationRepository, OrganizationMemberRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { MemberService } from "@TenshiJS/builtin/organization/services/MemberService";
import { OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { OrganizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { isAgencyTeamOf } from "@TenshiJS/tenancy/AgencyAccess";
import { InvitationState, invitationState } from "@TenshiJS/builtin/organization/utils/InvitationState";
import { assertSeatFree } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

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

/** An email as the invitations keep it: trimmed and in lower case. */
const normalizedEmail = (email: unknown): string => String(email ?? "").trim().toLowerCase();

/** "ana@example.com" as "a***@example.com": enough for its owner to know which account to use, and no more for anybody else. */
export const emailHint = (email: string): string => `${email.slice(0, 1)}***${email.slice(email.lastIndexOf("@"))}`;

/** What the link of an invitation says before joining (POST /public/invitation). */
export interface InvitationPreview {
    id: number;
    organization_name: string;
    /** The agency that manages it, when the company is a client workspace. */
    agency_name: string | null;
    role_name: string | null;
    email_hint: string;
    status: InvitationState;
    expires_at: Date;
}

/** One invitation of GET /me/invitations: what a person needs to decide, never the token. */
export interface MyInvitation {
    id: number;
    organization_id: string;
    organization_name: string;
    role_code: string;
    role_name: string | null;
    invited_by_name: string | null;
    expires_at: string;
}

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
                private readonly memberRules: MemberService = new MemberService(),
                private readonly branding: OrganizationBrandingService = new OrganizationBrandingService(),
                private readonly domains: OrganizationDomainService = new OrganizationDomainService()) {}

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

    /**
     * One invitation at a time for each email: a second one would hold another seat and leave two links that work (send the first one again
     * instead). Call it inside the transaction that makes the invitation: it locks the row of the company, so a double click makes one.
     */
    private async assertNotInvited(manager: EntityManager, organizationId: string, email: string): Promise<void> {
        await manager.query("SELECT id FROM organizations WHERE id = ? FOR UPDATE", [organizationId]);
        if (await this.invitations.hasPending(organizationId, email)) {
            throw organizationRule("already_invited", ConstMessagesJson.INVITED_ALREADY_INVITED);
        }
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
            const manager = await this.members.getEntityManager();
            await this.assertNotInvited(manager, organizationId, input.email);
            await assertSeatFree(manager, organizationId, 1);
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
                const manager = await this.members.getEntityManager();
                await this.assertNotInvited(manager, organizationId, current.email);
                await assertSeatFree(manager, organizationId, 1);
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
        // 2.1q: the invitation belongs to the company, so it opens on its custom domain while that applies
        const acceptUrl = companyLink(emailLink("accept_invitation", token), await this.domains.linkDomainOf(organization.id));
        if (!sendEmail) return { acceptUrl, emailSent: false };
        const [inviter, invited] = await Promise.all([
            this.users.findById(inviterId, true),
            this.users.findByOptions(true, false, { where: { email: invitation.email } }),
        ]);
        // 2.1l.1: with branding the email says the name the company shows; with white label it also comes in that name (the address is the same).
        // The client of an agency reads the name of the company it will enter, and the agency as the place where it is
        const [names, senderName, role] = await Promise.all([
            this.branding.invitationNamesOf(organization), this.branding.senderNameOf(organization.id),
            getPermissionService().roleOf(invitation.role_code, organization.id),
        ]);
        const emailLanguage = pickLanguage(invited?.language, language);
        const emailSent = await sendAccountEmail(
            { email: invitation.email, language: emailLanguage, first_name: invited?.first_name, last_name: invited?.last_name },
            ConstTemplate.ORGANIZATION_INVITATION_EMAIL,
            {
                token, url: acceptUrl, organization: names.company, place: names.agency ?? resolveBrand().name,
                inviter: inviter ? (displayName(inviter) || inviter.email) : "", role: roleNameIn(role, emailLanguage) ?? "",
            },
            senderName);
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

    /**
     * GET /me/invitations: the invitations waiting for [user] in any organization (pending, not expired, of an active
     * organization it is not in), with the names a person needs to decide. Only for an account whose email is proven
     * (verified_at): with AUTH.REQUIRE_EMAIL_CONFIRMATION off anybody may register any address, so an account that never
     * proved its email gets an empty list (the link of the email still works: it carries the token). The names of the roles come in [language].
     */
    async pendingFor(user: { id: string; email: string; verified_at: Date | null }, language: Language): Promise<MyInvitation[]> {
        if (user.verified_at === null || user.verified_at === undefined) return [];
        const rows = await this.invitations.pendingForEmail(normalizedEmail(user.email), user.id);
        const roles = getPermissionService();
        return Promise.all(rows.map(async row => {
            const inviter = [row.inviter_first_name, row.inviter_last_name]
                .filter(part => typeof part === "string" && part.trim() !== "").join(" ").trim();
            return {
                id: Number(row.id),
                organization_id: String(row.organization_id),
                organization_name: String(row.organization_name),
                role_code: row.role_code,
                role_name: roleNameIn(await roles.roleOf(row.role_code, String(row.organization_id)), language),
                invited_by_name: inviter !== "" ? inviter : (row.inviter_email ?? null),
                expires_at: new Date(row.expires_at).toISOString(),
            };
        }));
    }

    /**
     * POST /me/invitations/:id/accept: [user] joins with the invitation [invitationId] of its list (GET /me/invitations),
     * without the token. The same proof as the list: a proven email, the invited one. An invitation of another email,
     * or any invitation for an account that never proved its email, answers 404 (it does not tell that it exists).
     */
    async acceptById(user: { id: string; email: string; verified_at: Date | null }, invitationId: number,
                     context: EventContext): Promise<{ organization_id: string; role_code: string }> {
        return withTransaction(async () => {
            const invitation = await this.invitations.lockById(invitationId);
            if (invitation === null || user.verified_at === null || user.verified_at === undefined
                || invitation.email !== normalizedEmail(user.email)) {
                throw notFound();
            }
            return this.join(invitation, user.id, user.email, context);
        });
    }

    /**
     * POST /public/invitation: what the invitation of [token] says, so the person knows which company they join, with which account, and
     * whether the link still works, before signing in. The token is the proof (the email says the same); null when it opens nothing: a link
     * replaced by a newer one, or a company that is closed.
     */
    async preview(token: string, language: Language): Promise<InvitationPreview | null> {
        const invitation = await this.invitations.findByTokenHash(sha256Hex(token));
        if (invitation === null) return null;
        const organization = await this.organizations.liveOrganization(invitation.organization_id).catch(error => {
            if (error instanceof OrganizationRuleError) return null; // A closed company
            throw error;
        });
        if (organization === null) return null;
        const [names, role] = await Promise.all([
            this.branding.invitationNamesOf(organization), getPermissionService().roleOf(invitation.role_code, organization.id),
        ]);
        return {
            id: Number(invitation.id), organization_name: names.company, agency_name: names.agency, role_name: roleNameIn(role, language) ?? null,
            email_hint: emailHint(invitation.email), status: invitationState(invitation), expires_at: new Date(invitation.expires_at),
        };
    }

    /** POST /organization_invitation/accept: [userId] (whose email is [email]) joins with the token [token]. */
    async accept(userId: string, email: string, token: string, context: EventContext): Promise<{ organization_id: string; role_code: string }> {
        return withTransaction(async () => {
            const invitation = await this.invitations.lockByTokenHash(sha256Hex(token));
            if (invitation === null) throw notFound();
            return this.join(invitation, userId, email, context);
        });
    }

    /** [userId] (whose email is [email]) joins with [invitation], locked by the caller inside its transaction. */
    private async join(invitation: OrganizationInvitation, userId: string, email: string,
                       context: EventContext): Promise<{ organization_id: string; role_code: string }> {
        if (invitation.status === "revoked") {
            throw organizationRule("invitation_revoked", ConstMessagesJson.INVITATION_REVOKED);
        }
        if (invitation.status === "accepted") {
            throw organizationRule("invitation_used", ConstMessagesJson.INVITATION_USED);
        }
        if (new Date(invitation.expires_at).getTime() <= Date.now()) {
            throw organizationRule("invitation_expired", ConstMessagesJson.INVITATION_EXPIRED);
        }
        if (invitation.email !== normalizedEmail(email)) {
            throw organizationRule("invitation_email", ConstMessagesJson.INVITATION_OTHER_EMAIL);
        }
        const organizationId = invitation.organization_id;
        try {
            await this.organizations.activeOrganization(organizationId);
        } catch (error) {
            // A suspended company takes nobody in: the invitation stays pending until it is reactivated
            if (error instanceof OrganizationRuleError && error.code === "organization_suspended") {
                throw organizationRule("invitation_organization_suspended", ConstMessagesJson.ORGANIZATION_IS_SUSPENDED);
            }
            throw error;
        }

        // 2.1l.2: the people of the agency that owns a client workspace enter it through the agency, never as members of it
        if (await isAgencyTeamOf(userId, organizationId)) {
            throw organizationRule("agency_member", ConstMessagesJson.INVITATION_AGENCY_MEMBER);
        }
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
    }
}

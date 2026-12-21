import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationInvitationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationInvitationDTO";
import OrganizationInvitationController from "@TenshiJS/builtin/organization/controllers/OrganizationInvitationController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { INVITATION_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { INVITATION_ACCEPTED, INVITATION_DELIVERY, INVITATION_PREVIEW, MY_INVITATION, ORGANIZATION_INVITATION } from "@TenshiJS/builtin/organization/OrganizationSchemas";
import { regexFieldSchema } from "@TenshiJS/openapi/RegexSchema";

/**
 * The invitations of the active organization (multi-tenant,; made with the generator of
 * automation/, then adapted). A tenant entity: only the invitations of the organization of the token.
 *
 *   GET    /organization_invitation/get?id=                                                     (organization.invite)
 *   GET    /organization_invitation/get_all                                                     (organization.invite)
 *   POST   /organization_invitation/add          { email, role_code?, send_email? }: token and link, only now (organization.invite)
 *   POST   /organization_invitation/:id/resend   { send_email? }: a new link for a pending or expired one   (organization.invite)
 *   DELETE /organization_invitation/delete?id=   revokes (cancels) a pending invitation         (organization.invite)
 *   POST   /organization_invitation/accept       { token }: the invited user joins              (any JWT)
 *   POST   /public/invitation                    { token }: what the invitation of a link says (PUBLIC: API key, no JWT)
 *   GET    /me/invitations                       the invitations waiting for your proven email  (any JWT)
 *   POST   /me/invitations/:id/accept            join with one of them, without the token       (any JWT)
 */
class OrganizationInvitationRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationInvitationController(), "/organization_invitation");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = ORGANIZATION_PERMISSIONS.INVITE): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setAdapter(new OrganizationInvitationDTO(req)).setMethod(method).setListQuery(INVITATION_LIST).isLogicalDelete();
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationInvitationController;

        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getById(this.handler(req, res, "getOrganizationInvitation")));
        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().getAll(this.handler(req, res, "getOrganizationInvitations")));
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().invite(this.handler(req, res, "inviteToOrganization")));
        this.router.post(`${base}/:id/resend`, (req: Request, res: Response) => controller().resend(this.handler(req, res, "resendOrganizationInvitation")));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().revoke(this.handler(req, res, "revokeOrganizationInvitation")));
        this.router.post(`${base}/accept`, (req: Request, res: Response) =>
            controller().accept(this.handler(req, res, "acceptOrganizationInvitation", null)));
        this.router.post(`/public/invitation`, (req: Request, res: Response) =>
            controller().preview(this.handler(req, res, "previewOrganizationInvitation", null)));
        this.router.get(`/me/invitations`, (req: Request, res: Response) =>
            controller().mine(this.handler(req, res, "myInvitations", null)));
        this.router.post(`/me/invitations/:id/accept`, (req: Request, res: Response) =>
            controller().acceptMine(this.handler(req, res, "acceptMyInvitation", null)));

        // The email follows EMAIL_REGEX (the same rule as the register): the contract shows its pattern and lengths
        const sendEmail = { type: "boolean", default: true, description: "true (default): the server sends the invitation email; false: only the link is made, to be shared by the person who invites" };
        const invitationExample = {
            id: 12, organization_id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70", email: "new.member@example.com", role_code: "member", status: "pending",
            expires_at: "2026-01-22T10:30:00.000Z", can_resend: true, resend_count: 0, last_sent_at: "2026-01-15T10:30:00.000Z",
            invited_by: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", accepted_by: null, accepted_date: null, revoked_date: null, created_date: "2026-01-15T10:30:00.000Z",
        };
        this.describe("post", `${base}/add`, {
            summary: "Invite an email to the active organization (the answer has the token and the link, only now)",
            description: "The answer has token and accept_url (the link to accept, only for who holds organization.invite) and email_sent. " +
                "With send_email false nothing is sent: share accept_url yourself. accept_url and the button of the email use the custom domain of the company " +
                "while it applies (GET /organization/branding, custom_domain). 402 reason seats_limit when there is no free seat: per_seat true says the plan is paid " +
                "per seat (buy more with POST /me/subscription/seats); false, that another plan is needed. 409 reason already_member, or already_invited when an " +
                "invitation to that email can still be accepted (send it again with POST /organization_invitation/{id}/resend).",
            errors: [402],
            body: {
                type: "object", required: ["email"],
                properties: {
                    email: regexFieldSchema(ConstRegex.EMAIL_REGEX, { type: "string", format: "email" }), role_code: { type: "string" },
                    send_email: sendEmail,
                },
            },
            example: { email: "new.member@example.com", send_email: true },
            response: INVITATION_DELIVERY,
            responseExample: { ...invitationExample, token: "inv_7f3c9a1e5b", accept_url: "https://app.example.com/accept-invitation/inv_7f3c9a1e5b", email_sent: true },
        });
        this.describe("post", `${base}/:id/resend`, {
            summary: "Send a pending or expired invitation again (a new link; the old one stops working)",
            description: "Extends the invitation by TENANCY.INVITATION_TTL_HOURS from now and answers like the creation (token, accept_url, email_sent). " +
                "An accepted or canceled invitation answers 409 (reason invitation_used / invitation_revoked); more times than " +
                "TENANCY.INVITATION_MAX_RESENDS answers 409 (reason resend_limit). An expired one needs a free seat again (402 seats_limit). Needs organization.invite.",
            errors: [402],
            body: { type: "object", properties: { send_email: sendEmail } },
            example: { send_email: true },
            response: INVITATION_DELIVERY,
            responseExample: { ...invitationExample, resend_count: 1, token: "inv_7f3c9a1e5b", accept_url: "https://app.example.com/accept-invitation/inv_7f3c9a1e5b", email_sent: true },
        });
        // get, get_all and delete also say who invited (a text to show; the delivery of add and resend does not)
        const namedExample = { ...invitationExample, invited_by_name: "Example Owner" };
        this.describe("get", `${base}/get_all`, { summary: "The invitations of the active organization (status: pending, accepted, expired or canceled)",
            description: "invited_by is the id of who invited and invited_by_name their first and last name (null when nobody did or the account no longer exists). " +
                "There is no search or order by the name.",
            response: { type: "array", items: ORGANIZATION_INVITATION }, responseExample: [namedExample] });
        this.describe("get", `${base}/get`, { summary: "One invitation of the active organization", response: ORGANIZATION_INVITATION, responseExample: namedExample });
        this.describe("delete", `${base}/delete`, { summary: "Cancel a pending invitation",
            response: ORGANIZATION_INVITATION, responseExample: { ...namedExample, status: "canceled", can_resend: false, revoked_date: "2026-01-16T10:30:00.000Z" } });
        this.describe("post", `${base}/accept`, { summary: "The invited user joins the organization (then enter it with POST /me/organization)",
            body: { type: "object", required: ["token"], properties: { token: { type: "string", minLength: 1, description: "The token of the invitation (the link of the email carries it)" } } },
            example: { token: "inv_7f3c9a1e5b" },
            response: INVITATION_ACCEPTED, responseExample: { organization_id: invitationExample.organization_id, role_code: "member" } });
        this.describe("post", `/public/invitation`, {
            summary: "PUBLIC: what the invitation of a link says (its company, role, account and whether it still works)",
            description: "Needs the API key, no JWT: the token of the link is the proof, and the email that carried it says the same. The front end asks it before the person signs in, so they " +
                "know which company they join and with which account (email_hint is the invited email with its name hidden). agency_name comes for a client workspace. " +
                "404 (reason not_found) for a link that a newer one replaced and for a company that is closed. Nobody joins with this route.",
            body: { type: "object", required: ["token"], properties: { token: { type: "string", minLength: 20, maxLength: 200, description: "The token of the link" } } },
            example: { token: "inv_7f3c9a1e5b_example_token" },
            response: INVITATION_PREVIEW,
            responseExample: { id: 12, organization_name: "Example Inc.", agency_name: null, role_name: "Member", email_hint: "n***@example.com", status: "pending", expires_at: "2026-01-22T10:30:00.000Z" },
        });
        this.describe("get", `/me/invitations`, {
            summary: "The invitations waiting for you in any company (pending, not expired, of a company you are not in)",
            description: "Only for an account whose email is proven (verified_at): an account that never confirmed its email gets an empty " +
                "list and joins with the link of the email (POST /organization_invitation/accept with its token). Never carries a token.",
            response: { type: "array", items: MY_INVITATION },
            responseExample: [{
                id: 12, organization_id: invitationExample.organization_id, organization_name: "Example Inc.", role_code: "member",
                role_name: "Member", invited_by_name: "Example Owner", expires_at: "2026-01-22T10:30:00.000Z",
            }],
        });
        this.describe("post", `/me/invitations/:id/accept`, {
            noBody: true, errors: [402],
            summary: "Join a company with one invitation of GET /me/invitations (then enter it with POST /me/organization)",
            description: "The invitation must be for your proven email: any other answers 404 (reason not_found). Expired, used or canceled " +
                "answer 409 (invitation_expired, invitation_used, invitation_revoked); a company at its seat limit answers 402 (seats_limit).",
            response: INVITATION_ACCEPTED,
            responseExample: { organization_id: invitationExample.organization_id, role_code: "member" },
        });
    }
}

export default OrganizationInvitationRoutes;

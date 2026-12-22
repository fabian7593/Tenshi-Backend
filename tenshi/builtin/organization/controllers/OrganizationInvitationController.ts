import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { runRequestTransaction } from "@TenshiJS/generics/RequestHandler/RequestTransaction";
import { OrganizationInvitationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { hideAgencyAuthors } from "@TenshiJS/builtin/organization/services/AgencyPrivacy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import OrganizationInvitationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationInvitationDTO";
import { requestLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { InvitationDelivery, InvitationService } from "@TenshiJS/builtin/organization/services/InvitationService";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import {
    OrganizationRuleError, invitationIdParam, parseInvitation, parseInvitationResend, parseInvitationToken, rowIdOf,
} from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/** The language of the person who asks (Accept-Language), for the email of an invitation; null when the request names none. */
function languageOf(reqHandler: RequestHandler): string | null {
    const header = reqHandler.getRequest().headers?.["accept-language"];
    return header ? requestLanguage(header) : null;
}

/*
    The invitations of the active organization (see OrganizationInvitationRoutes.ts). get and get_all
    are the generic ones (a tenant entity: only this organization). Inviting, revoking and accepting
    have the rules of InvitationService.
*/
export default class OrganizationInvitationController extends ActionController {

    constructor(private readonly invitations: InvitationService = new InvitationService(),
                private readonly users: UserRepository = new UserRepository(),
                private readonly rows: OrganizationInvitationRepository = new OrganizationInvitationRepository()) {
        super(OrganizationInvitation, rows);
    }

    /** GET /organization_invitation/get?id=: one invitation of this organization, with the name of who invited (invited_by_name) */
    async getById(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().getByIdService(reqHandler, async (_jwtData, httpExec, id) => {
            try {
                const invitation = await this.rows.findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (!invitation) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                const adapter = reqHandler.getAdapter() as OrganizationInvitationDTO;
                const names = await this.rows.namesOf([invitation.invited_by]);
                return httpExec.successAction((await hideAgencyAuthors(currentOrganizationId(), [adapter.entityToResponse(invitation, adapter.nameOf(names, invitation))]))[0], ConstHTTPRequest.GET_BY_ID_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, null, reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /** POST /organization_invitation/add { email, role_code?, send_email? }: the answer has the token and the link (only now) */
    async invite(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const input = parseInvitation((reqHandler.getAdapter() as OrganizationInvitationDTO).entityFromPostBody());
            const delivery = await this.invitations.invite(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationInvitation"),
                input, eventContextOf(reqHandler.getResponse()), languageOf(reqHandler));
            return httpExec.successAction(this.deliveryToResponse(reqHandler, delivery), ConstMessagesJson.ORGANIZATION_INVITATION_CREATED);
        });
    }

    /** POST /organization_invitation/:id/resend { send_email? }: a new link for a pending or expired invitation */
    async resend(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            const request = reqHandler.getRequest();
            const id = invitationIdParam(request);
            const input = parseInvitationResend(request.body);
            const delivery = await this.invitations.resend(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationInvitation"),
                id, input, eventContextOf(reqHandler.getResponse()), languageOf(reqHandler));
            return httpExec.successAction(this.deliveryToResponse(reqHandler, delivery), ConstMessagesJson.ORGANIZATION_INVITATION_RESENT);
        });
    }

    /** The invitation with the token (only now), the link to accept it and whether its email went. */
    private deliveryToResponse(reqHandler: RequestHandler, delivery: InvitationDelivery): any {
        return {
            ...reqHandler.getAdapter().entityToResponse(delivery.invitation),
            token: delivery.token, accept_url: delivery.acceptUrl, email_sent: delivery.emailSent,
        };
    }

    /** DELETE /organization_invitation/delete?id=: revokes a pending invitation */
    async revoke(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, viewer, httpExec }) => {
            const invitation = await this.invitations.revoke(viewer.userId, activeOrganizationOf(jwt, "OrganizationInvitation"),
                rowIdOf(reqHandler.getRequest()), eventContextOf(reqHandler.getResponse()));
            const adapter = reqHandler.getAdapter() as OrganizationInvitationDTO;
            const names = await this.rows.namesOf([invitation.invited_by]);
            return httpExec.successAction((await hideAgencyAuthors(currentOrganizationId(), [adapter.entityToResponse(invitation, adapter.nameOf(names, invitation))]))[0], ConstMessagesJson.ORGANIZATION_INVITATION_REVOKED);
        });
    }

    /** POST /public/invitation { token }: no JWT; what the invitation of that link says (404 when it opens nothing) */
    async preview(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const token = parseInvitationToken((reqHandler.getAdapter() as OrganizationInvitationDTO).entityFromPutBody());
            const invitation = await this.invitations.preview(token, this.textLanguage(reqHandler));
            if (invitation === null) throw new OrganizationRuleError("not_found", "The invitation does not exist");
            return httpExec.successAction(invitation, ConstMessagesJson.INVITATION_PREVIEW);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /organization_invitation/accept { token }: the logged-in user joins (its email must be the invited one) */
    async accept(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const token = parseInvitationToken((reqHandler.getAdapter() as OrganizationInvitationDTO).entityFromPutBody());
            const user = await this.users.findById(viewer.userId, true);
            if (!user) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            }
            const joined = await this.invitations.accept(viewer.userId, user.email, token, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(joined, ConstMessagesJson.ORGANIZATION_INVITATION_ACCEPTED);
        });
    }

    /** GET /me/invitations: the invitations waiting for the logged-in account (its email must be proven) */
    async mine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const user = await this.users.findById(viewer.userId, true);
            if (!user) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            }
            const list = await this.invitations.pendingFor({ id: String(user.id), email: user.email, verified_at: user.verified_at ?? null }, this.textLanguage(reqHandler));
            return httpExec.successAction(list, ConstMessagesJson.MY_INVITATIONS);
        });
    }

    /** POST /me/invitations/:id/accept: the logged-in account joins with one invitation of its list (no token) */
    async acceptMine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const id = invitationIdParam(reqHandler.getRequest());
            const user = await this.users.findById(viewer.userId, true);
            if (!user) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            }
            const joined = await this.invitations.acceptById({ id: String(user.id), email: user.email, verified_at: user.verified_at ?? null },
                id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(joined, ConstMessagesJson.ORGANIZATION_INVITATION_ACCEPTED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}

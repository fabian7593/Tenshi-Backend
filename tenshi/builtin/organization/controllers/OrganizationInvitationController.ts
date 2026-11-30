import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import OrganizationInvitationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationInvitationDTO";
import { InvitationService } from "@TenshiJS/builtin/organization/services/InvitationService";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { parseInvitation, parseInvitationToken, rowIdOf } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The invitations of the active organization (see OrganizationInvitationRoutes.ts). get and get_all
    are the generic ones (a tenant entity: only this organization). Inviting, revoking and accepting
    have the rules of InvitationService.
*/
export default class OrganizationInvitationController extends ActionController {

    constructor(private readonly invitations: InvitationService = new InvitationService(),
                private readonly users: UserRepository = new UserRepository()) {
        super(OrganizationInvitation);
    }

    /** POST /organization_invitation/add { email, role_code? }: the answer has the token (only now) */
    async invite(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const input = parseInvitation((reqHandler.getAdapter() as OrganizationInvitationDTO).entityFromPostBody());
            const { invitation, token } = await this.invitations.invite(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationInvitation"),
                input, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ ...reqHandler.getAdapter().entityToResponse(invitation), token },
                ConstMessagesJson.ORGANIZATION_INVITATION_CREATED);
        });
    }

    /** DELETE /organization_invitation/delete?id=: revokes a pending invitation */
    async revoke(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, viewer, httpExec }) => {
            const invitation = await this.invitations.revoke(viewer.userId, activeOrganizationOf(jwt, "OrganizationInvitation"),
                rowIdOf(reqHandler.getRequest()), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(invitation), ConstMessagesJson.ORGANIZATION_INVITATION_REVOKED);
        });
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

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}

import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationInvitationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationInvitationDTO";
import OrganizationInvitationController from "@TenshiJS/builtin/organization/controllers/OrganizationInvitationController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { INVITATION_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { regexFieldSchema } from "@TenshiJS/openapi/RegexSchema";

/**
 * The invitations of the active organization (multi-tenant,; made with the generator of
 * automation/, then adapted). A tenant entity: only the invitations of the organization of the token.
 *
 *   GET    /organization_invitation/get?id=                                                     (organization.invite)
 *   GET    /organization_invitation/get_all                                                     (organization.invite)
 *   POST   /organization_invitation/add          { email, role_code? }: the token, only now     (organization.invite)
 *   DELETE /organization_invitation/delete?id=   revokes a pending invitation                   (organization.invite)
 *   POST   /organization_invitation/accept       { token }: the invited user joins              (any JWT)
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
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().revoke(this.handler(req, res, "revokeOrganizationInvitation")));
        this.router.post(`${base}/accept`, (req: Request, res: Response) =>
            controller().accept(this.handler(req, res, "acceptOrganizationInvitation", null)));

        // The email follows EMAIL_REGEX (the same rule as the register): the contract shows its pattern and lengths
        this.describe("post", `${base}/add`, {
            summary: "Invite an email to the active organization (the answer has the token, only now)",
            body: {
                type: "object", required: ["email"],
                properties: { email: regexFieldSchema(ConstRegex.EMAIL_REGEX, { type: "string", format: "email" }), role_code: { type: "string" } },
            },
            example: { email: "new.member@example.com" },
        });
    }
}

export default OrganizationInvitationRoutes;

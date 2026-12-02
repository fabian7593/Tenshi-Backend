import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationMemberDTO from "@TenshiJS/builtin/organization/dtos/OrganizationMemberDTO";
import OrganizationMemberController from "@TenshiJS/builtin/organization/controllers/OrganizationMemberController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { MEMBER_LIST } from "@TenshiJS/generics/CoreListSpecs";

/**
 * The members of the active organization (multi-tenant,; made with the generator of
 * automation/, then adapted). OrganizationMember is a tenant entity, so every route only reaches the
 * organization of the token (an id of another organization answers 404).
 *
 *   GET    /organization_member/get?id=                                                (organization.member_read)
 *   GET    /organization_member/get_all                                                (organization.member_read)
 *   POST   /organization_member/add          { user_id | email, role_code? }           (organization.member_manage)
 *   PUT    /organization_member/edit?id=     { role_code?, status? }: ends its sessions (organization.member_manage)
 *   POST   /organization_member/:id/transfer_ownership   the owner hands the organization over (organization.transfer)
 *   DELETE /organization_member/delete?id=   removes it (the row stays as "removed")   (organization.member_manage)
 */
class OrganizationMemberRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationMemberController(), "/organization_member");
    }

    private handler(req: Request, res: Response, method: string, permission: string): RequestHandler {
        return new RequestHandlerBuilder(res, req)
            .setAdapter(new OrganizationMemberDTO(req))
            .setMethod(method)
            .setListQuery(MEMBER_LIST)
            .requirePermission(permission)
            .isLogicalDelete()
            .build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationMemberController;
        const { MEMBER_READ, MEMBER_MANAGE } = ORGANIZATION_PERMISSIONS;

        this.router.get(`${base}/get`, (req: Request, res: Response) =>
            controller().getById(this.handler(req, res, "getOrganizationMember", MEMBER_READ)));
        this.router.get(`${base}/get_all`, (req: Request, res: Response) =>
            controller().getAll(this.handler(req, res, "getOrganizationMembers", MEMBER_READ)));
        this.router.post(`${base}/add`, (req: Request, res: Response) =>
            controller().addMember(this.handler(req, res, "addOrganizationMember", MEMBER_MANAGE)));
        this.router.put(`${base}/edit`, (req: Request, res: Response) =>
            controller().changeMember(this.handler(req, res, "updateOrganizationMember", MEMBER_MANAGE)));
        this.router.post(`${base}/:id/transfer_ownership`, (req: Request, res: Response) =>
            controller().transferOwnership(this.handler(req, res, "transferOrganizationOwnership", ORGANIZATION_PERMISSIONS.TRANSFER)));
        this.describe("post", `${base}/:id/transfer_ownership`, {
            summary: "Hand the ownership of the active organization to another active member (the owner becomes an admin)",
            description: "Only the owner (permission organization.transfer). The sessions of both in the organization end: they enter again with the new role.",
        });
        this.router.delete(`${base}/delete`, (req: Request, res: Response) =>
            controller().removeMember(this.handler(req, res, "deleteOrganizationMember", MEMBER_MANAGE)));
    }
}

export default OrganizationMemberRoutes;

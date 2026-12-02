import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import OrganizationController from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { ORGANIZATION_LIST } from "@TenshiJS/generics/CoreListSpecs";

/**
 * The organizations (multi-tenant,; made with the generator of automation/, then adapted).
 * They answer only with TENANCY.MODE = "multi" (404 in single mode).
 *
 *   GET    /organization/get_all          every organization of the platform           (organization.get_all)
 *   POST   /organization/add              { name }: create one, the user is its owner   (organization.create)
 *   PUT    /organization/edit             { name }: rename the active organization      (organization.update)
 *   DELETE /organization/delete?id=       close the active organization (data stays)    (organization.close)
 *   GET    /me/organizations              where the user is an active member            (any JWT)
 *   POST   /me/organization               { organization_id | null }: new tokens there  (any JWT)
 */
class OrganizationRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationController(), "/organization");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setAdapter(new OrganizationDTO(req)).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationController;

        this.router.get(`${base}/get_all`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new OrganizationDTO(req))
                    .setMethod("getOrganizations")
                    .setListQuery(ORGANIZATION_LIST)
                    .requirePermission(ORGANIZATION_PERMISSIONS.LIST)
                    .isLogicalDelete()
                    .build();
            controller().getAll(requestHandler);
        });

        this.router.post(`${base}/add`, (req: Request, res: Response) =>
            controller().create(this.handler(req, res, "insertOrganization", ORGANIZATION_PERMISSIONS.CREATE)));
        this.router.put(`${base}/edit`, (req: Request, res: Response) =>
            controller().rename(this.handler(req, res, "updateOrganization", ORGANIZATION_PERMISSIONS.UPDATE)));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) =>
            controller().close(this.handler(req, res, "closeOrganization", ORGANIZATION_PERMISSIONS.CLOSE)));

        this.router.get(`/me/organizations`, (req: Request, res: Response) =>
            controller().myOrganizations(this.handler(req, res, "myOrganizations")));
        this.router.post(`/me/organization`, (req: Request, res: Response) =>
            controller().switchOrganization(this.handler(req, res, "switchOrganization")));
    }
}

export default OrganizationRoutes;

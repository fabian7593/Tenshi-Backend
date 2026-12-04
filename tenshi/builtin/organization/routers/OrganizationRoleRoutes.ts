import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes, IAdapterFromBody } from "@TenshiJS/modules/index";
import OrganizationRoleController from "@TenshiJS/builtin/organization/controllers/OrganizationRoleController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { COMPANY_ROLE, COMPANY_ROLE_DELETED } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/** The body is read by the validations of the controller: the adapter only hands it over. */
class OrganizationRoleBody implements IAdapterFromBody {
    constructor(private readonly req: Request) {}
    entityFromPostBody(): any { return this.req.body ?? {}; }
    entityFromPutBody(): any { return this.req.body ?? {}; }
    entityToResponse(entity: any): any { return entity; }
    entitiesToResponse(entities: any[] | null): any { return entities ?? []; }
}

/**
 * The roles of the active organization (multi-tenant, roles per company). The company edits its own copy of the
 * templates marked org_editable, and makes roles of its own at levels 11 to 59. Everything is behind TENANCY.ORG_CUSTOM_ROLES
 * (off: the changes answer 409 custom_roles_disabled and the members work with the templates; nothing is deleted).
 *
 *   GET    /organization_role/get_all            the roles the company can give                    (organization.member_read)
 *   GET    /organization_role/get?code=          one role with its permissions                     (organization.member_read)
 *
 * A person sees only the roles below its level and its own role: a role at its level or above is not listed, and every
 * route answers 404 for it, as if it did not exist (the hierarchy of the company stays private). The screen of roles is
 * for whoever has organization.role_manage (by default only the owner).
 *   POST   /organization_role/add                a role of its own                                 (organization.role_manage)
 *   PUT    /organization_role/edit?code=         edit a role (a template is copied on the first edit) (organization.role_manage)
 *   POST   /organization_role/reset?code=        back to the template                              (organization.role_manage)
 *   DELETE /organization_role/delete?code=       delete a role of its own that nobody uses         (organization.role_manage)
 */
class OrganizationRoleRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationRoleController(), "/organization_role");
    }

    private handler(req: Request, res: Response, method: string, permission: string): RequestHandler {
        return new RequestHandlerBuilder(res, req)
            .setAdapter(new OrganizationRoleBody(req))
            .setMethod(method)
            .requirePermission(permission)
            .build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationRoleController;
        const { MEMBER_READ, ROLE_MANAGE } = ORGANIZATION_PERMISSIONS;
        const example = { code: "support", name: "Support", description: null, level: 30, kind: "own", based_on: null, assignable: true, editable: true,
                          in_effect: true, permission_count: 2, members_count: 0 };

        this.router.get(`${base}/get_all`, (req: Request, res: Response) =>
            controller().list(this.handler(req, res, "getOrganizationRoles", MEMBER_READ)));
        this.router.get(`${base}/get`, (req: Request, res: Response) =>
            controller().detail(this.handler(req, res, "getOrganizationRole", MEMBER_READ)));
        this.router.post(`${base}/add`, (req: Request, res: Response) =>
            controller().add(this.handler(req, res, "addOrganizationRole", ROLE_MANAGE)));
        this.router.put(`${base}/edit`, (req: Request, res: Response) =>
            controller().edit(this.handler(req, res, "updateOrganizationRole", ROLE_MANAGE)));
        this.router.post(`${base}/reset`, (req: Request, res: Response) =>
            controller().reset(this.handler(req, res, "resetOrganizationRole", ROLE_MANAGE)));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) =>
            controller().remove(this.handler(req, res, "deleteOrganizationRole", ROLE_MANAGE)));

        this.describe("get", `${base}/get_all`, { summary: "The roles of the active organization below your level, and yours (templates, its copies and its own roles)",response: { type: "array", items: COMPANY_ROLE }, responseExample: [example] });
        this.describe("get", `${base}/get`, { summary: "One role of the active organization with its permissions (?code=)", response: COMPANY_ROLE, responseExample: example });
        this.describe("post", `${base}/add`, { summary: "Make a role of the organization's own (level 11 to 59, below yours)", response: COMPANY_ROLE, responseExample: example });
        this.describe("put", `${base}/edit`, { summary: "Edit a role (?code=); editing a template makes the organization's copy", response: COMPANY_ROLE, responseExample: example });
        this.describe("post", `${base}/reset`, { summary: "Delete the organization's copy of a template: its members get the template again (?code=)", response: COMPANY_ROLE });
        this.describe("delete", `${base}/delete`, { summary: "Delete a role of the organization's own that no member or invitation has (?code=)", response: COMPANY_ROLE_DELETED, responseExample: { code: "support" } });
    }
}

export default OrganizationRoleRoutes;
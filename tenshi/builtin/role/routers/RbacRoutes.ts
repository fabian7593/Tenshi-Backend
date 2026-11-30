import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import RbacController from "@TenshiJS/builtin/role/controllers/RbacController";

/** The permissions of the role routes (declared by the module roles, tenshi/builtin/role/RolesModule.ts). */
export const ROLE_PERMISSIONS = Object.freeze({
    /** List the roles and the catalog (the permission of the module ROLE, function GET_ALL) */
    READ: "role.get_all",
    /** Create, change and delete roles and set their permissions (only the super admin at first) */
    MANAGE: "role.manage",
    /** Give a role to a user */
    ASSIGN: "role.assign",
});

/**
 * The roles and permissions in the database. The rules of the levels (nobody manages
 * a role or user of their level or higher, nobody gives what they do not have) are in RoleGuard.
 *
 *   GET    /me/permissions                 the role, its permissions and its "ui.*" keys   (any JWT)
 *   GET    /roles                          every role                                      (role.get_all)
 *   GET    /roles/:code                    one role with its permissions                   (role.get_all)
 *   GET    /permissions                    the catalog of permissions                      (role.get_all)
 *   POST   /roles                          { code, name, level, description?, is_public?, is_default? }   (role.manage)
 *   PUT    /roles/:code                    { name?, description?, level?, is_public?, is_default? }       (role.manage)
 *   DELETE /roles/:code                    a role without users (never a system role)      (role.manage)
 *   PUT    /roles/:code/permissions        { permissions: ["x.y", { key, scope }] }        (role.manage)
 *   PUT    /users/:id/role                 { role_code } (closes the sessions of the user) (role.assign)
 */
class RbacRoutes extends GenericRoutes {
    constructor() {
        super(new RbacController(), "/roles");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as RbacController;

        this.router.get(`/me/permissions`, (req: Request, res: Response) => controller().myPermissions(this.handler(req, res, "myPermissions")));
        this.router.get(`${base}`, (req: Request, res: Response) =>
            controller().listRoles(this.handler(req, res, "listRoles", ROLE_PERMISSIONS.READ)));
        this.router.post(`${base}`, (req: Request, res: Response) =>
            controller().createRole(this.handler(req, res, "createRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.get(`${base}/:code`, (req: Request, res: Response) =>
            controller().getRole(this.handler(req, res, "getRole", ROLE_PERMISSIONS.READ)));
        this.router.put(`${base}/:code`, (req: Request, res: Response) =>
            controller().updateRole(this.handler(req, res, "updateRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.delete(`${base}/:code`, (req: Request, res: Response) =>
            controller().deleteRole(this.handler(req, res, "deleteRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.put(`${base}/:code/permissions`, (req: Request, res: Response) =>
            controller().setPermissions(this.handler(req, res, "setRolePermissions", ROLE_PERMISSIONS.MANAGE)));
        this.router.get(`/permissions`, (req: Request, res: Response) =>
            controller().listPermissions(this.handler(req, res, "listPermissions", ROLE_PERMISSIONS.READ)));
        this.router.put(`/users/:id/role`, (req: Request, res: Response) =>
            controller().assignRole(this.handler(req, res, "assignRole", ROLE_PERMISSIONS.ASSIGN)));
    }
}

export default RbacRoutes;

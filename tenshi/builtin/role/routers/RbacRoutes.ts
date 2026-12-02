import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import RbacController from "@TenshiJS/builtin/role/controllers/RbacController";
import { ROLE_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** The permissions of the role routes (declared by the module roles, tenshi/builtin/role/RolesModule.ts). */
export const ROLE_PERMISSIONS = Object.freeze({
    /** List the roles and the catalog (the permission of the module ROLE, function GET_ALL) */
    READ: "role.get_all",
    /** Create, change and delete roles and set their permissions (only the super admin at first) */
    MANAGE: "role.manage",
    /** Give a role to a user */
    ASSIGN: "role.assign",
});

/** The "data" of GET /me/context. */
const CONTEXT_SCHEMA = {
    type: "object",
    required: ["user", "role", "organization", "permissions", "ui", "modules", "tenancy", "preferences", "sessions"],
    properties: {
        user: { type: "object", properties: { id: { type: "string" }, email: { type: "string", format: "email" }, name: { type: "string" } } },
        role: { type: "object", properties: { code: { type: "string" }, name: { type: ["string", "null"] }, level: { type: "integer" }, system_key: { type: ["string", "null"], enum: ["super_admin", "admin", "client", "owner", null] } } },
        organization: { type: ["object", "null"], properties: { id: { type: "string" }, name: { type: ["string", "null"] }, role: { type: "string" } } },
        permissions: { type: "array", items: { type: "object", properties: { key: { type: "string" }, scope: { type: "string", enum: ["all", "own"] } } } },
        ui: { type: "array", items: { type: "string" } },
        modules: { type: "array", items: { type: "string" } },
        tenancy: { type: "string", enum: ["single", "multi"] },
        preferences: { type: "object", properties: { locale: { type: "string" }, theme: { type: "string" } } },
        sessions: { type: "object", properties: { max_per_user: { type: "integer", description: "0 = no limit" }, on_limit: { type: "string", enum: ["close_oldest", "refuse_new"] } } },
    },
};

const CONTEXT_EXAMPLE = {
    user: { id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", email: "ana@example.com", name: "Ana Ejemplo" },
    role: { code: "admin", name: "Administrator", level: 60, system_key: "admin" },
    organization: { id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70", name: "Example Inc.", role: "admin" },
    permissions: [{ key: "user.get_all", scope: "all" }, { key: "document.get_all", scope: "own" }],
    ui: ["ui.users", "ui.organizations"],
    modules: ["auth", "organizations", "preferences", "users"],
    tenancy: "multi",
    preferences: { locale: "en", theme: "system" },
    sessions: { max_per_user: 0, on_limit: "close_oldest" },
};

/**
 * The roles and permissions in the database. The rules of the levels (nobody manages
 * a role or user of their level or higher, nobody gives what they do not have) are in RoleGuard.
 *
 *   GET    /me/permissions                 the role, its permissions and its "ui.*" keys   (any JWT)
 *   GET    /me/context                     user, role, organization, permissions, modules, tenancy, preferences (any JWT)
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
        this.router.get(`/me/context`, (req: Request, res: Response) => controller().myContext(this.handler(req, res, "myContext")));
        this.describe("get", base, { summary: "Every role", list: ROLE_LIST });
        this.describe("get", `/me/context`, {
            summary: "The context of the session: user, role, organization, permissions, modules, tenancy and preferences",
            description: "One answer for a web to build its menu and its guards. It comes from the cache of the permissions. Any signed-in user may read it.",
            response: CONTEXT_SCHEMA,
            responseExample: CONTEXT_EXAMPLE,
        });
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

import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Role } from "@TenshiJS/entity/Role";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { memoryListOf, uuidParam } from "@TenshiJS/helpers/RequestParams";
import { ROLE_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { permissionTextsByKey } from "@TenshiJS/rbac/PermissionCatalog";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { RoleRuleError, actorOf } from "@TenshiJS/rbac/RoleGuard";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserDTO from "@TenshiJS/builtin/user/dtos/UserDTO";
import { RoleService } from "@TenshiJS/builtin/role/services/RoleService";
import { ContextService } from "@TenshiJS/builtin/role/services/ContextService";
import { myPermissionsToResponse, permissionToResponse, roleToResponse } from "@TenshiJS/builtin/role/dtos/RoleDTO";
import { parsePermissionGrants, parseRoleAssignment, parseRoleInput } from "@TenshiJS/builtin/role/validations/RoleValidations";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";

/*
    The routes of the roles and permissions (see RbacRoutes.ts). Each route has its permission
    (requirePermission in the route); the rules of the levels are in RoleService / RoleGuard.
*/
export default class RbacController extends ActionController {

    constructor(private readonly roles: RoleService = new RoleService(),
                private readonly users: UserRepository = new UserRepository(),
                private readonly context: ContextService = new ContextService(users)) {
        super(Role);
    }

    /** GET /me/permissions: what the front end shows or hides */
    async myPermissions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const service = getPermissionService();
            const roleCode = String(jwt.role ?? "");
            const organizationId = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
            const answer = myPermissionsToResponse(await service.roleOf(roleCode, organizationId), roleCode,
                await service.levelOf(roleCode, organizationId), await service.permissionsOf(roleCode, organizationId), this.textLanguage(reqHandler));
            return httpExec.successAction(answer, ConstMessagesJson.MY_PERMISSIONS);
        });
    }

    /** GET /me/context: user, role, organization, permissions, modules, tenancy and preferences in one answer */
    async myContext(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.context.contextOf(jwt, this.textLanguage(reqHandler)), ConstMessagesJson.MY_CONTEXT));
    }

    /** GET /roles: the global roles of a level lower than the caller's (the super admin sees all) */
    async listRoles(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const actor = await actorOf(jwt);
            const visible = await this.roles.visibleRoles(actor);
            const givable = await this.roles.givableCodes(actor, visible);
            const language = this.textLanguage(reqHandler);
            const { rows, pagination } = memoryListOf(reqHandler.getRequest(),
                visible.map(role => ({ ...roleToResponse(role, language), can_assign: givable.has(role.code) })), ROLE_LIST);
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, pagination);
        });
    }

    /** GET /roles/:code (with its permissions): 404 for a role of the caller's level or higher */
    async getRole(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(roleToResponse(await this.roles.visibleRole(await actorOf(jwt), this.codeParam(reqHandler)), this.textLanguage(reqHandler), true),
                ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** GET /permissions: the catalog, with the name and description for people in the language of the request (Accept-Language) */
    async listPermissions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const texts = permissionTextsByKey(moduleRegistry.permissions());
            const language = this.textLanguage(reqHandler);
            const catalog = (await getPermissionService().catalog()).map(permission => permissionToResponse(permission, texts.get(permission.key) ?? null, language));
            return httpExec.successAction(catalog, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /roles { code, name, description?, level, is_public?, is_default? } */
    async createRole(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseRoleInput(reqHandler.getRequest().body, true);
            const role = await this.roles.createRole(await actorOf(jwt), input, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(roleToResponse(role, this.textLanguage(reqHandler), true), ConstMessagesJson.ROLE_CREATED);
        });
    }

    /** PUT /roles/:code { name?, description?, level?, is_public?, is_default? } */
    async updateRole(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseRoleInput(reqHandler.getRequest().body, false);
            const language = this.textLanguage(reqHandler);
            const role = await this.roles.updateRole(await actorOf(jwt), this.codeParam(reqHandler), input, eventContextOf(reqHandler.getResponse()), language);
            return httpExec.successAction(roleToResponse(role, language, true), ConstMessagesJson.ROLE_UPDATED);
        });
    }

    /** DELETE /roles/:code */
    async deleteRole(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const code = this.codeParam(reqHandler);
            await this.roles.deleteRole(await actorOf(jwt), code, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ code }, ConstMessagesJson.ROLE_DELETED);
        });
    }

    /** PUT /roles/:code/permissions { permissions: ["x.y", { key, scope }] } */
    async setPermissions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const grants = parsePermissionGrants(reqHandler.getRequest().body);
            const role = await this.roles.setPermissions(await actorOf(jwt), this.codeParam(reqHandler), grants, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(roleToResponse(role, this.textLanguage(reqHandler), true), ConstMessagesJson.ROLE_PERMISSIONS_UPDATED);
        });
    }

    /** PUT /users/:id/role { role_code } */
    async assignRole(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = uuidParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const roleCode = parseRoleAssignment(reqHandler.getRequest().body);
            const user = await this.users.findById(id, true);
            if (!user) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            }
            const updated = await this.roles.assignRole(await actorOf(jwt), user, roleCode, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(new UserDTO(reqHandler.getRequest()).entityToResponse(updated), ConstMessagesJson.USER_ROLE_CHANGED);
        });
    }

    /** The :code of the path. */
    private codeParam(reqHandler: RequestHandler): string {
        return String(reqHandler.getRequest().params.code ?? "").slice(0, 100);
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        if (error instanceof RoleRuleError && error.code === "not_found") {
            return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.ROLE_NOT_FOUND);
        }
        return this.answerRules(reqHandler, error, ROLE_RULES);
    }
}

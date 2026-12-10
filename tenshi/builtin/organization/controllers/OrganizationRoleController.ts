import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Role } from "@TenshiJS/entity/Role";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { permissionTextsByKey } from "@TenshiJS/rbac/PermissionCatalog";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { permissionToResponse } from "@TenshiJS/builtin/role/dtos/RoleDTO";
import { OrganizationRoleService } from "@TenshiJS/builtin/organization/services/OrganizationRoleService";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { parseCompanyRoleChange, parseNewCompanyRole, roleCodeOf } from "@TenshiJS/builtin/organization/validations/OrganizationRoleValidations";

/*
    The roles of the active organization (see OrganizationRoleRoutes.ts): the list, the detail, and the changes (a
    copy of a template, a role of its own, the reset to the template). The rules are in OrganizationRoleService. The texts of the roles
    Tenshi ships come in the language of the request (Accept-Language).
*/
export default class OrganizationRoleController extends ActionController {

    constructor(private readonly roles: OrganizationRoleService = new OrganizationRoleService()) {
        super(Role);
    }

    /** GET /organization_role/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ jwt, httpExec }) => {
            const rows = await this.roles.list(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), this.textLanguage(reqHandler));
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** GET /organization_role/permissions: the permissions a company role can hold, with what the actor may give of each */
    async permissions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const texts = permissionTextsByKey(moduleRegistry.permissions());
            const language = this.textLanguage(reqHandler);
            const rows = (await this.roles.givablePermissions(await actorOf(jwt)))
                .map(({ permission, canGive }) => ({ ...permissionToResponse(permission, texts.get(permission.key) ?? null, language), can_give: canGive }));
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** GET /organization_role/get?code= */
    async detail(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ jwt, httpExec }) => {
            const row = await this.roles.get(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), roleCodeOf(reqHandler.getRequest()), this.textLanguage(reqHandler));
            return httpExec.successAction(row, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /organization_role/add { code, name, level, description?, permissions? } */
    async add(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const body = parseNewCompanyRole(reqHandler.getRequest().body);
            const row = await this.roles.create(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), body, eventContextOf(reqHandler.getResponse()),
                this.textLanguage(reqHandler));
            return httpExec.successAction(row, ConstMessagesJson.ORGANIZATION_ROLE_CREATED);
        });
    }

    /** PUT /organization_role/edit?code= { name?, description?, level?, permissions? } */
    async edit(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            const code = roleCodeOf(reqHandler.getRequest());
            const body = parseCompanyRoleChange(reqHandler.getRequest().body);
            const row = await this.roles.update(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), code, body, eventContextOf(reqHandler.getResponse()),
                this.textLanguage(reqHandler));
            return httpExec.successAction(row, ConstMessagesJson.ORGANIZATION_ROLE_UPDATED);
        });
    }

    /** POST /organization_role/reset?code= */
    async reset(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const row = await this.roles.reset(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), roleCodeOf(reqHandler.getRequest()),
                eventContextOf(reqHandler.getResponse()), this.textLanguage(reqHandler));
            return httpExec.successAction(row, ConstMessagesJson.ORGANIZATION_ROLE_RESET);
        });
    }

    /** DELETE /organization_role/delete?code= */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, httpExec }) => {
            const row = await this.roles.remove(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationRole"), roleCodeOf(reqHandler.getRequest()),
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(row, ConstMessagesJson.ORGANIZATION_ROLE_DELETED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}

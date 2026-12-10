import { HttpAction} from "@TenshiJS/index";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { UserRepository, User} from "@TenshiJS/builtin/user";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { actorOf, canManageLevel } from "@TenshiJS/rbac/RoleGuard";
import { memoryListOf } from "@TenshiJS/helpers/RequestParams";
import { requestLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { ROLE_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { roleToResponse } from "@TenshiJS/builtin/role/dtos/RoleDTO";

/**
 * GET /role/get_all (the route of Tenshi 1.x): the roles with their id, name and code. Since phase
 * A2a they are the roles of the database; GET /roles answers more about each one. Like GET /roles it lists only the roles of a level
 * lower than the caller's (the super admin sees all).
 */
export default class RoleController extends GenericController{

    constructor() {
        super(User, new UserRepository);
    }

    async getAll(reqHandler: RequestHandler){

        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

        try{
            const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData;
            if(await this.validateRole(reqHandler,  jwtData?.role, ConstFunctions.GET_ALL, httpExec) !== true){ return; }

            const actor = await actorOf(jwtData);
            const visible = (await getPermissionService().roles()).filter(role => canManageLevel(actor, role.level));
            // The names come in the language of the request, like in GET /roles
            reqHandler.getResponse().vary("Accept-Language");
            const language = requestLanguage(reqHandler.getRequest().headers?.["accept-language"]);
            const { rows, pagination } = memoryListOf(reqHandler.getRequest(), visible.map(role => roleToResponse(role, language)), ROLE_LIST);
            return httpExec.successAction(rows.map(role => ({ id: role.id, name: role.name, code: role.code })), ConstHTTPRequest.GET_ALL_SUCCESS, pagination);

        }catch(error : any){
            return await httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }
}

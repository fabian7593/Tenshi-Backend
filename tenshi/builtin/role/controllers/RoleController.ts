import { HttpAction} from "@TenshiJS/index";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { UserRepository, User} from "@TenshiJS/builtin/user";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";

/**
 * GET /role/get_all (the route of Tenshi 1.x): the roles with their id, name and code. Since phase
 * A2a they are the roles of the database; GET /roles answers more about each one.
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

            const roles = (await getPermissionService().roles()).map(role => ({ id: role.id, name: role.name, code: role.code }));
            return httpExec.successAction(roles, ConstHTTPRequest.GET_ALL_SUCCESS);

        }catch(error : any){
            return await httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }
}

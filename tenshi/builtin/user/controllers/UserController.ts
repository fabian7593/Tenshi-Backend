import { GenericController, RequestHandler} from "@TenshiJS/modules/index";
import { UserRepository, User} from "@TenshiJS/builtin/user";
import { ConstGeneral, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import UserSessionRepository from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { answerRuleError } from "@TenshiJS/errors/answerRuleError";
import { UserScope, UserService } from "@TenshiJS/builtin/user/services/UserService";
import { USER_RULES } from "@TenshiJS/builtin/user/utils/UserErrorRules";

/*
    The accounts (routes in UserRoutes.ts): edit, add and delete, with the rules of the levels of the
    roles. The controller reads the request, calls UserService (where the rules are) and answers; a
    refusal is a UserRuleError (USER_RULES) or a RoleRuleError of the guard (ROLE_RULES).
*/
export default class UserController extends GenericController{

    private readonly accounts: UserService;

    constructor(sessions: UserSessionRepository = new UserSessionRepository()) {
        super(User, new UserRepository);
        this.accounts = new UserService(this.getRepository() as UserRepository, this.getService(), sessions);
    }

    /** The logical delete and the filters of the route. */
    private scopeOf(reqHandler: RequestHandler): UserScope {
        return { logicalDelete: reqHandler.getLogicalDelete(), filters: reqHandler.getFilters() };
    }

    /** The answer of an error: a rule of the accounts or of the roles, else the database error (500 with a reference). */
    private async answerError(error: unknown, httpExec: HttpAction, jwtData: JWTObject | null, reqHandler: RequestHandler): Promise<any> {
        return (await answerRuleError(httpExec, error, [USER_RULES, ROLE_RULES])) ?? await httpExec.databaseError(error, jwtUserId(jwtData),
            reqHandler.getMethod(), this.getControllerName());
    }

    /** PUT /user/edit[?id=]: the own profile, or another account below the level of the actor. */
    async update(reqHandler: RequestHandler) : Promise<any>{
        return this.getService().updateService(reqHandler, async (jwtData, httpExec) => {
            const queryId = reqHandler.getRequest().query[ConstGeneral.ID];
            const userBody: any = reqHandler.getAdapter().entityFromPutBody();
            try {
                const user = await this.accounts.update(reqHandler, jwtData, queryId, userBody, this.scopeOf(reqHandler));
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(user), ConstHTTPRequest.UPDATE_SUCCESS);
            } catch (error) {
                return this.answerError(error, httpExec, jwtData, reqHandler);
            }
        });
    }

    /** POST /user/add: the new account gets a role below the level of the actor (the super admin: any). */
    async insert(reqHandler: RequestHandler) : Promise<any>{
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) => {
            const userBody = reqHandler.getAdapter().entityFromPostBody();
            try {
                const user = await this.accounts.create(reqHandler, jwtData!, userBody);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(user), ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error) {
                return this.answerError(error, httpExec, jwtData, reqHandler);
            }
        });
    }

    /** DELETE /user/delete?id= (logical): an account below the level of the actor; its sessions end. */
    async delete(reqHandler: RequestHandler): Promise<any> {
        return this.getService().deleteService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                const deleted = await this.accounts.remove(reqHandler, jwtData, id, this.scopeOf(reqHandler));
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(deleted), ConstHTTPRequest.DELETE_SUCCESS);
            } catch (error) {
                return this.answerError(error, httpExec, jwtData, reqHandler);
            }
        });
    }
}

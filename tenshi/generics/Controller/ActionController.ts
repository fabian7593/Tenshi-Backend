import { EntityTarget } from "typeorm";
import GenericController from "tenshi/generics/Controller/GenericController";
import { RequestHandler } from "tenshi/generics/index";
import HttpAction from "tenshi/helpers/HttpAction";
import JWTObject from "tenshi/objects/JWTObject";
import { ConstMessagesJson } from "tenshi/consts/Const";
import { isSuperAdminRole } from "tenshi/generics/Validation/GenericValidation";
import { runRequestTransaction } from "tenshi/generics/RequestHandler/RequestTransaction";
import IGenericRepository from "tenshi/generics/Repository/IGenericRepository";
import IGenericService from "tenshi/generics/Services/IGenericService";
import { answerRuleErrorOrGeneral, RuleTable } from "tenshi/errors/answerRuleError";
import type { Language } from "tenshi/i18n/Languages";
import { requestLanguage } from "tenshi/i18n/ActiveLanguages";

/** The user of the request, as the services of the modules see it. */
export interface RequestViewer {
    userId: string;
    role: string | null;
    isAdmin: boolean;
    /** The scope of the permission of the route: "own" = only the rows of the user */
    scope: "own" | "all";
}

/** What run() gives to the work of a route. */
export interface ActionContext {
    jwt: JWTObject;
    viewer: RequestViewer;
    httpExec: HttpAction;
}

/*
    A controller for routes that are actions (pay, cancel, ping...) rather than the generic CRUD of an
    entity. Every action goes through run():

        async cancel(reqHandler) {
            return this.run(reqHandler, ConstFunctions.UPDATE, async ({ viewer, httpExec }) => { ... });
        }

      1. a JWT is required (401 without one);
      2. when the route validates roles (isValidateRole(module)), the role must have the permission
         "<module>.<action>" (403 otherwise); a route built with requirePermission("x.y") needs that
         permission instead. [action] null = the route is about the user's own data and needs no
         module (like the privacy routes). viewer.scope says whether the role has every row ("all")
         or only its own ("own"); a route built with requireCredits(n) needs n available AI
         credits (402 otherwise); one built with spendCredits(code) reserves the price of the action
         (402 otherwise) and charges it when the answer is < 400; one built with spendQuota(metric)
         counts against the limit of the plan (402 or 429 otherwise) when the answer is < 400;
      3. any error thrown by the work is answered by answerError() of the controller, which maps the
         errors of its module to the right status (and a general error for anything else);
      4. a route built with .transactional() runs all of it in one database transaction.
*/
export default abstract class ActionController extends GenericController {

    /** [repository] and [service] are optional: a generated controller gives its own (CRUD plus actions). */
    constructor(entity: EntityTarget<any>, repository: IGenericRepository | null = null, service?: IGenericService) {
        super(entity, repository, service);
    }

    protected httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    /**
     * The language of the texts a person reads in this answer: the one of Accept-Language, as GET /permissions does. The answer says that it
     * depends on it (Vary), so a browser or a proxy that keeps it has one copy per language.
     */
    protected textLanguage(reqHandler: RequestHandler): Language {
        reqHandler.getResponse().vary("Accept-Language");
        return requestLanguage(reqHandler.getRequest().headers?.["accept-language"]);
    }

    protected async run(reqHandler: RequestHandler, action: string | null, work: (context: ActionContext) => Promise<unknown>): Promise<any> {
        // A route built with .transactional(): the whole action is one transaction (RequestTransaction.ts)
        return runRequestTransaction(reqHandler, () => this.runAction(reqHandler, action, work));
    }

    private async runAction(reqHandler: RequestHandler, action: string | null, work: (context: ActionContext) => Promise<unknown>): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const jwt: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            if (!jwt || jwt.id === undefined || jwt.id === null) {
                return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
            }
            if ((action !== null && reqHandler.getRoleValidation()) || reqHandler.getRequiredPermission() !== null || reqHandler.getRequiredCredits() !== null ||
                reqHandler.getCreditAction() !== null || (reqHandler.getSpentQuota?.() ?? null) !== null) {
                if ((await this.validateRole(reqHandler, jwt.role, action ?? "", httpExec)) !== true) return;
            }
            const viewer: RequestViewer = {
                userId: String(jwt.id), role: jwt.role ?? null, isAdmin: isSuperAdminRole(jwt.role),
                scope: reqHandler.getPermissionScope() === "own" ? "own" : "all",
            };
            return await work({ jwt, viewer, httpExec });
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /**
     * The usual answerError() of a module: a rule error gets the status of its table (see
     * answerRuleError), anything else is a general error (500 with a reference, details in the log).
     */
    protected async answerRules(reqHandler: RequestHandler, error: unknown, tables: RuleTable | RuleTable[], userId: string | null = null): Promise<any> {
        return answerRuleErrorOrGeneral(this.httpExec(reqHandler), error, tables, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId });
    }

    /** The answer of an error of the work (each module maps its own errors). */
    protected abstract answerError(reqHandler: RequestHandler, error: unknown): Promise<any> | any;
}

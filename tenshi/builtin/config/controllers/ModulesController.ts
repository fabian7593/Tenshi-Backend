import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { listModuleStates } from "@TenshiJS/modules/ModuleStateRepository";
import { moduleSummaries } from "@TenshiJS/modules/ModuleSummary";

/*
    GET /app/modules (see ModulesRoutes.ts): every module of the application, on or off, for the
    read-only Modules screen of the super admin. Nothing here changes a module: MODULES of
    tenshi-config.json does.
*/
export default class ModulesController extends ActionController {

    constructor() {
        super(AuditLog);
    }

    /** GET /app/modules -> { modules: [{ name, description, core, state, depends_on, has_data, since }] } */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const dataSource = await Database.getInstance();
            // A database without tenshi_modules yet (a fresh install before its first start) still answers the list
            const states = await listModuleStates(dataSource).catch(() => []);
            const modules = moduleSummaries(moduleRegistry, ConfigManager.getInstance().getConfig(), states);
            return httpExec.successAction({ modules }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}

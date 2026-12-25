import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstStatusJson } from "@TenshiJS/consts/Const";
import { UnitDynamicCentral } from "@TenshiJS/entity/UnitDynamicCentral";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { UdcListService, UdcRuleError } from "@TenshiJS/builtin/udc/services/UdcListService";

/*
    The lists of options as people use them (see UdcListService.ts); the CRUD of their rows is UdcController.
*/

const UDC_RULES: RuleTable = {
    errorClass: UdcRuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND },
    otherwise: ConstStatusJson.VALIDATIONS,
};

export default class UdcListController extends ActionController {

    constructor(private readonly udc: UdcListService = new UdcListService()) {
        super(UnitDynamicCentral);
    }

    /** GET /udc/lists */
    async lists(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction(await this.udc.lists(this.textLanguage(reqHandler)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /udc/options?type= */
    async options(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const type = String(reqHandler.getRequest().query.type ?? "").slice(0, 100);
            return httpExec.successAction(await this.udc.options(type, this.textLanguage(reqHandler)), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** PUT /udc/order { type, ids } */
    async order(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const { type, ids } = reqHandler.getRequest().body ?? {};
            if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => !Number.isInteger(id))) {
                throw new UdcRuleError("invalid", "ids must be a list of at most 1000 ids").withFields(fieldError("ids", "invalid"));
            }
            await this.udc.order(String(type ?? ""), ids);
            return httpExec.successAction({ type, ids }, ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, UDC_RULES);
    }
}

import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { CreditActionPrice } from "@TenshiJS/entity/CreditActionPrice";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import CreditActionPriceDTO from "@TenshiJS/builtin/credits/dtos/CreditActionPriceDTO";
import { CreditActionPriceAdminService } from "@TenshiJS/builtin/credits/services/CreditActionPriceAdminService";
import { parseActionPriceBody, rowIdOf } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { CREDIT_RULES } from "@TenshiJS/builtin/credits/utils/CreditErrorRules";

/** 2.1p.2: the admin routes of the prices of the actions (see CreditActionPriceRoutes.ts). The rules are in CreditActionPriceAdminService. */
export default class CreditActionPriceController extends ActionController {

    constructor(private readonly prices: CreditActionPriceAdminService = new CreditActionPriceAdminService()) {
        super(CreditActionPrice);
    }

    private dto(reqHandler: RequestHandler): CreditActionPriceDTO {
        return reqHandler.getAdapter() as CreditActionPriceDTO;
    }

    /** GET /credit_action_price/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entitiesToResponse(await this.prices.list()), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /credit_action_price/get?id= */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.prices.find(rowIdOf(reqHandler.getRequest()))), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** PUT /credit_action_price/edit?id= { credits?, name?, description?, translations?, is_active? } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.prices.update(id, parseActionPriceBody(reqHandler.getRequest().body), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.prices.find(id)), "CREDIT_ACTION_PRICE_UPDATED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, CREDIT_RULES);
    }
}

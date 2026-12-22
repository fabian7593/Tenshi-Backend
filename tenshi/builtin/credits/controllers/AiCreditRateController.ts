import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import AiCreditRateDTO from "@TenshiJS/builtin/credits/dtos/AiCreditRateDTO";
import { AiCreditRateAdminService } from "@TenshiJS/builtin/credits/services/AiCreditRateAdminService";
import { parseRateBody, rowIdOf } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { CREDIT_RULES } from "@TenshiJS/builtin/credits/utils/CreditErrorRules";

/** The admin routes of the rates of the models (see AiCreditRateRoutes.ts). The rules are in AiCreditRateAdminService. */
export default class AiCreditRateController extends ActionController {

    constructor(private readonly rates: AiCreditRateAdminService = new AiCreditRateAdminService()) {
        super(AiCreditRate);
    }

    private dto(reqHandler: RequestHandler): AiCreditRateDTO {
        return reqHandler.getAdapter() as AiCreditRateDTO;
    }

    /** GET /ai_credit_rate/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entitiesToResponse(await this.rates.list()), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /ai_credit_rate/options: the providers and the models the editor offers (the same permission as the list) */
    async options(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction({ providers: await this.rates.options() }, ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /ai_credit_rate/get?id= */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.rates.find(rowIdOf(reqHandler.getRequest()))), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** POST /ai_credit_rate/add */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const id = await this.rates.create(parseRateBody(reqHandler.getRequest().body, true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.rates.find(id)), "AI_CREDIT_RATE_CREATED");
        });
    }

    /** PUT /ai_credit_rate/edit?id= */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.rates.update(id, parseRateBody(reqHandler.getRequest().body, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.rates.find(id)), "AI_CREDIT_RATE_UPDATED");
        });
    }

    /** DELETE /ai_credit_rate/delete?id= (never the default "*" / "*") */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.rates.remove(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, deleted: true }, "AI_CREDIT_RATE_DELETED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, CREDIT_RULES);
    }
}

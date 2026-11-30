import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import CreditPackDTO from "@TenshiJS/builtin/credits/dtos/CreditPackDTO";
import { CreditPackAdminService } from "@TenshiJS/builtin/credits/services/CreditPackAdminService";
import { parsePackBody, rowIdOf } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { CREDIT_RULES } from "@TenshiJS/builtin/credits/utils/CreditErrorRules";

/** The admin routes of the packs of credits (see CreditPackRoutes.ts). The rules are in CreditPackAdminService. */
export default class CreditPackController extends ActionController {

    constructor(private readonly packs: CreditPackAdminService = new CreditPackAdminService()) {
        super(CreditPack);
    }

    private dto(reqHandler: RequestHandler): CreditPackDTO {
        return reqHandler.getAdapter() as CreditPackDTO;
    }

    /** GET /credit_pack/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entitiesToResponse(await this.packs.list(false)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /credit_pack/get?id= */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.packs.find(rowIdOf(reqHandler.getRequest()))), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** POST /credit_pack/add */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const id = await this.packs.create(parsePackBody(reqHandler.getRequest().body, true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.packs.find(id)), "CREDIT_PACK_CREATED");
        });
    }

    /** PUT /credit_pack/edit?id= */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.packs.update(id, parsePackBody(reqHandler.getRequest().body, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.packs.find(id)), "CREDIT_PACK_UPDATED");
        });
    }

    /** DELETE /credit_pack/delete?id= (logical: the payments that bought it keep it) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.packs.remove(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, deleted: true }, "CREDIT_PACK_DELETED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, CREDIT_RULES);
    }
}

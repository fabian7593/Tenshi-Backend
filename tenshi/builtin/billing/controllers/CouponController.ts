import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { Coupon } from "@TenshiJS/entity/Coupon";
import { memoryListOf } from "@TenshiJS/helpers/RequestParams";
import { COUPON_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import CouponDTO from "@TenshiJS/builtin/billing/dtos/CouponDTO";
import { CouponAdminService } from "@TenshiJS/builtin/billing/services/CouponAdminService";
import { parseCouponBody } from "@TenshiJS/builtin/billing/validations/CouponValidations";
import { rowIdOf } from "@TenshiJS/builtin/billing/validations/PlanValidations";
import { BILLING_ADMIN_RULES } from "@TenshiJS/builtin/billing/utils/BillingErrorRules";

/** The admin routes of the coupons (see CouponRoutes.ts). The rules are in CouponAdminService. */
export default class CouponController extends ActionController {

    constructor(private readonly coupons: CouponAdminService = new CouponAdminService()) {
        super(Coupon);
    }

    private dto(reqHandler: RequestHandler): CouponDTO {
        return reqHandler.getAdapter() as CouponDTO;
    }

    /** GET /coupon/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const { rows, pagination } = memoryListOf(reqHandler.getRequest(), this.dto(reqHandler).entitiesToResponse(await this.coupons.list()), COUPON_LIST);
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, pagination);
        });
    }

    /** GET /coupon/get?id= */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) =>
            httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.coupons.find(rowIdOf(reqHandler.getRequest()))), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** POST /coupon/add */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const id = await this.coupons.create(parseCouponBody(reqHandler.getRequest().body, true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.coupons.find(id)), "COUPON_CREATED");
        });
    }

    /** PUT /coupon/edit?id= */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.coupons.update(id, parseCouponBody(reqHandler.getRequest().body, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.coupons.find(id)), "COUPON_UPDATED");
        });
    }

    /** POST /coupon/archive?id= */
    async archive(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.coupons.archive(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(this.dto(reqHandler).entityToResponse(await this.coupons.find(id)), "COUPON_ARCHIVED");
        });
    }

    /** DELETE /coupon/delete?id= (only a coupon nobody redeemed) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            await this.coupons.remove(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, deleted: true }, "COUPON_DELETED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, BILLING_ADMIN_RULES);
    }
}

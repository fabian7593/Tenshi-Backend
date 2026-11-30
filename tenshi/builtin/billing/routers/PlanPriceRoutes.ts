import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PlanController from "@TenshiJS/builtin/billing/controllers/PlanController";

/** Permission module of the admin routes of the prices: plan_price.create, plan_price.update... */
export const PLAN_PRICE_MODULE = "PLAN_PRICE";

/**
 * The prices of the plans (; made with the generator of automation/, then adapted: no bulk
 * routes). Amounts are whole numbers of minor units (700 = 7.00). A price that was already used by a
 * subscription or a payment is never edited nor deleted: archive it and create another (both live
 * side by side; the subscriptions on the old one keep it). Every change is audited.
 *
 *   POST   /plan_price/add        { plan_id, type: recurring | lifetime | prepaid, amount, currency,
 *                                   interval?: day | week | month | year, interval_count?, period_count?
 *                                   (prepaid), trial_days?, provider_price_ids?, sort_order? }      (plan_price.create)
 *   PUT    /plan_price/edit?id=   the same fields, only while nobody used it (409 otherwise)        (plan_price.update)
 *   POST   /plan_price/archive?id=  not sold any more                                               (plan_price.update)
 *   DELETE /plan_price/delete?id=   only a price nobody used                                        (plan_price.delete)
 *
 * The prices are listed with their plan (GET /plan/get_all, GET /plan/get?id=).
 */
class PlanPriceRoutes extends GenericRoutes {

    constructor() {
        super(new PlanController(), "/plan_price");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        // No adapter: PlanValidations reads the body and the answers come from the catalog (PlanController)
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(PLAN_PRICE_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as PlanController;

        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().createPrice(this.handler(req, res, "insertPlanPrice")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().updatePrice(this.handler(req, res, "updatePlanPrice")));
        this.router.post(`${base}/archive`, (req: Request, res: Response) => controller().archivePrice(this.handler(req, res, "archivePlanPrice")));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().removePrice(this.handler(req, res, "deletePlanPrice")));
    }
}

export default PlanPriceRoutes;

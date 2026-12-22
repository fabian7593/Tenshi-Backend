import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PlanController from "@TenshiJS/builtin/billing/controllers/PlanController";
import { DELETED, PLAN_PRICE_ADMIN, PRICE_CREATE_BODY, PRICE_EDIT_BODY } from "@TenshiJS/builtin/billing/BillingSchemas";

/* The examples of the answers of these routes (the mock servers and the contract tests of a client use them). Amounts are minor units. */
const PRICE = {
    id: 12, plan_id: 3, type: "recurring", amount: 700, amount_display: "7.00", per_seat: false, currency: "USD", interval: "month", interval_count: 1, period_count: null,
    trial_days: 7, provider_price_ids: { stripe: "price_1Abc" }, status: "active", sort_order: 0,
};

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
 *                                   (prepaid), per_seat? (2.1r: the amount is of one person), trial_days?,
 *                                   provider_price_ids?, sort_order? }                              (plan_price.create)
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

        this.describe("post", `${base}/add`, { summary: "Create a price of a plan (amounts in minor units)", body: PRICE_CREATE_BODY,
                                               description: "per_seat: true makes the amount the price of ONE person each period: the company buys a number of seats and pays amount x seats (2.1r). It needs multi-tenant mode " +
                                                   "with TENANCY.SEATS on, is never a lifetime price, and answers 400 with data.errors (per_seat) otherwise. With it, the limit members of the plan is the number of seats bought. The amount is in the currency of the project (PAYMENTS.CURRENCY, billing.currency of GET /app/capabilities): currency may be left out, and another one answers 400 with data.errors (currency, invalid, params.currency).",
                                               example: { plan_id: 3, type: "recurring", amount: 700, interval: "month", interval_count: 1, trial_days: 7 },
                                               response: PLAN_PRICE_ADMIN, responseExample: PRICE });
        this.describe("put", `${base}/edit`, { summary: "Edit a price nobody used yet (409 otherwise: archive it and create another)", body: PRICE_EDIT_BODY,
                                              example: { type: "recurring", amount: 800, interval: "month" }, response: PLAN_PRICE_ADMIN, responseExample: PRICE });
        this.describe("post", `${base}/archive`, { noBody: true, summary: "Stop selling a price (its subscriptions keep it)", response: PLAN_PRICE_ADMIN, responseExample: { ...PRICE, status: "archived" } });
        this.describe("delete", `${base}/delete`, { summary: "Delete a price nobody used (409 otherwise: archive it)", response: DELETED, responseExample: { id: 12, deleted: true } });
    }
}

export default PlanPriceRoutes;

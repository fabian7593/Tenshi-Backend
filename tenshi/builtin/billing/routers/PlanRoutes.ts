import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PlanController from "@TenshiJS/builtin/billing/controllers/PlanController";
import { PLAN_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the admin routes of the plans: plan.get_all, plan.create, plan.update... */
export const PLAN_MODULE = "PLAN";

/**
 * The plans of the platform (; made with the generator of automation/, then adapted: the
 * bulk routes are not offered, they would skip the rules and the audit). The plans are shared by
 * every organization. Every change is audited (plan.created, plan.updated, plan.archived, plan.deleted).
 *
 *   GET    /plan/get_all          every plan (also archived and private) with every price   (plan.get_all)
 *   GET    /plan/get?id=          one plan                                                   (plan.get_by_id)
 *   POST   /plan/add              { code, name, description?, is_public?, is_default?, sort_order?,
 *                                   limits?: { metric: n }, features?: [..], credits?: { ai: n } }  (plan.create)
 *   PUT    /plan/edit?id=         the same fields but the code (which never changes)         (plan.update)
 *   POST   /plan/archive?id=      not sold any more; its subscriptions keep it                (plan.update)
 *   DELETE /plan/delete?id=       only a plan nobody used (409 otherwise: archive it)         (plan.delete)
 *
 * The prices are /plan_price (PlanPriceRoutes.ts). The public list is GET /plans (BillingRoutes.ts).
 */
class PlanRoutes extends GenericRoutes {

    constructor() {
        super(new PlanController(), "/plan");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        // No adapter: PlanValidations reads the body and the answers come from the catalog (PlanController)
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(PLAN_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as PlanController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getPlans")));
        this.describe("get", `${base}/get_all`, { summary: "Every plan (also archived and private ones) with its prices", list: PLAN_LIST });
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getPlanById")));
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertPlan")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updatePlan")));
        this.router.post(`${base}/archive`, (req: Request, res: Response) => controller().archive(this.handler(req, res, "archivePlan")));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deletePlan")));
    }
}

export default PlanRoutes;

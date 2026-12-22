import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PlanController from "@TenshiJS/builtin/billing/controllers/PlanController";
import { PLAN_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { DELETED, PLAN_ADMIN, PLAN_CREATE_BODY, PLAN_EDIT_BODY, PLAN_OPTIONS } from "@TenshiJS/builtin/billing/BillingSchemas";

/* The examples of the answers of these routes (the mock servers and the contract tests of a client use them). Amounts are minor units. */
const PRICE = {
    id: 12, plan_id: 3, type: "recurring", amount: 700, amount_display: "7.00", per_seat: false, currency: "USD", interval: "month", interval_count: 1, period_count: null,
    trial_days: 7, provider_price_ids: { stripe: "price_1Abc" }, status: "active", sort_order: 0,
};
const PLAN = {
    id: 3, code: "pro", name: "Pro", description: "For small teams", translations: { es: { description: "Para equipos pequeños" }, ja: { name: "プロ", description: "小さなチーム向け" } }, price: 700, price_display: "7.00", per_seat: false, currency: "USD", interval: "month", trial_days: 7,
    prices: [PRICE], features: ["branding"], limits: [{ metric: "members", limit: 10, period: "lifetime" }, { metric: "exports_per_month", limit: 100, period: "month" }], credits: [{ type: "ai", credits: 100 }],
    is_default: false, is_public: true, status: "active", sort_order: 1,
};

const OPTIONS = {
    groups: [{ key: "company", name: "The company and its brand" }, { key: "app", name: "Of your app" }],
    features: [
        { code: "branding", name: "Its logo and its colors", description: "The company sees the app with its logo, its color and its name.", group: "company", declared: true, available: true },
        { code: "priority_support", name: "Priority support", description: null, group: "app", declared: false, available: true },
    ],
    limits: [{ metric: "members", period: "lifetime", name: "People in the company", description: "Members and pending invitations count together.", group: "company", declared: true, available: true,
               when_empty: "unlimited", default_value: null, max: null }],
    credit_types: [{ type: "ai", name: "AI credits", description: "What the AI spends each time it answers or works.", group: "ai", declared: true, available: true }],
};

/** Permission module of the admin routes of the plans: plan.get_all, plan.create, plan.update... */
export const PLAN_MODULE = "PLAN";

/**
 * The plans of the platform (; made with the generator of automation/, then adapted: the
 * bulk routes are not offered, they would skip the rules and the audit). The plans are shared by
 * every organization. Every change is audited (plan.created, plan.updated, plan.archived, plan.deleted).
 *
 *   GET    /plan/get_all          every plan (also archived and private) with every price   (plan.get_all)
 *   GET    /plan/get?id=          one plan                                                   (plan.get_by_id)
 *   GET    /plan/options          what a plan can include, by name (PlanOptions.ts)            (plan.get_all)
 *   POST   /plan/add              { code, name, description?, translations?, is_public?, is_default?, sort_order?,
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

    /** GET /plan/options reads the same catalog as the list: the permission of the list opens it. */
    private optionsHandler(req: Request, res: Response): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod("getPlanOptions").requirePermission("plan.get_all").build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as PlanController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getPlans")));
        this.describe("get", `${base}/get_all`, {
            summary: "Every plan (also archived and private ones) with its prices and how many subscriptions use it", paged: true, list: PLAN_LIST,
            response: { type: "array", items: PLAN_ADMIN }, responseExample: [{ ...PLAN, active_subscribers: 12, trial_subscribers: 3 }],
        });
        this.router.get(`${base}/options`, (req: Request, res: Response) => controller().options(this.optionsHandler(req, res)));
        this.describe("get", `${base}/options`, {
            summary: "What a plan can include, by name: the features, the limits and the kinds of credits",
            description: "The catalog of the editor of plans: what the modules that are on declare (planFeatures, planLimits and creditTypes of defineModule), the flags of FEATURE_FLAGS and "
                + "what a plan already has and nobody declares (declared: false). available: false = the configuration of the project does not use it now. The texts are in the language of "
                + "the request (Accept-Language). Permission plan.get_all.",
            response: PLAN_OPTIONS, responseExample: OPTIONS,
        });
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getPlanById")));
        this.describe("get", `${base}/get`, { summary: "One plan with every price", response: PLAN_ADMIN, responseExample: { ...PLAN, active_subscribers: 12, trial_subscribers: 3 } });
        this.describe("post", `${base}/add`, { summary: "Create a plan", body: PLAN_CREATE_BODY, example: { code: "pro", name: "Pro", description: "For small teams", is_public: true, limits: { members: 10, exports_per_month: 100 }, features: ["branding"], credits: { ai: 100 } },
                                               response: PLAN_ADMIN, responseExample: PLAN });
        this.describe("put", `${base}/edit`, { summary: "Edit a plan (its code never changes)", body: PLAN_EDIT_BODY, example: { name: "Pro", translations: { es: { description: "Para equipos pequeños" } }, is_public: true },
                                              response: PLAN_ADMIN, responseExample: PLAN });
        this.describe("post", `${base}/archive`, { noBody: true, summary: "Stop selling a plan (its subscriptions keep it)", response: PLAN_ADMIN, responseExample: { ...PLAN, status: "archived" } });
        this.describe("delete", `${base}/delete`, { summary: "Delete a plan nobody used (409 otherwise: archive it)", response: DELETED, responseExample: { id: 3, deleted: true } });
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertPlan")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updatePlan")));
        this.router.post(`${base}/archive`, (req: Request, res: Response) => controller().archive(this.handler(req, res, "archivePlan")));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deletePlan")));
    }
}

export default PlanRoutes;

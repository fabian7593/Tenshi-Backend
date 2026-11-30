import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { requireQuota } from "@TenshiJS/billing/QuotaMiddleware";
import BillingController from "@TenshiJS/builtin/billing/controllers/BillingController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";

/** Permission module of the admin routes of the subscriptions. */
export const SUBSCRIPTION_MODULE = "SUBSCRIPTION";

/**
 * Plans, subscriptions and quotas.
 *
 *   GET  /plans                         public (no JWT): the plans of PLANS.CATALOG and the payment providers that are on
 *   GET  /me/subscription               the plan and the subscription of the logged-in user
 *   POST /me/subscription { plan_code, provider?, flow?, payment_method_token?, manual_method? }   (Idempotency-Key)
 *                                       starts the payment of the plan (or its free trial): { payment, next_action }
 *   POST /me/subscription/cancel        ends at the end of the current period
 *   POST /me/subscription/change { price_id, provider?, flow?, payment_method_token? }   (Idempotency-Key, B1)
 *                                       upgrade now with the prorated charge; downgrade at the end of the period
 *   POST /me/coupons/redeem { code }    (Idempotency-Key, B1) the next charges are discounted
 *   GET  /me/coupons                    the coupons redeemed by the owner
 *   (B1, multi-tenant: they are of the organization; subscribe, change, cancel and redeem need organization.billing)
 *   GET  /me/usage                      the quotas of the plan: used, remaining, when they reset
 *   GET  /subscriptions?user_id=&status=&plan_code=      admin, module SUBSCRIPTION (GET_ALL)
 *   POST /subscriptions { user_id, plan_code, current_period_end? }   admin: assign a plan (CREATE)
 *   PUT  /subscriptions/:id { plan_code?, current_period_end?, cancel_at_period_end?, status? }   admin (UPDATE)
 *
 *   POST /examples/quota/match          a SAMPLE of requireQuota("matches_per_week", 1): replace it with
 *                                       your own routes (free plan: 2 per week in the development config)
 */
class BillingRoutes extends GenericRoutes {
    constructor() {
        super(new BillingController(), "/subscriptions");
    }

    private handler(req: Request, res: Response, method: string, module: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (module) builder.isValidateRole(module);
        return builder.build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as BillingController;
        const admin = this.getRouterName();

        this.router.get("/plans", (req: Request, res: Response) => controller().plans(this.handler(req, res, "listPlans")));
        this.router.get("/me/subscription", (req: Request, res: Response) => controller().mySubscription(this.handler(req, res, "getMySubscription")));
        this.router.post("/me/subscription", (req: Request, res: Response) => controller().subscribe(this.handler(req, res, "subscribe")));
        this.router.post("/me/subscription/cancel", (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelSubscription")));
        this.router.post("/me/subscription/change", (req: Request, res: Response) => controller().change(this.handler(req, res, "changeSubscription")));
        this.router.post("/me/coupons/redeem", (req: Request, res: Response) => controller().redeemCoupon(this.handler(req, res, "redeemCoupon")));
        this.router.get("/me/coupons", (req: Request, res: Response) => controller().myCoupons(this.handler(req, res, "getMyCoupons")));
        this.router.get("/me/usage", (req: Request, res: Response) => controller().usage(this.handler(req, res, "getMyUsage")));

        this.router.get(admin, (req: Request, res: Response) => controller().list(this.handler(req, res, "listSubscriptions", SUBSCRIPTION_MODULE)));
        this.router.post(admin, (req: Request, res: Response) => controller().assign(this.handler(req, res, "assignSubscription", SUBSCRIPTION_MODULE)));
        this.router.put(`${admin}/:id`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateSubscription", SUBSCRIPTION_MODULE)));

        this.router.post("/examples/quota/match", requireQuota("matches_per_week", 1), (req: Request, res: Response) =>
            controller().quotaExample(this.handler(req, res, "quotaExample")));

        // What the controller reads from the body, and the header that stops a second charge
        const text = { type: "string" };
        this.describe("post", "/me/subscription", {
            summary: "Start the payment of a plan (or its free trial)",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["plan_code"], properties: { plan_code: text, provider: text, flow: text, payment_method_token: text, manual_method: text } },
            example: { plan_code: "pro", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", "/me/subscription/change", {
            summary: "Change the plan: upgrade now (prorated charge) or downgrade at the end of the period",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["price_id"], properties: { price_id: text, provider: text, flow: text, payment_method_token: text } },
            example: { price_id: "{{new_price_id}}", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", "/me/coupons/redeem", {
            summary: "Redeem a coupon: the next charges are discounted",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["code"], properties: { code: text } },
            example: { code: "{{coupon_code}}" },
        });
    }
}

export default BillingRoutes;

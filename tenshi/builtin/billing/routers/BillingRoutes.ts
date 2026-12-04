import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { requireQuota } from "@TenshiJS/billing/QuotaMiddleware";
import BillingController from "@TenshiJS/builtin/billing/controllers/BillingController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { CHANGE_QUOTE, CHANGE_RESULT, MY_SUBSCRIPTION, PLANS_LIST, RESUME_RESULT, SUBSCRIBE_RESULT, SUBSCRIPTION, USAGE } from "@TenshiJS/builtin/billing/BillingSchemas";

/*
    The examples of the answers (the mock servers and the contract tests of a client use them).
    Amounts are minor units (700 = 7.00).
*/
const DATE = "2026-12-01T09:00:00.000Z";
const NEXT_MONTH = "2027-01-01T09:00:00.000Z";
const PRICE_EXAMPLE = { id: 12, type: "recurring", amount: 700, amount_display: "7.00", currency: "USD", interval: "month", interval_count: 1, period_count: null, trial_days: 7, status: "active" };
const PLAN_EXAMPLE = {
    id: 3, code: "pro", name: "Pro", description: "For small teams", price: 700, price_display: "7.00", currency: "USD", interval: "month", trial_days: 7,
    prices: [PRICE_EXAMPLE], features: ["export"], limits: [{ metric: "matches_per_week", limit: 50, period: "week" }], credits: [{ type: "ai", credits: 100 }], is_default: false,
};
const SUBSCRIPTION_EXAMPLE = {
    id: 41, user_id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", plan_code: "pro", status: "active", current_period_start: DATE, current_period_end: NEXT_MONTH,
    cancel_at_period_end: false, canceled_at: null, trial_ends_at: null, past_due_since: null, next_retry_at: null, grace_ends_at: null, renewal_attempts: 0,
    ended_at: null, provider: "stripe", has_saved_payment_method: true, created_date: DATE,
};
const PAYMENT_EXAMPLE = {
    id: 90, reference: "pay_8f3a1c", user_id: SUBSCRIPTION_EXAMPLE.user_id, amount: 700, amount_display: "7.00", currency: "USD", status: "succeeded", flow: "direct",
    provider: "stripe", purpose: "subscription", plan_code: "pro", subscription_id: 41, amount_refunded: 0, failure_reason: null, created_date: DATE, succeeded_at: DATE,
    next_action: { type: "none" },
};
const CHANGE_EXAMPLE = {
    id: 5, subscription_id: 41, from_price_id: 12, to_price_id: 13, kind: "upgrade", status: "applied", effective_at: DATE, credit: 233, charge: 1767, payment_id: 91, created_date: DATE,
};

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
 *   POST /me/subscription/resume        (B2) undoes that cancel while the period has not ended; no payment; 409 if there is nothing to resume
 *   GET  /me/subscription/change/quote?price_id=   (B1) what a change would do, with no side effect (same code as the change)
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
        this.router.post("/me/subscription/resume", (req: Request, res: Response) => controller().resume(this.handler(req, res, "resumeSubscription")));
        this.router.get("/me/subscription/change/quote", (req: Request, res: Response) => controller().quoteChange(this.handler(req, res, "quoteSubscriptionChange")));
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
        this.describe("get", "/plans", {
            summary: "The public plans with their prices, and the payment providers that are on (no login needed)",
            response: PLANS_LIST,
            responseExample: { plans: [PLAN_EXAMPLE], default_plan: "free", payment_providers: [{ name: "stripe", flows: ["direct", "redirect"] }] },
        });
        this.describe("get", "/me/subscription", {
            summary: "The plan and the subscription of the user (of the active organization in multi-tenant mode), with the dates that matter",
            description: "subscription is null when it is on the default plan. trial_ends_at is the end of a free trial; past_due_since, next_retry_at and grace_ends_at " +
                "tell a late subscription when the charge failed, when it is tried again (PLANS.RETRY_DAYS) and until when it keeps working (PLANS.GRACE_DAYS).",
            response: MY_SUBSCRIPTION,
            responseExample: { plan: PLAN_EXAMPLE, subscription: SUBSCRIPTION_EXAMPLE },
        });
        this.describe("post", "/me/subscription", {
            summary: "Start the payment of a plan (or its free trial)",
            response: SUBSCRIBE_RESULT,
            responseExample: { payment: PAYMENT_EXAMPLE, next_action: { type: "none" }, subscription: SUBSCRIPTION_EXAMPLE },
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["plan_code"], properties: { plan_code: text, provider: text, flow: text, payment_method_token: text, manual_method: text } },
            example: { plan_code: "pro", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", "/me/subscription/cancel", {
            summary: "Cancel at the end of the current period (the plan works until then; nothing is refunded)",
            response: SUBSCRIPTION,
            responseExample: { ...SUBSCRIPTION_EXAMPLE, cancel_at_period_end: true, canceled_at: DATE },
        });
        this.describe("post", "/me/subscription/resume", {
            response: RESUME_RESULT,
            responseExample: { ...SUBSCRIPTION_EXAMPLE, resumed: true },
            summary: "Undo the scheduled cancel of the subscription (while its period has not ended); no payment is made",
            description: "The subscription renews as before. 409 when there is nothing to resume (no current subscription, or its period already ended) " +
                "or the organization has a closing scheduled. A subscription that is not set to end answers 200 with resumed false (safe to retry). " +
                "Multi-tenant: needs organization.billing.",
        });
        this.describe("get", "/me/subscription/change/quote", {
            summary: "What a change of plan would do (up or down, what is charged now, the credit, the dates), changing nothing",
            description: "Query price_id is the new price. It uses the same code as POST /me/subscription/change, so charge_now is what the change charges. " +
                "applies is now (an upgrade, or a downgrade when PLANS.DOWNGRADE_AT_PERIOD_END is false) or period_end (a downgrade waits for the end of the period).",
            query: { price_id: { type: "integer", description: "The id of the new price (GET /plans)" } },
            response: CHANGE_QUOTE,
            responseExample: {
                kind: "upgrade", applies: "now", in_trial: false, from_price_id: 12, to_price_id: 13, to_plan_code: "business", currency: "USD", current_amount: 700,
                new_amount: 2000, credit: 233, charge_now: 1767, leftover_credit: 0, charge_now_display: "17.67", credit_display: "2.33",
                effective_at: DATE, new_period_start: DATE, new_period_end: NEXT_MONTH,
            },
        });
        this.describe("post", "/me/subscription/change", {
            summary: "Change the plan: upgrade now (prorated charge) or downgrade at the end of the period",
            headers: IDEMPOTENCY_KEY_HEADERS,
            response: CHANGE_RESULT,
            responseExample: { change: CHANGE_EXAMPLE, subscription: { ...SUBSCRIPTION_EXAMPLE, plan_code: "business" }, payment: { ...PAYMENT_EXAMPLE, purpose: "change", amount: 1767, amount_display: "17.67" }, next_action: { type: "none" } },
            body: { type: "object", required: ["price_id"], properties: { price_id: text, provider: text, flow: text, payment_method_token: text } },
            example: { price_id: "{{new_price_id}}", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("get", "/me/usage", {
            summary: "The quotas of the plan: the limit, what is used, what is left and when it resets",
            response: USAGE,
            responseExample: { plan: "pro", metrics: [{ metric: "matches_per_week", period: "week", limit: 50, used: 12, remaining: 38, resets_at: NEXT_MONTH }] },
        });
        this.describe("get", admin, {
            summary: "Every subscription (admin), filtered by user_id, status or plan_code",
            response: { type: "array", items: SUBSCRIPTION },
            responseExample: [SUBSCRIPTION_EXAMPLE],
        });
        this.describe("post", admin, { summary: "Assign a plan to a user without a payment (admin)", response: SUBSCRIPTION, responseExample: SUBSCRIPTION_EXAMPLE });
        this.describe("put", `${admin}/:id`, { summary: "Change the plan, the end of the period, the cancel at period end or the status of a subscription (admin)", response: SUBSCRIPTION, responseExample: SUBSCRIPTION_EXAMPLE });
        this.describe("post", "/me/coupons/redeem", {
            summary: "Redeem a coupon: the next charges are discounted",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["code"], properties: { code: text } },
            example: { code: "{{coupon_code}}" },
        });
    }
}

export default BillingRoutes;

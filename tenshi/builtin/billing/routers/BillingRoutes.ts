import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import type { NextFunction } from "express";
import { requireQuota } from "@TenshiJS/billing/QuotaMiddleware";
import BillingController from "@TenshiJS/builtin/billing/controllers/BillingController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { MAX_SEATS } from "@TenshiJS/billing/SeatPricing";
import {
    ASSIGN_SUBSCRIPTION_BODY, BILLING_DETAILS, CANCEL_SUBSCRIPTION_BODY, CHANGE_QUOTE, CHANGE_RESULT, COUPON_QUOTE, COUPON_REDEMPTION, CURRENT_SUBSCRIPTION, MY_COUPONS, PURCHASE_QUOTE,
    MY_SUBSCRIPTION, PLAN_FIT, PLAN_INTENT, PLAN_INTENT_BODY, PLANS_LIST, RESUME_RESULT, RETURN_HOST, SEATS_BODY, SUBSCRIBE_BODY, SUBSCRIBE_RESULT, SUBSCRIPTION, SUBSCRIPTION_METRICS, SUBSCRIPTION_ROW, UPDATE_SUBSCRIPTION_BODY, USAGE,
} from "@TenshiJS/builtin/billing/BillingSchemas";
/*
    The examples of the answers (the mock servers and the contract tests of a client use them).
    Amounts are minor units (700 = 7.00).
*/
const DATE = "2026-12-01T09:00:00.000Z";
const HALF_MONTH = "2026-12-16T21:00:00.000Z";
const NEXT_MONTH = "2027-01-01T09:00:00.000Z";
const PRICE_EXAMPLE = { id: 12, type: "recurring", amount: 700, amount_display: "7.00", per_seat: false, currency: "USD", interval: "month", interval_count: 1, period_count: null, trial_days: 7, status: "active" };
const PLAN_EXAMPLE = {
    id: 3, code: "pro", name: "Pro", description: "For small teams", price: 700, price_display: "7.00", per_seat: false, currency: "USD", interval: "month", trial_days: 7,
    prices: [PRICE_EXAMPLE], features: ["branding"], limits: [{ metric: "members", limit: 10, period: "lifetime" }, { metric: "exports_per_month", limit: 100, period: "month" }], credits: [{ type: "ai", credits: 100 }], is_default: false,
};
const SUBSCRIPTION_EXAMPLE = {
    id: 41, user_id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", plan_code: "pro", quantity: null, status: "active", current_period_start: DATE, current_period_end: NEXT_MONTH,
    cancel_at_period_end: false, canceled_at: null, trial_ends_at: null, past_due_since: null, next_retry_at: null, grace_ends_at: null, renewal_attempts: 0,
    ended_at: null, provider: "stripe", has_saved_payment_method: true, renews_automatically: true, renewal_notice_at: null, complimentary: false, ends_at: null, created_date: DATE,
};
/** The 409 every route that starts a payment can answer while another payment of the owner has no clear answer yet. */
const BEING_VERIFIED = "While another payment of the owner is being verified with the provider (status unknown), a new payment is refused with 409 and data " +
    "{ reason: \"payment_being_verified\" }: the last payment may have gone through, so the client must not offer to pay again (GET /me/payments shows it).";
const SCHEDULED_CHANGE_EXAMPLE = { price_id: 11, plan_code: "starter", plan_name: "Starter", quantity: null, amount: 300, amount_display: "3.00", currency: "USD", interval: "month", applies_at: NEXT_MONTH };
const CURRENT_SUBSCRIPTION_EXAMPLE = {
    ...SUBSCRIPTION_EXAMPLE, price: { price_id: 12, amount: 700, amount_display: "7.00", per_seat: false, total: 700, total_display: "7.00", currency: "USD", type: "recurring", interval: "month", interval_count: 1 },
    scheduled_change: SCHEDULED_CHANGE_EXAMPLE,
    // The next period is the one of the downgrade that waits (3.00) minus a coupon of 0.50 and 1.00 of credit
    next_charge: { price_id: 11, plan_code: "starter", quantity: null, amount: 300, discount: 50, credit: 100, total: 150, total_display: "1.50", currency: "USD", interval: "month", interval_count: 1, charged_by: "saved_method" },
    payment_method: { type: "card", brand: "visa", last4: "4242" },
};
/** 2.1r: the seats of a company on a plan of 10 members, and of one that pays 5 seats at 7.00 each. */
const SEATS_EXAMPLE = { per_seat: false, quantity: null, limit: 10, used: 4, available: 6 };
const PER_SEAT_EXAMPLE = { ...SUBSCRIPTION_EXAMPLE, plan_code: "team", quantity: 5 };
const SUBSCRIPTION_ROW_EXAMPLE = {
    ...SUBSCRIPTION_EXAMPLE, organization_id: "0b9c1d52-6a3e-4c1f-8f0a-5e2d7c9b1a34", organization_name: "Example Bakery S.A.",
    owner: { id: SUBSCRIPTION_EXAMPLE.user_id, first_name: "Example", last_name: "Owner", email: "owner@bakery.example" }, plan_name: "Pro",
};
const PAYMENT_EXAMPLE = {
    id: 90, reference: "pay_8f3a1c", user_id: SUBSCRIPTION_EXAMPLE.user_id, amount: 700, amount_display: "7.00", currency: "USD", status: "succeeded", flow: "direct",
    provider: "stripe", purpose: "subscription", plan_code: "pro", quantity: null, subscription_id: 41, amount_refunded: 0, failure_reason: null, created_date: DATE, succeeded_at: DATE,
    next_action: { type: "none" },
};
const COUPON_REDEMPTION_EXAMPLE = {
    id: 8, coupon_id: 2, code: "WELCOME10", name: "Welcome 10 %", discount_type: "percent", percent_off: 10, amount_off: null, currency: null,
    duration: "once", uses_left: 1, status: "active", created_date: DATE, limited_to_plans: null,
};
const BILLING_DETAILS_EXAMPLE = {
    legal_name: "Example Bakery S.A.", tax_id: "3-101-123456", address_line1: "Avenida Central 100", address_line2: null, city: "San Jose", state: "SJ",
    postal_code: "10101", country: "CR", email: "billing@bakery.example", updated_date: DATE,
};
const PLAN_INTENT_EXAMPLE = { plan_code: "team", price_id: 21, quantity: 5, plan_name: "Team", created_date: DATE };
const CHANGE_EXAMPLE = {
    id: 5, subscription_id: 41, from_price_id: 12, to_price_id: 13, from_quantity: null, to_quantity: null, kind: "upgrade", status: "applied", effective_at: DATE, credit: 233, charge: 1767, added_seats_until: null, payment_id: 91, created_date: DATE,
};

/** 2.1r: from 3 to 5 seats of 7.00 with half the month left: 2 added seats x 7.00 x half a month = 7.00; on NEXT_MONTH, 35.00 as always. */
const SEATS_CHANGE_EXAMPLE = { ...CHANGE_EXAMPLE, from_price_id: 21, to_price_id: 21, from_quantity: 3, to_quantity: 5, effective_at: HALF_MONTH, credit: 0, charge: 700,
                               added_seats_until: NEXT_MONTH, created_date: HALF_MONTH };

/** Permission module of the admin routes of the subscriptions. */
export const SUBSCRIPTION_MODULE = "SUBSCRIPTION";

/** Phase 2.1o: who reads the business metrics of the platform (GET /subscriptions/metrics): revenue is not what whoever lists subscriptions needs to see. */
export const SUBSCRIPTION_METRICS_PERMISSION = "subscription.metrics_read";

const METRICS_EXAMPLE = {
    generated_at: DATE, tenancy: "multi", counted_by: "organization", range: { from: "2026-11-01T00:00:00.000Z", to: DATE }, mrr_past_due: "include",
    mrr: { USD: 12000, CRC: 450000 }, arr: { USD: 144000, CRC: 5400000 },
    counts: { active: 18, trialing: 4, past_due: 2, cancel_scheduled: 3, paused: 1 }, complimentary_active: 2, paid_seats: 0,
    plans: [{ plan_code: "pro", plan_name: "Pro", subscribers: 14, paid_seats: 0, mrr: { USD: 9800 } }, { plan_code: "business", plan_name: "Business", subscribers: 6, paid_seats: 0, mrr: { USD: 2200, CRC: 450000 } }],
    new_subscriptions: 9, trials_started: 6, trials_converted: 4, conversion_rate: 0.6667,
    churned: 3, churned_by_reason: { too_expensive: 1, missing_features: 0, not_using: 1, switching: 0, other: 0, organization_closed: 0, admin: 0, provider_canceled: 0, unknown: 0, expired_unpaid: 1, expired: 0 },
    active_at_start: 16, churn_rate: 0.1875, revenue: { USD: 11300, CRC: 450000 },
    series: [{ month: "2026-11", new: 8, churned: 2, revenue: { USD: 10500, CRC: 450000 } }, { month: "2026-12", new: 1, churned: 1, revenue: { USD: 800 } }],
};

/**
 * Plans, subscriptions and quotas.
 *
 *   GET  /plans                         public (no JWT): the plans of PLANS.CATALOG and the payment providers that are on
 *   GET  /me/subscription               the plan and the subscription of the logged-in user (with scheduled_change, payment_method and trial_available)
 *   POST /me/subscription { plan_code, price_id?, quantity?, trial?, provider?, flow?, payment_method_token?, manual_method? }   (Idempotency-Key; trial: true never becomes a payment)
 *                                       starts the payment of the plan (or its free trial): { payment, next_action }
 *                                       return_host?, here and in renew, change and seats (2.1r.2): the custom domain the payment comes back to
 *   POST /me/subscription/cancel { reason?, comment? }   ends at the end of the current period
 *   POST /me/subscription/change/cancel  undoes the downgrade that waits for the end of the period; no payment; 409 if none waits
 *   POST /me/subscription/renew { provider?, flow?, ... }   (Idempotency-Key) pays the next charge (subscription.next_charge) of the current subscription, from its current end
 *   POST /me/subscription/resume       (B2) undoes that cancel while the period has not ended; no payment; 409 if there is nothing to resume
 *   GET  /me/subscription/quote?plan_code=|price_id=&quantity=&coupon_code=   (2.1v) what buying a plan would charge now, with no side effect (same code as the purchase)
 *   GET  /me/subscription/change/quote?price_id=&quantity=   (B1) what a change would do, with no side effect (same code as the change); over: what does not fit
 *   GET  /me/subscription/fit?plan_code=&quantity=   (2.1p) whether the members, invitations and client workspaces fit the plan (no side effect)
 *   POST /me/subscription/change { price_id, quantity?, provider?, flow?, payment_method_token?, manual_method? }   (Idempotency-Key, B1)
 *                                       upgrade now with the prorated charge; downgrade at the end of the period
 *   POST /me/subscription/seats { quantity, provider?, flow?, payment_method_token?, manual_method? }   (Idempotency-Key, 2.1r)
 *                                       another number of seats of a plan paid per seat: more now (the added ones are charged for the time left, the
 *                                       billing date stays), fewer at the end of the period
 *   GET  /me/subscription/seats/quote?quantity=   (2.1r) what that would do, with no side effect (the answer of the quote of a change)
 *   POST /me/coupons/redeem { code }    (Idempotency-Key, B1) the next charges are discounted
 *   GET  /me/coupons                    the coupons redeemed by the owner
 *   GET  /me/coupons/quote?code=&price_id=|pack_id=&quantity=   what a coupon would do to the first charge (no side effect)
 *   GET  /me/billing_details            the legal name, tax id, address and email of the owner (the receipts' buyer)
 *   PUT  /me/billing_details            a partial update of them (audited)
 *   PUT  /me/plan_intent { plan_code, price_id?, quantity? }   puts or replaces the plan the person chose before paying (of the person, not of a company)
 *   DELETE /me/plan_intent              removes it; no error when there was none
 *   (B1, multi-tenant: they are of the organization; subscribe, change, cancel and redeem need organization.billing)
 *   GET  /me/usage                      the quotas of the plan: used, remaining, when they reset
 *   GET  /subscriptions?user_id=&status=&plan_code=&organization_id=&q=      admin, module SUBSCRIPTION (GET_ALL)
 *   GET  /subscriptions/metrics?from=&to=&mrr_past_due=      the business metrics of the platform (subscription.metrics_read)
 *   POST /subscriptions { user_id | organization_id, plan_code, current_period_end? | forever?, quantity? }   admin: give a complimentary plan (CREATE)
 *   PUT  /subscriptions/:id { plan_code?, current_period_end?, cancel_at_period_end?, quantity?, status? }   admin (UPDATE)
 *   (multi-tenant: these routes are of the platform: the super admin, or a platform role acting outside every company, reaches the
 *   subscriptions of every company; anyone acting inside a company, its admin included, gets a 403)
 *
 *   POST /examples/quota/export         a SAMPLE of requireQuota("exports_per_month", 1): replace it with
 *                                       your own routes (the sample plan Free: 5 a month)
 */
class BillingRoutes extends GenericRoutes {
    constructor() {
        super(new BillingController(), "/subscriptions");
    }

    private handler(req: Request, res: Response, method: string, module: string | null = null, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (module) builder.isValidateRole(module);
        if (permission) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as BillingController;
        const admin = this.getRouterName();

        this.router.get("/plans", (req: Request, res: Response) => controller().plans(this.handler(req, res, "listPlans")));
        this.router.get("/me/subscription", (req: Request, res: Response) => controller().mySubscription(this.handler(req, res, "getMySubscription")));
        this.router.post("/me/subscription", (req: Request, res: Response) => controller().subscribe(this.handler(req, res, "subscribe")));
        this.router.post("/me/subscription/renew", (req: Request, res: Response) => controller().subscribe(this.handler(req, res, "renewSubscription"), true));
        this.router.post("/me/subscription/cancel", (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelSubscription")));
        this.router.post("/me/subscription/resume", (req: Request, res: Response) => controller().resume(this.handler(req, res, "resumeSubscription")));
        this.router.post("/me/subscription/change/cancel", (req: Request, res: Response) => controller().cancelScheduledChange(this.handler(req, res, "cancelScheduledChange")));
        this.router.get("/me/subscription/change/quote", (req: Request, res: Response) => controller().quoteChange(this.handler(req, res, "quoteSubscriptionChange")));
        this.router.get("/me/subscription/fit", (req: Request, res: Response) => controller().fit(this.handler(req, res, "getSubscriptionFit")));
        this.router.post("/me/subscription/change", (req: Request, res: Response) => controller().change(this.handler(req, res, "changeSubscription")));
        this.router.get("/me/subscription/seats/quote", (req: Request, res: Response) => controller().quoteChange(this.handler(req, res, "quoteSubscriptionSeats"), true));
        this.router.post("/me/subscription/seats", (req: Request, res: Response) => controller().change(this.handler(req, res, "changeSubscriptionSeats"), true));
        // The routes that take a coupon code share one budget per user: a code cannot be guessed by trying many of them
        const codeLimit = routeRateLimit("coupon-codes", () => ({ ENABLED: true, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 }));
        const codeLimitWithCode = (req: Request, res: Response, next: NextFunction) => (req.query.coupon_code === undefined ? next() : codeLimit(req, res, next));
        this.router.get("/me/subscription/quote", codeLimitWithCode, (req: Request, res: Response) => controller().quotePurchase(this.handler(req, res, "quoteSubscription")));
        this.router.post("/me/coupons/redeem", codeLimit, (req: Request, res: Response) => controller().redeemCoupon(this.handler(req, res, "redeemCoupon")));
        this.router.get("/me/coupons/quote", codeLimit, (req: Request, res: Response) => controller().quoteCoupon(this.handler(req, res, "quoteCoupon")));
        this.router.get("/me/coupons", (req: Request, res: Response) => controller().myCoupons(this.handler(req, res, "getMyCoupons")));
        this.router.get("/me/billing_details", (req: Request, res: Response) => controller().getBillingDetails(this.handler(req, res, "getBillingDetails")));
        this.router.put("/me/billing_details", (req: Request, res: Response) => controller().updateBillingDetails(this.handler(req, res, "updateBillingDetails")));
        this.router.put("/me/plan_intent", (req: Request, res: Response) => controller().putPlanIntent(this.handler(req, res, "putPlanIntent")));
        this.router.delete("/me/plan_intent", (req: Request, res: Response) => controller().deletePlanIntent(this.handler(req, res, "deletePlanIntent")));
        this.router.get("/me/usage", (req: Request, res: Response) => controller().usage(this.handler(req, res, "getMyUsage")));

        this.router.get(admin, (req: Request, res: Response) => controller().list(this.handler(req, res, "listSubscriptions", SUBSCRIPTION_MODULE)));
        this.router.get(`${admin}/metrics`, (req: Request, res: Response) => controller().metrics(this.handler(req, res, "getSubscriptionMetrics", null, SUBSCRIPTION_METRICS_PERMISSION)));
        this.router.post(admin, (req: Request, res: Response) => controller().assign(this.handler(req, res, "assignSubscription", SUBSCRIPTION_MODULE)));
        this.router.put(`${admin}/:id`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateSubscription", SUBSCRIPTION_MODULE)));

        this.router.post("/examples/quota/export", requireQuota("exports_per_month", 1), (req: Request, res: Response) =>
            controller().quotaExample(this.handler(req, res, "quotaExample")));
        this.describe("post", "/examples/quota/export", { noBody: true, summary: "A sample route that spends 1 of the quota exports_per_month (402 when the plan has no more)" });

        // What the controller reads from the body, and the header that stops a second charge
        const text = { type: "string" };
        this.describe("get", "/plans", {
            summary: "The public plans with their prices, and the payment providers that are on (no login needed)",
            description: "name and description come in the language of Accept-Language when the plan has a version in it (PUT /plan/edit, translations), else the original one (2.1r.2). " +
                "GET /me/subscription and every other route that names a plan to a person do the same.",
            response: PLANS_LIST,
            responseExample: { plans: [PLAN_EXAMPLE], default_plan: "free", payment_providers: [{ name: "stripe", flows: ["direct", "redirect"], renews_automatically: true, saves_card_for_trial: true, public_config: { publishable_key: "pk_test_51Nxxxx" } }] },
        });
        this.describe("get", "/me/subscription", {
            summary: "The plan and the subscription of the user (of the active organization in multi-tenant mode), with the dates that matter",
            description: "subscription is null when it is on the default plan. trial_ends_at is the end of a free trial; past_due_since, next_retry_at and grace_ends_at " +
                "tell a late subscription when the charge failed, when it is tried again (PLANS.RETRY_DAYS) and until when it keeps working (PLANS.GRACE_DAYS). " +
                "subscription.price is the price the subscription is on NOW ({ price_id, amount, amount_display, currency, type, interval, interval_count }); it can differ from \"plan\", which shows the first price the plan sells (a yearly subscription of a plan " +
                "sold monthly first); null for a plan an admin assigned with no price. It is not what the next period charges: that is subscription.next_charge. " +
                "subscription.next_charge is what paying the next period charges (POST /me/subscription/renew, and what the notice to pay says): { price_id, plan_code, amount, discount, credit, total, total_display, currency, interval, interval_count }, " +
                "the price of the next period (the one of the downgrade that waits, when one does) minus the coupon and the credit of the owner. The web shows total as \"Pay the next period: X\". " +
                "It is null when nobody asks the customer for it: the subscription ends at the period end, its price is lifetime or it has none, or the provider renews it by itself (Stripe, PayPal automatic: the provider charges and says how much). " +
                "subscription.scheduled_change is the downgrade that waits for the end of the period ({ price_id, plan_code, plan_name, amount, amount_display, currency, interval, applies_at }), " +
                "or null: none waits, PLANS.DOWNGRADE_AT_PERIOD_END is false (a downgrade then applies at once), or the subscription is set to end at the period end. " +
                "When the owner pays the next period before the end, the plan and price stay as they are (price and scheduled_change keep showing the downgrade) until applies_at, when the maintenance job applies it with no charge. " +
                "POST /me/subscription/change/cancel undoes it. subscription.payment_method is { type, brand, last4 } of how the subscription was paid last (type \"card\": brand and last 4 digits; type \"wallet\": the PayPal account, brand \"paypal\" and last4 null), only what the provider told " +
                "(the fake provider, Tilopay, Stripe and PayPal say it); null is normal (a bank transfer, a provider that tells nothing). " +
                "trial_available is true when the owner never had a free trial (nor, with PLANS.TRIAL_PER_OWNER_ACCOUNT, any company of its account) and has no current subscription: " +
                "a plan with a trial starts it. Multi-tenant: it is the subscription of the active organization. " +
                "owner_credit (2.1v) is the credit of the owner in each currency, empty when it has none: its next purchase or renewal in that currency uses it by itself (what is charged is the price minus the coupon minus this credit). " +
                "A client workspace that its agency pays for (TENANCY.SUB_ACCOUNT_BILLING = parent) answers covered_by_agency: true, the plan of the agency, subscription null and no payment data; buying, changing or canceling there answers 409 covered_by_agency. " +
                "complimentary (2.1p.2) is true when the platform gave the plan (POST /subscriptions; in a covered workspace, when the plan of the agency is complimentary): nothing is charged, " +
                "subscription.next_charge and renewal_notice_at are null and subscription.ends_at is the day it ends (null: no end). Renewing or changing it answers 409 complimentary; buying a plan " +
                "(POST /me/subscription) replaces it with the paid one. " +
                "seats (2.1r) says how many people fit: per_seat (the plan is paid per seat), quantity (the seats bought, or given with a complimentary plan), limit, used (active members plus pending invitations) and available; " +
                "null when the app has no seats. On a per-seat price subscription.price.amount is of one seat and subscription.price.total of all of them; next_charge and scheduled_change are always totals.",
            response: MY_SUBSCRIPTION,
            responseExample: { plan: PLAN_EXAMPLE, subscription: CURRENT_SUBSCRIPTION_EXAMPLE, seats: SEATS_EXAMPLE, trial_available: false, owner_credit: [{ currency: "USD", amount: 500, amount_display: "5.00" }], complimentary: false },
        });
        this.describe("post", "/me/subscription", {
            summary: "Start the payment of a plan (or its free trial)",
            description: "A plan with a free trial starts it for the owner (once per user, or once per owner account when PLANS.TRIAL_PER_OWNER_ACCOUNT is on). With PLANS.TRIAL_PAYMENT_METHOD \"end\" " +
                "(GET /app/capabilities billing.trial_payment_method) the trial starts with no payment method and the answer has payment null. With \"start\" the answer has a payment of purpose trial_setup " +
                "(amount 0): the client follows payment.next_action to save a payment method, nothing is charged, and the subscription becomes trialing only when the method is saved " +
                "(until then subscription is null). At the end of the trial the saved method is charged; a refusal gives past_due. Canceling during the trial charges nothing. " +
                "With \"start\", a coupon that applies and a provider that renews by itself (Stripe, PayPal \"automatic\": it would charge its full price when the trial ends), the trial starts with no payment method, as with \"end\" " +
                "(payment null, 2.1r): the owner is asked to pay the discounted amount before it ends. " +
                "Send trial: true when the person only asked for the free trial: if the owner cannot have it (it was used, even a second ago in another tab, or the price has none) the answer is 409 with data " +
                "{ reason: \"trial_not_available\" } and NO payment is made and no coupon is redeemed; without trial (or false) a plan whose trial is not available is paid. " +
                "A plan the company does not fit (its members and invitations, its client workspaces: GET /me/subscription/fit) answers 409 with data { reason: \"plan_over_limit\", over } and nothing is charged. " +
                "On a price per seat (per_seat in GET /plans) quantity says how many seats to buy and the charge is amount x quantity (2.1r); without it, the seats in use now; fewer than those answer the same 409 plan_over_limit. " +
                "The credit of the owner (owner_credit in GET /me/subscription) pays first: the payment is lower than the price, and null when the credit covers all of it (2.1v). " +
                "The same price it has pays one more period after the one in course; another price of the same plan starts now and what was not used is credit. A plan the owner already has for life answers 409 with data " +
                "{ reason: \"lifetime_plan\" }: there is nothing to buy (2.1v). " +
                "quantity on a price that is not per seat, or another number than the seats it has when it pays one more period of its own plan, answers 400 with data.errors (quantity). " +
                "The same Idempotency-Key repeated after the trial started answers the trial again (200). " + BEING_VERIFIED,
            response: SUBSCRIBE_RESULT,
            responseExample: { payment: PAYMENT_EXAMPLE, next_action: { type: "none" }, subscription: SUBSCRIPTION_EXAMPLE },
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: SUBSCRIBE_BODY,
            example: { plan_code: "pro", price_id: "{{price_id}}", coupon_code: "WELCOME10", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", "/me/subscription/renew", {
            summary: "Pay one more period of the current subscription (the notice \"pay your next period\" leads here)",
            description: "For an owner that pays each period by hand (renews_automatically false in GET /me/subscription): PayPal with RENEWAL \"manual\", a bank transfer, a provider that cannot charge by itself. " +
                "It pays the NEXT CHARGE of the current subscription (the client sends no plan and no price): the price of the next period (the one of the downgrade that waits, when one does) minus the coupon of the owner " +
                "and minus its credit, which is subscription.next_charge.total of GET /me/subscription and the amount of the notice subscription.renewal_due. When that is 0 (a coupon of 100 %, or a credit that covers it) nothing is charged and it renews at once (payment null); without this call it renews by itself when the period ends (next_charge.charged_by \"none\"). " +
                "The period is added from its CURRENT END, so paying before the end loses nothing; paying while it is late (past_due) makes it active again. " +
                "A downgrade that waits is paid at its lower price: the owner keeps the plan it has until the old end and the downgrade is applied then (no charge, with the credits of the new plan); " +
                "meanwhile POST /me/subscription/change/cancel answers 409 next_period_paid. The same Idempotency-Key answers the first payment again (it never charges twice). " +
                "The answer is the one of POST /me/subscription: a payment and its next_action. 404 when there is no current subscription; 400 when the provider already renews it by itself. " + BEING_VERIFIED + " Multi-tenant: needs organization.billing.",
            response: SUBSCRIBE_RESULT,
            responseExample: { payment: { ...PAYMENT_EXAMPLE, purpose: "renewal" }, next_action: { type: "none" }, subscription: SUBSCRIPTION_EXAMPLE },
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: {
                type: "object",
                properties: {
                    provider: { type: "string", description: "The payment provider (GET /plans payment_providers); the one of the subscription when it has a saved method" },
                    flow: { type: "string", description: "direct, redirect... (GET /plans payment_providers flows)" },
                    payment_method_token: { type: "string", description: "The token of the payment method from the provider's client library (never card data)" },
                    manual_method: { type: "string", description: "For a provider that is paid by hand (a bank transfer)" },
                    return_host: RETURN_HOST,
                    coupon_code: { type: "string", description: "A coupon to redeem with this request; the same Idempotency-Key never redeems twice" },
                },
            },
            example: { provider: "{{payment_provider}}", flow: "redirect" },
        });
        this.describe("post", "/me/subscription/cancel", {
            summary: "Cancel at the end of the current period (the plan works until then; nothing is refunded)",
            description: "The body is optional: { reason?, comment? }. reason is one of too_expensive, missing_features, not_using, switching, other (any other value is a 400 naming the field); " +
                "comment is free text, trimmed and cut at 500 characters. Both are kept in the subscription (cancel_reason and cancel_comment: GET /subscriptions/metrics counts the cancellations by reason; POST /me/subscription/resume clears them there), " +
                "in the event subscription.canceled and in the audit (those two keep the history). GET /app/capabilities billing.cancel_reasons lists the reasons the form offers. " +
                "Without a body it works as it always did. Multi-tenant: needs organization.billing.",
            response: SUBSCRIPTION,
            responseExample: { ...SUBSCRIPTION_EXAMPLE, cancel_at_period_end: true, canceled_at: DATE },
            body: CANCEL_SUBSCRIPTION_BODY,
            example: { reason: "too_expensive", comment: "I only needed it for a month" },
        });
        this.describe("post", "/me/subscription/change/cancel", {
            noBody: true,
            summary: "Undo the downgrade that waits for the end of the period; the plan and the price stay as they are",
            description: "A downgrade waits for the end of the period (PLANS.DOWNGRADE_AT_PERIOD_END): GET /me/subscription shows it in subscription.scheduled_change. This route undoes it: the subscription " +
                "keeps its price and the renewal charges that price. No payment is made and there is no body. 409 no_scheduled_change when none waits (a retry after a timeout answers that, harmlessly). " +
                "409 next_period_paid when the owner already paid the next period at the price of the downgrade (the new plan starts when that period does: it cannot be undone). " +
                "The answer is the subscription as GET /me/subscription shows it (scheduled_change null). Audited as subscription.change_canceled. Multi-tenant: needs organization.billing.",
            response: CURRENT_SUBSCRIPTION,
            responseExample: { ...CURRENT_SUBSCRIPTION_EXAMPLE, scheduled_change: null },
        });
        this.describe("post", "/me/subscription/resume", {
            noBody: true,
            response: RESUME_RESULT,
            responseExample: { ...SUBSCRIPTION_EXAMPLE, resumed: true },
            summary: "Undo the scheduled cancel of the subscription (while its period has not ended); no payment is made",
            description: "The subscription renews as before: the provider that renews it by itself is told too. When that provider cannot renew it any more, Tenshi does: renews_automatically tells whether somebody charges the next " +
                "period, or the owner pays it. A provider that does not answer gives 502 and nothing changes. 409 when there is nothing to resume (no current subscription, or its period already ended) " +
                "or the organization has a closing scheduled. A subscription that is not set to end answers 200 with resumed false (safe to retry). " +
                "Multi-tenant: needs organization.billing.",
        });
        this.describe("get", "/me/subscription/quote", {
            summary: "What buying a plan would charge now (the seats, the coupon, the credit of the owner, the free trial, the dates), changing nothing",
            description: "Send plan_code (its first price to sell), price_id, or both, as POST /me/subscription takes them. It runs the same code as the purchase, so total is what the purchase charges now: " +
                "subtotal - discount - credit. Nothing is written: no coupon is redeemed, no credit is used, no trial starts. With a free trial to start, total is 0 and trial says when the first charge comes and how much it is. " +
                "It needs the same permission and answers the same errors as the purchase: the plan or the price does not exist or is not sold, the seats are wrong (400), what the company has active does not fit " +
                "(409 with data { reason: \"plan_over_limit\", over }), it is already paid for life (409 with data { reason: \"lifetime_plan\" }), a coupon_code that cannot be redeemed (404 or 409 with data { reason }). A coupon that is valid but does not apply to this price takes nothing off, as in the " +
                "purchase (GET /me/coupons/quote says why). To change the plan of a running subscription ask GET /me/subscription/change/quote: that one gives back what was not used. " +
                "With coupon_code it is rate limited per user together with the other routes that take a code (30 per minute). Added in 2.1v.",
            query: {
                plan_code: { type: "string", description: "The code of the plan (GET /plans); it can be left out when price_id is sent" },
                price_id: { type: "integer", description: "The id of one of its prices; without it, the first price the plan sells" },
                quantity: { type: "integer", description: "The seats, when the price is per seat; without it, the seats in use now" },
                coupon_code: { type: "string", description: "A coupon that is not redeemed yet. The ones already redeemed count without sending them, and go first" },
            },
            response: PURCHASE_QUOTE,
            responseExample: {
                plan_code: "team", price_id: 14, currency: "USD", unit_amount: 700, unit_amount_display: "7.00", quantity: 5, subtotal: 3500, subtotal_display: "35.00", discount: 350, discount_display: "3.50",
                coupon_code: "WELCOME10", credit: 1000, credit_display: "10.00", total: 2150, total_display: "21.50", renews_current: false, period_start: DATE, period_end: NEXT_MONTH, trial: null,
            },
        });
        this.describe("get", "/me/subscription/change/quote", {
            summary: "What a change of plan would do (up or down, what is charged now, the credit, the dates), changing nothing",
            description: "Query price_id is the new price. It uses the same code as POST /me/subscription/change, so charge_now is what the change charges. " +
                "applies is now (an upgrade, or a downgrade when PLANS.DOWNGRADE_AT_PERIOD_END is false) or period_end (a downgrade waits for the end of the period).",
            query: { price_id: { type: "integer", description: "The id of the new price (GET /plans)" },
                     quantity: { type: "integer", description: "2.1r: the seats to have, when the new price is per seat; without it, the seats it has or uses now" } },
            response: CHANGE_QUOTE,
            responseExample: {
                kind: "upgrade", applies: "now", in_trial: false, from_price_id: 12, to_price_id: 13, to_plan_code: "business", from_quantity: null, to_quantity: null, currency: "USD", current_amount: 700,
                new_amount: 2000, credit: 233, charge_now: 1767, leftover_credit: 0, charge_now_display: "17.67", credit_display: "2.33",
                effective_at: DATE, new_period_start: DATE, new_period_end: NEXT_MONTH, added_seats_until: null, over: [],
            },
        });
        this.describe("get", "/me/subscription/fit", {
            summary: "Whether what the company has active fits a plan (its members and pending invitations, its client workspaces), changing nothing",
            description: "Query plan_code is the plan. Only the limits that count what exists now are read: members (with TENANCY.SEATS: active members plus " +
                "pending invitations) and client_workspaces (with TENANCY.SUB_ACCOUNTS: the workspaces the agency owns, not paused, handed over nor closed); " +
                "the quotas of a period never count. When fits is false, POST /me/subscription and POST /me/subscription/change to that plan answer " +
                "409 plan_over_limit with the same data.over: adjust first (remove or suspend people, cancel invitations, pause, hand over or close workspaces). " +
                "Multi-tenant: needs organization.billing. Single mode: it always fits.",
            query: { plan_code: { type: "string", description: "The code of the plan (GET /plans)" },
                     quantity: { type: "integer", description: "2.1r: the seats to buy, when the plan is sold per seat: they take the place of its limit members" } },
            response: PLAN_FIT,
            responseExample: { plan_code: "free", fits: false, over: [{ metric: "members", limit: 2, used: 3, members: 3, invitations: 0 }, { metric: "client_workspaces", limit: 0, used: 2 }] },
        });
        this.describe("post", "/me/subscription/change", {
            summary: "Change the plan: upgrade now (prorated charge) or downgrade at the end of the period",
            description: "An upgrade with a charge answers a payment and its next_action; a downgrade waits for the end of the period (change.status \"scheduled\"). " +
                "When the owner already paid the next period (before the end), a change now credits what was paid and not used: the unused part of the period in course plus the paid period. " +
                "When that cannot be known exactly, or a downgrade would replace a paid one, it answers 409 with data { reason: \"next_period_paid\" } and the change can be made when the paid period starts. " +
                "When what the company has active does not fit the new plan (GET /me/subscription/fit), it answers 409 with data { reason: \"plan_over_limit\", over } and nothing changes; a downgrade for the end of the period is checked when it is scheduled. " + BEING_VERIFIED,
            headers: IDEMPOTENCY_KEY_HEADERS,
            response: CHANGE_RESULT,
            responseExample: { change: CHANGE_EXAMPLE, subscription: { ...SUBSCRIPTION_EXAMPLE, plan_code: "business" }, payment: { ...PAYMENT_EXAMPLE, purpose: "change", amount: 1767, amount_display: "17.67" }, next_action: { type: "none" } },
            body: {
                type: "object", required: ["price_id"],
                properties: {
                    price_id: { type: "integer", minimum: 1, description: "The id of the new price: an active recurring price (GET /plans). A number, not a text" },
                    quantity: { type: "integer", minimum: 1, maximum: MAX_SEATS, description: "2.1r: the seats to have, when the new price is per seat; without it, the seats it has or uses now. To change only the seats: POST /me/subscription/seats" },
                    provider: { type: "string", description: "The payment provider that charges the prorated amount of an upgrade (GET /plans payment_providers); a subscription that Tenshi charges with a saved card uses that card" },
                    flow: { type: "string", description: "direct, redirect... (GET /plans payment_providers flows)" },
                    payment_method_token: { type: "string", description: "The token of the payment method from the provider's client library (never card data)" },
                    manual_method: { type: "string", description: "For a provider that is paid by hand (a bank transfer)" },
                    return_host: RETURN_HOST,
                },
            },
            example: { price_id: "{{new_price_id}}", provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("get", "/me/subscription/seats/quote", {
            summary: "What buying or giving back seats would do (what is charged now, the credit, the dates), changing nothing",
            description: "2.1r, for a plan paid per seat. Query quantity is the seats the company would have in total. The answer is the one of GET /me/subscription/change/quote (the same code as POST /me/subscription/seats, " +
                "so charge_now is what it charges): applies is now for more seats and period_end for fewer. For more seats charge_now is only the added ones for the time left (until added_seats_until), credit is 0 and the " +
                "dates stay: new_amount is charged on new_period_end, the date it already had. over is not empty when they are fewer than the ones in use: the change would answer 409 plan_over_limit. " +
                "400 when the plan is not per seat or it already has that number. Multi-tenant: needs organization.billing.",
            query: { quantity: { type: "integer", description: "The seats the company would have in total" } }, queryRequired: ["quantity"],
            response: CHANGE_QUOTE,
            responseExample: {
                kind: "upgrade", applies: "now", in_trial: false, from_price_id: 21, to_price_id: 21, to_plan_code: "team", from_quantity: 3, to_quantity: 5, currency: "USD", current_amount: 2100,
                new_amount: 3500, credit: 0, charge_now: 700, leftover_credit: 0, charge_now_display: "7.00", credit_display: "0.00",
                effective_at: HALF_MONTH, new_period_start: DATE, new_period_end: NEXT_MONTH, added_seats_until: NEXT_MONTH, over: [],
            },
        });
        this.describe("post", "/me/subscription/seats", {
            summary: "Change the number of seats of a plan paid per seat: more now (prorated charge), fewer at the end of the period",
            description: "2.1r. quantity is the seats the company will have in total, not how many to add. More seats apply now and the billing date does not move: only the added seats are charged, for the time left of the period " +
                "(payment and next_action, like POST /me/subscription/change; the seats are there when the payment succeeds), and the next renewal charges all of them. " +
                "A charge under PLANS.MIN_PRORATED_CHARGE (the last hours of a period) is not made: payment is null and the seats are there at once. Fewer seats wait for the end of the period (change.status \"scheduled\", subscription.scheduled_change.quantity; " +
                "POST /me/subscription/change/cancel undoes it) and must be enough for the active members plus the pending invitations: otherwise 409 with data { reason: \"plan_over_limit\", over }. " +
                "In a free trial both apply now and nothing is charged. 400 when the plan is not per seat or it already has that number; 409 covered_by_agency in a workspace its agency pays for, 409 complimentary when the platform gave the plan. " +
                BEING_VERIFIED + " Multi-tenant: needs organization.billing.",
            headers: IDEMPOTENCY_KEY_HEADERS,
            response: CHANGE_RESULT,
            responseExample: { change: SEATS_CHANGE_EXAMPLE, subscription: PER_SEAT_EXAMPLE, payment: { ...PAYMENT_EXAMPLE, purpose: "change", plan_code: "team", quantity: 5, amount: 700, amount_display: "7.00" }, next_action: { type: "none" } },
            body: SEATS_BODY,
            example: { quantity: 5, provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("get", "/me/usage", {
            summary: "The quotas of the plan: the limit, what is used, what is left and when it resets",
            description: "seats (2.1r) are the seats of the company, as GET /me/subscription says them. On a plan paid per seat the metric members has the number of seats as its limit.",
            response: USAGE,
            responseExample: { plan: "pro", seats: SEATS_EXAMPLE, metrics: [{ metric: "exports_per_month", period: "month", limit: 100, used: 12, remaining: 88, resets_at: NEXT_MONTH }] },
        });
        this.describe("get", admin, {
            summary: "Every subscription (admin), filtered by user_id, status, plan_code, organization_id or a text",
            description: "Multi-tenant mode: a route of the platform. The super admin, or a platform role acting outside every company, lists the subscriptions of every company (organization_id narrows to one, q searches the name of the company and the name and email of its owner); " +
                "anyone acting inside a company (its admin included) gets a 403. Each row has organization_id and organization_name (null in single mode), owner { id, first_name, last_name, email } " +
                "(the owner of the company; the user itself in single mode) and plan_name. Paged like every list.",
            query: {
                user_id: { type: "string", description: "Only the subscriptions this user pays" },
                status: { type: "string", enum: ["trialing", "active", "past_due", "canceled", "expired"], description: "Only this status" },
                plan_code: { type: "string", description: "Only this plan" },
                organization_id: { type: "string", description: "Multi-tenant mode: only this company" },
                q: { type: "string", maxLength: 200, description: "Text searched in the name of the company and the name and email of its owner (in single mode: of the user)" },
            },
            paged: true, response: { type: "array", items: SUBSCRIPTION_ROW },
            responseExample: [SUBSCRIPTION_ROW_EXAMPLE],
        });
        this.describe("get", `${admin}/metrics`, {
            summary: "The business metrics of the platform: MRR, ARR, subscriptions by state and plan, trials, churn by reason, revenue and 12 months",
            description: "A route of the platform (permission subscription.metrics_read; multi-tenant mode: the super admin, or a platform role outside every company; anyone acting inside a company gets a 403). " +
                "Amounts are minor units BY CURRENCY ({ \"USD\": 12000, \"CRC\": 450000 }): amounts of different currencies are never added. " +
                "mrr is what the next renewal of every active subscription charges, per month (a year is divided by 12), with the price the subscription is on now (times its seats when it is per seat; paid_seats is their total) minus the recurring discount of its coupon and never minus its credit; " +
                "a past_due subscription still in its grace days counts unless mrr_past_due is exclude; trials, paused companies and prepaid or lifetime prices do not. arr is mrr x 12. " +
                "counts, plans and mrr are about NOW; the rest (new_subscriptions, trials_started, trials_converted, conversion_rate, churned, churned_by_reason, churn_rate, revenue) is about the range from..to " +
                "(a date alone means the whole day in UTC; the default is the last 30 days; at most 366 days). series is the last 12 calendar months. " +
                "The definitions (MRR, ARR, churn, conversion, revenue) are in \"Business metrics\" of the billing guide. A 400 names the field when from, to or mrr_past_due is wrong. Kept 60 seconds when the module cache is on.",
            query: {
                from: { type: "string", description: "Start of the range (ISO 8601, a date alone is 00:00 UTC). Default: 30 days before to" },
                to: { type: "string", description: "End of the range (ISO 8601; a date alone includes that whole day). Default: now" },
                mrr_past_due: { type: "string", enum: ["include", "exclude"], description: "Whether a past_due subscription in its grace days counts in the mrr (default include)" },
            },
            response: SUBSCRIPTION_METRICS, responseExample: METRICS_EXAMPLE,
        });
        this.describe("post", admin, {
            summary: "Give a complimentary plan to a company (multi-tenant) or a user (single): no payment, ever (admin)",
            description: "Multi-tenant mode: the body is { organization_id, plan_code, current_period_end? | forever? } and the plan goes to THAT company (its owner is recorded as the payer), never to the active company of the caller; " +
                "without organization_id it is a 400. A route of the platform (the super admin, or a platform role outside every company, may name any company; anyone acting inside a company gets a 403). 404 when the company does not exist, 409 organization_closed " +
                "when it is closed. The audit says via platform when the company is not the active one. Single mode: { user_id, plan_code, current_period_end? | forever? }. " +
                "2.1p.2: the plan is COMPLIMENTARY (the comped plans of Chargebee and Recurly): complimentary true, never charged, never past_due, no notice to pay, out of the revenue metrics. " +
                "forever: true renews it by itself, free, each period until the platform ends it; current_period_end (a future date) ends it that day; with neither it ends at the end of one period of the plan. " +
                "Both together, a date in the past or a forever that is not a boolean answer 400 with data.errors. When it ends the owner is on the default plan (the plan fit pauses what no longer fits). " +
                "quantity (2.1r) gives that many seats with the plan, whatever its limit members says; without it the limit of the plan applies. " +
                "Each free period gives the credits of the plan. The current subscription of the owner ends now (a paid one counts as churn with reason admin). An agency in parent billing covers its workspaces with it.",
            response: SUBSCRIPTION_ROW, responseExample: { ...SUBSCRIPTION_ROW_EXAMPLE, provider: null, has_saved_payment_method: false, renews_automatically: false, complimentary: true },
            body: ASSIGN_SUBSCRIPTION_BODY,
            example: { organization_id: "{{organization_id}}", plan_code: "pro", forever: true },
        });
        this.describe("put", `${admin}/:id`, {
            summary: "Change the plan, the end of the period, the cancel at period end or the status of a subscription (admin)",
            description: "Multi-tenant mode: a route of the platform. The super admin, or a platform role outside every company, changes the subscription of any company (the audit says via platform when it is not its active one); " +
                "anyone acting inside a company gets a 403. status canceled or expired ends it now. plan_code and quantity (2.1r) change the plan (its price goes with it) and the seats of a COMPLIMENTARY subscription. " +
                "On a paid one they answer 409 with data { reason: \"paid_subscription\", errors } and nothing changes: its owner changes them (POST /me/subscription/change or /seats) and they are charged, or the platform gives a complimentary plan (POST /subscriptions), which ends the paid one. " +
                "cancel_at_period_end true or false tells the provider that renews the subscription by itself, as when the owner cancels or resumes; when the provider does not answer to a false, the answer is 502 and nothing changes.",
            response: SUBSCRIPTION_ROW, responseExample: SUBSCRIPTION_ROW_EXAMPLE,
            body: UPDATE_SUBSCRIPTION_BODY,
            example: { cancel_at_period_end: true },
        });
        this.describe("post", "/me/coupons/redeem", {
            summary: "Redeem a coupon: the next charges are discounted",
            description: "Refusals carry data { reason }: not_found (404); not_redeemable (archived or expired), limit_reached (no places left, or the owner already used it as many times as allowed) (409). " +
                "When the current subscription is renewed by its provider (Stripe, PayPal \"automatic\", which always charge the full price) and the coupon lowers its next charge, the provider stops renewing it (2.1r): nothing is charged now, " +
                "renews_automatically becomes false and the owner pays the discounted amount of next_charge when the notice comes. " +
                "Rate limited per user together with GET /me/coupons/quote (30 per minute).",
            headers: IDEMPOTENCY_KEY_HEADERS,
            response: COUPON_REDEMPTION,
            responseExample: COUPON_REDEMPTION_EXAMPLE,
            body: { type: "object", required: ["code"], properties: { code: text } },
            example: { code: "{{coupon_code}}" },
        });
        this.describe("get", "/me/coupons", {
            summary: "The coupons the owner redeemed (the organization's in multi-tenant mode), newest first",
            response: MY_COUPONS,
            responseExample: [COUPON_REDEMPTION_EXAMPLE],
        });
        this.describe("get", "/me/coupons/quote", {
            summary: "What a coupon would do to the first charge of a price or a pack of credits, changing nothing",
            description: "Send code and either price_id (a plan price, GET /plans) or pack_id (a pack of credits, GET /me/credits/packs). It answers the price, the discount (percent or amount, and for " +
                "how many charges it lasts), the total of the first charge and the currency. Nothing is redeemed or counted: redeemed_count does not change. It does not say that the owner redeemed the " +
                "coupon: redeem it with POST /me/coupons/redeem. A coupon that cannot be used answers with data { reason }: not_found (404, also a deleted coupon); not_redeemable (archived or expired), " +
                "limit_reached (no places left, or the owner already used it as many times as allowed) and not_applicable (it is for other plans or prices, a pack of credits when it is limited to plans, " +
                "an amount in another currency, or it would leave nothing to charge on a pack) (409). Multi-tenant: needs organization.billing. Rate limited per user together with redeem (30 per minute).",
            query: {
                code: { type: "string", description: "The coupon code (not case sensitive)" },
                price_id: { type: "integer", description: "The id of a plan price (use this or pack_id)" },
                quantity: { type: "integer", description: "2.1r: the seats, when that price is per seat (the discount is over their total); without it, the seats in use now" },
                pack_id: { type: "integer", description: "The id of a pack of credits (use this or price_id)" },
            },
            response: COUPON_QUOTE,
            responseExample: { code: "WELCOME10", currency: "USD", quantity: null, price: 700, discount_amount: 70, total: 630, discount: { type: "percent", percent_off: 10, amount_off: null, duration: "once", charges: 1 } },
        });
        this.describe("put", "/me/plan_intent", {
            summary: "Keep the plan the person chose before paying (it replaces the one there was)",
            description: "For the web: the visitor picked a plan on the price page and has to sign in, confirm the email or create a company before paying, maybe on another device. The choice belongs to the PERSON " +
                "(not to a company), it is only a wish (nothing is charged) and it is shown by GET /me/context as plan_intent. It is removed when a subscription of the person is born (a trial, a payment) " +
                "or the person picks another plan, and it expires PLANS.INTENT_TTL_DAYS days after it was chosen. The plan must exist, be active and public, price_id (optional) must be an active price of it, and quantity (optional, 2.1r) " +
                "the seats, only for a price per seat: the checkout finds them in plan_intent.quantity and sends them in POST /me/subscription. Otherwise 400 with data.errors (plan_code, price_id or quantity). POST /auth/register accepts the same object as plan_intent, but there an invalid one is ignored.",
            response: PLAN_INTENT,
            responseExample: PLAN_INTENT_EXAMPLE,
            body: PLAN_INTENT_BODY,
            example: { plan_code: "team", price_id: 21, quantity: 5 },
        });
        this.describe("delete", "/me/plan_intent", {
            summary: "Forget the plan the person chose before paying",
            description: "It does not fail when there was none: data.removed says whether a choice was removed.",
            response: { type: "object", required: ["removed"], properties: { removed: { type: "boolean" } } },
            responseExample: { removed: true },
        });
        this.describe("get", "/me/billing_details", {
            summary: "The billing details of the owner (the organization in multi-tenant mode): what the receipts show as the buyer",
            description: "Every field is null until it is saved. Multi-tenant: needs organization.billing.",
            response: BILLING_DETAILS,
            responseExample: BILLING_DETAILS_EXAMPLE,
        });
        this.describe("put", "/me/billing_details", {
            summary: "Save the billing details (a partial update: a field that is missing keeps its value, \"\" or null clears it)",
            description: "Texts are trimmed. country is ISO 3166-1 alpha-2 (\"CR\"), email an email address. A bad field answers 400 with data.errors (field and code). " +
                "The receipts that were issued keep the details they had: only the next ones use the new details. Audited as billing_details.updated (the names of the fields, never their values).",
            response: BILLING_DETAILS,
            responseExample: BILLING_DETAILS_EXAMPLE,
            body: {
                type: "object",
                description: "A partial update: a field that is missing keeps its value; \"\" or null clears it. Texts are trimmed",
                properties: {
                    legal_name: { type: ["string", "null"], maxLength: 200, description: "Name on the receipts" },
                    tax_id: { type: ["string", "null"], maxLength: 60, description: "Tax id (VAT, RFC, cedula...)" },
                    address_line1: { type: ["string", "null"], maxLength: 200 }, address_line2: { type: ["string", "null"], maxLength: 200 },
                    city: { type: ["string", "null"], maxLength: 100 }, state: { type: ["string", "null"], maxLength: 100 }, postal_code: { type: ["string", "null"], maxLength: 30 },
                    country: { type: ["string", "null"], maxLength: 2, description: "ISO 3166-1 alpha-2 (upper or lower case; kept upper case); \"\" or null clears it" },
                    email: { type: ["string", "null"], maxLength: 255, description: "Where the receipts are also sent (an email address)" },
                },
            },
            example: { legal_name: "Example Bakery S.A.", tax_id: "3-101-123456", address_line1: "Avenida Central 100", city: "San Jose", country: "CR", email: "billing@bakery.example" },
        });
    }
}

export default BillingRoutes;

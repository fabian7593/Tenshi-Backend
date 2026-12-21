import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { UsageCounter } from "@TenshiJS/entity/UsageCounter";
import { Plan } from "@TenshiJS/entity/Plan";
import { PlanPrice } from "@TenshiJS/entity/PlanPrice";
import { PlanLimit } from "@TenshiJS/entity/PlanLimit";
import { PlanFeature } from "@TenshiJS/entity/PlanFeature";
import { PlanCredit } from "@TenshiJS/entity/PlanCredit";
import { BillingTrial, PaymentCredit, PeriodPayment, ProviderSubscriptionEnding, SubscriptionChange, SubscriptionFreeCharge, SubscriptionPeriod } from "@TenshiJS/entity/BillingRecords";
import { Coupon, CouponRedemption } from "@TenshiJS/entity/Coupon";
import { BillingDetails } from "@TenshiJS/entity/BillingDetails";
import { registerBilling, runSubscriptionMaintenance } from "@TenshiJS/payments";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { cronEveryMinutes } from "@TenshiJS/jobs/JobInterval";
import { seedPlans } from "@TenshiJS/billing/PlanSeeder";
import BillingRoutes, { SUBSCRIPTION_METRICS_PERMISSION } from "@TenshiJS/builtin/billing/routers/BillingRoutes";
import PlanRoutes, { PLAN_MODULE } from "@TenshiJS/builtin/billing/routers/PlanRoutes";
import PlanPriceRoutes, { PLAN_PRICE_MODULE } from "@TenshiJS/builtin/billing/routers/PlanPriceRoutes";
import CouponRoutes, { COUPON_MODULE } from "@TenshiJS/builtin/billing/routers/CouponRoutes";
import { BILLING_PERMISSION } from "@TenshiJS/builtin/billing/controllers/BillingController";
import { billingPrivacyHandler } from "@TenshiJS/builtin/billing/privacy/BillingPrivacy";
import { registerPlanIntentSubscribers } from "@TenshiJS/builtin/billing/subscribers/PlanIntentSubscribers";
import { PlanIntent } from "@TenshiJS/entity/PlanIntent";
import { SUBSCRIPTION_DATASETS } from "@TenshiJS/builtin/billing/reports/SubscriptionDatasets";

/**
 * Module billing: the plans, the subscriptions of the users and their quotas. A paid plan is bought
 * through the module payments.
 */
export const billingModule = defineModule({
    name: "billing",
    version: "2.0.0",
    description: "Plans, subscriptions and quotas",
    enabledByDefault: true,
    routes: () => [new BillingRoutes(), new PlanRoutes(), new PlanPriceRoutes(), new CouponRoutes()],
    // The plans and their prices, limits, features and credits live in these tables
    entities: [Subscription, UsageCounter, Plan, PlanPrice, PlanLimit, PlanFeature, PlanCredit,
               BillingTrial, SubscriptionChange, SubscriptionPeriod, SubscriptionFreeCharge, PeriodPayment, PaymentCredit, ProviderSubscriptionEnding, Coupon, CouponRedemption, BillingDetails, PlanIntent],
    // B1, multi-tenant: the subscription, its counters, trials, changes and periods, and the redeemed
    // coupons belong to the organization (plans, prices and coupons are of the platform, shared)
    tenantEntities: [Subscription, UsageCounter, BillingTrial, SubscriptionChange, SubscriptionPeriod, SubscriptionFreeCharge, CouponRedemption],
    migrations: [coreModuleMigrationsDir("billing")],
    jobs: [
        // Periods that ended: renew (saved method), cancel, past_due; retries of a failed charge (PLANS.RETRY_DAYS); past_due beyond PLANS.GRACE_DAYS
        // expire. Every action is by due date and claimed once, so the pace is a setting (PLANS.MAINTENANCE_INTERVAL_MINUTES, default 60, live)
        { name: "tenshi:subscriptions", cron: () => cronEveryMinutes(ConfigManager.getInstance().getConfig().PLANS.MAINTENANCE_INTERVAL_MINUTES), handler: async () => { await runSubscriptionMaintenance(); } },
    ],
    // The feature flags of a plan (plan_features) need the plan of each user
    onLoad: () => registerBilling(),
    // The plan a person chose before paying goes away when a subscription is born or the person picks another plan
    subscribers: (bus) => registerPlanIntentSubscribers(bus),
    // The sample plans of an empty table, or the one-time import of an old PLANS.CATALOG
    seed: (dataSource) => seedPlans(dataSource),
    privacy: [billingPrivacyHandler],
    // 3.1.25: what it opens to the reports (module reports)
    datasets: SUBSCRIPTION_DATASETS,
    // The sample quota of the sample plans (POST /examples/quota/export): each application declares its own in its modules
    planLimits: [{ metric: "exports_per_month" }],
    permissions: [
        // Gifting or extending a plan is a power of the platform, never of a company (multi-tenant: the admin of a company does not get it)
        { module: "SUBSCRIPTION", actions: ["CREATE", "UPDATE", "GET_ALL"], description: "Manage the subscriptions of the platform", scope: "platform" },
        // Revenue is not what whoever lists the subscriptions needs to see: its own permission (the admin gets it; assign it to a role to share it)
        { key: SUBSCRIPTION_METRICS_PERMISSION, description: "See the business metrics of the platform: MRR, ARR, churn and revenue", scope: "platform" },
        // The catalog of plans and prices of the platform (the admin gets them)
        { module: PLAN_MODULE, actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the plans", scoped: false, scope: "platform" },
        { module: PLAN_PRICE_MODULE, actions: ["CREATE", "UPDATE", "DELETE"], description: "Manage the prices of the plans", scoped: false, scope: "platform" },
        { module: COUPON_MODULE, actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the coupons", scoped: false, scope: "platform" },
        // Multi-tenant: who buys, changes or cancels the plan of the active organization (the owner and the admin)
        { key: BILLING_PERMISSION, description: "Buy, change and cancel the plan of the active organization, and redeem its coupons", grantTo: ["admin", "owner"] },
    ],
    auditedActions: [
        "subscription.activated", "subscription.renewed", "subscription.past_due", "subscription.canceled", "subscription.expired",
        "subscription.renewal_failed",
        // The important changes of the catalog
        "plan.created", "plan.updated", "plan.archived", "plan.deleted",
        "plan_price.created", "plan_price.updated", "plan_price.archived", "plan_price.deleted",
        "subscription.changed", "subscription.resumed", "subscription.change_canceled", "subscription.updated", "subscription.provider_changed", "coupon.redeemed", "billing_details.updated",
        "coupon.created", "coupon.updated", "coupon.archived", "coupon.deleted",
    ],
});

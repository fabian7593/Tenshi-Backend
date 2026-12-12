import { jobQueue, JobQueue } from "tenshi/queue/JobQueue";
import { setPlanFeaturesSource, setPlanResolver } from "tenshi/features/FeatureFlags";
import { getPlanCatalog } from "tenshi/billing/PlanCatalog";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { SubscriptionService, CHARGE_RENEWAL_JOB } from "tenshi/billing/SubscriptionService";
import { QuotaService } from "tenshi/billing/QuotaService";
import { CouponService } from "tenshi/billing/CouponService";
import { PlanChangeService } from "tenshi/billing/PlanChangeService";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { PaymentService } from "tenshi/payments/PaymentService";
import { PaymentWebhookService, PROCESS_EVENT_JOB } from "tenshi/payments/PaymentWebhookService";
import { ManualPaymentService } from "tenshi/payments/ManualPaymentService";
import { PaymentMaintenance } from "tenshi/payments/PaymentMaintenance";
import { PaymentMethodService } from "tenshi/payments/PaymentMethodService";

/*
    The services of payments and billing, built once and shared (the routes, the jobs and the
    queue handlers use the same instances), and their registration at start:

        registerPayments()   the queue handlers (webhook events, renewal charges) and the plan of
                             each user for the feature flags; safe to call more than once
        paymentServices()    { payments, webhooks, manual, maintenance, subscriptions, quotas, coupons, changes, methods }
*/

export interface PaymentServices {
    payments: PaymentService;
    webhooks: PaymentWebhookService;
    manual: ManualPaymentService;
    maintenance: PaymentMaintenance;
    subscriptions: SubscriptionService;
    quotas: QuotaService;
    /** The coupons and the changes of plan */
    coupons: CouponService;
    changes: PlanChangeService;
    /** 2.1x: the saved payment methods of each payer (principal and backup) */
    methods: PaymentMethodService;
}

let services: PaymentServices | null = null;

/** Whether a provider can charge a saved method now (false when it is off or unknown). */
function canChargeRecurring(provider: string): boolean {
    return PaymentProviderFactory.canChargeRecurring(provider);
}

export function paymentServices(): PaymentServices {
    if (services === null) {
        const subscriptions = new SubscriptionService(new SubscriptionRepository(), canChargeRecurring, async (subscription) => {
            await jobQueue.enqueue(CHARGE_RENEWAL_JOB, { subscriptionId: subscription.id }, {
                queue: "billing", // A retry (B9) is another job of the same period: renewal_attempts says which one
                idempotencyKey: `renewal:${subscription.id}:${new Date(subscription.current_period_end).toISOString()}${Number(subscription.renewal_attempts) > 0 ? `:r${subscription.renewal_attempts}` : ""}`,
            });
        });
        const coupons = new CouponService();
        const payments = new PaymentService(undefined, undefined, subscriptions);
        const methods = new PaymentMethodService();
        payments.methods = methods;
        const webhooks = new PaymentWebhookService(payments, undefined, methods);
        services = {
            coupons,
            changes: new PlanChangeService(subscriptions),
            payments,
            subscriptions,
            webhooks,
            manual: new ManualPaymentService(payments),
            maintenance: new PaymentMaintenance(payments, coupons, webhooks, methods),
            methods,
            quotas: new QuotaService(undefined, (userId) => subscriptions.planCodeOf(userId), async (userId) => (await subscriptions.planOf(userId)).quantity),
        };
    }
    return services;
}

export function registerPayments(): void {
    registerPaymentJobs();
    registerBilling();
}

/**
 * The queue handlers of the payments: the webhook events of the providers and the renewal charges
 * (the module payments registers them through its queue). Safe to call more than once.
 */
export function registerPaymentJobs(queue: Pick<JobQueue, "register"> = jobQueue): void {
    const { webhooks, maintenance } = paymentServices();
    queue.register(PROCESS_EVENT_JOB, (payload: { eventId: number }) => webhooks.processEvent(Number(payload?.eventId)), { queue: "payments" });
    queue.register(CHARGE_RENEWAL_JOB, (payload: { subscriptionId: number }) => maintenance.chargeRenewal(Number(payload?.subscriptionId)), { queue: "billing" });
}

/**
 * The plan of each user and the features of each plan for the feature flags (plan_features of the
 * database, B1): the module billing. The plan is read first (it refreshes the cache of the plans),
 * then the features come from that cache.
 */
export function registerBilling(): void {
    const { subscriptions } = paymentServices();
    setPlanResolver((userId) => subscriptions.planCodeOf(userId));
    setPlanFeaturesSource((planCode) => getPlanCatalog().cached().byCode.get(planCode)?.features ?? []);
}

/** The scheduled work of billing (jobs tenshi:subscriptions and tenshi:payments-reconcile). */
export async function runSubscriptionMaintenance(now: Date = new Date()) {
    // B1, multi-tenant: a job reaches every organization on purpose; each subscription then runs in its own
    const { result, events } = await withoutTenant("billing maintenance", async () => {
        const { maintenance, subscriptions } = paymentServices();
        // What a silent provider knows comes first: a subscription it renewed is not late
        await maintenance.askSilentProviders(now);
        return subscriptions.runMaintenance(now);
    });
    await events.publish();
    return result;
}

export async function runPaymentReconciliation(now: Date = new Date()): Promise<void> {
    const { maintenance } = paymentServices();
    await withoutTenant("payments reconciliation", async () => {
        await maintenance.reconcile(now);
        await maintenance.expireAbandoned(now);
    });
}

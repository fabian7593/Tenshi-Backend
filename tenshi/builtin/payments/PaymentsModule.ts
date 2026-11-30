import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Payment } from "@TenshiJS/entity/Payment";
import { PaymentEvent } from "@TenshiJS/entity/PaymentEvent";
import { Refund } from "@TenshiJS/entity/Refund";
import { PaymentProof } from "@TenshiJS/entity/PaymentProof";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { registerPaymentJobs, runPaymentReconciliation } from "@TenshiJS/payments";
import PaymentRoutes from "@TenshiJS/builtin/payments/routers/PaymentRoutes";

/**
 * Module payments: every kind of payment (direct, redirect, embedded, manual) with one state
 * machine, the webhooks of the providers, refunds and renewals. The webhooks and the renewals go
 * through the queue; the subscriptions are the module billing.
 */
export const paymentsModule = defineModule({
    name: "payments",
    version: "2.0.0",
    description: "Payments with Stripe, PayPal, Tilopay, a fake provider and manual payments",
    dependsOn: ["billing", "queue"],
    routes: () => [new PaymentRoutes()],
    disabledMessage: ConstMessagesJson.PAYMENTS_DISABLED,
    entities: [Payment, PaymentEvent, Refund, PaymentProof],
    migrations: [coreModuleMigrationsDir("payments")],
    jobs: [
        // Pending payments are asked to their provider; abandoned ones are canceled
        { name: "tenshi:payments-reconcile", cron: "*/15 * * * *", handler: () => runPaymentReconciliation() },
    ],
    // The webhook events of the providers and the renewal charges
    queueHandlers: (queue) => registerPaymentJobs(queue),
    permissions: [{ module: "PAYMENT", actions: ["GET_ALL", "GET_BY_ID", "UPDATE"], description: "See the payments, refund them, approve manual ones" }],
    udcTypes: ["REFUND_REASON"],
    auditedActions: ["payment.succeeded", "payment.failed", "payment.refunded", "payment.manual_approved", "payment.manual_rejected"],
});

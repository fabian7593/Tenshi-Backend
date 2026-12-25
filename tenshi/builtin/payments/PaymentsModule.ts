import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Payment } from "@TenshiJS/entity/Payment";
import { PaymentEvent } from "@TenshiJS/entity/PaymentEvent";
import { Refund } from "@TenshiJS/entity/Refund";
import { PaymentProof } from "@TenshiJS/entity/PaymentProof";
import { Receipt, ReceiptCounter } from "@TenshiJS/entity/Receipt";
import { PaymentMethod } from "@TenshiJS/entity/PaymentMethod";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { registerPaymentJobs, runPaymentReconciliation } from "@TenshiJS/payments";
import PaymentRoutes from "@TenshiJS/builtin/payments/routers/PaymentRoutes";
import { receiptsPrivacyHandler } from "@TenshiJS/builtin/payments/privacy/ReceiptsPrivacy";
import { paymentMethodsPrivacyHandler } from "@TenshiJS/builtin/payments/privacy/PaymentMethodsPrivacy";
import { registerSavedMethodCleanup } from "@TenshiJS/payments/SavedMethodCleanup";
import { registerReceiptEmail } from "@TenshiJS/builtin/payments/subscribers/ReceiptEmail";
import { registerWalletDomainSubscriber } from "@TenshiJS/payments/WalletDomains";
import { PAYMENT_DATASETS } from "@TenshiJS/builtin/payments/reports/PaymentDatasets";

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
    entities: [Payment, PaymentEvent, Refund, PaymentProof, Receipt, ReceiptCounter, PaymentMethod],
    migrations: [coreModuleMigrationsDir("payments")],
    jobs: [
        // Pending payments are asked to their provider; abandoned ones are canceled
        { name: "tenshi:payments-reconcile", cron: "*/15 * * * *", handler: () => runPaymentReconciliation() },
    ],
    // The webhook events of the providers and the renewal charges
    queueHandlers: (queue) => registerPaymentJobs(queue),
    // 3.1.25: what it opens to the reports (module reports)
    datasets: PAYMENT_DATASETS,
    permissions: [{ module: "PAYMENT", actions: ["GET_ALL", "GET_BY_ID", "UPDATE"], description: "See the payments, refund them, approve manual ones" }],
    udcLists: [{
        type: "REFUND_REASON",
        texts: {
            en: { name: "Reasons for a refund" }, es: { name: "Motivos de un reembolso" }, "pt-BR": { name: "Motivos de um reembolso" },
            ja: { name: "返金の理由" }, "zh-CN": { name: "退款原因" },
        },
    }],
    // The receipts are exported and erased with the user (the number and the amounts stay, the person goes); 2.1x: the saved payment methods too
    privacy: [receiptsPrivacyHandler, paymentMethodsPrivacyHandler],
    // The e-mail of a receipt, with its PDF (PAYMENTS.RECEIPTS.EMAIL)
    subscribers: (bus) => {
        registerReceiptEmail(bus);
        // The card a provider keeps for Tenshi (Tilopay) is removed when its subscription ends
        registerSavedMethodCleanup(bus);
        // 2.1x: a verified custom domain of a company is registered at Stripe for Apple Pay and Google Pay (PAYMENTS.PROVIDERS.STRIPE.WALLETS)
        registerWalletDomainSubscriber(bus);
    },
    auditedActions: ["payment.succeeded", "payment.failed", "payment.refunded", "payment.manual_approved", "payment.manual_rejected", "receipt.issued",
                     "payment_method.added", "payment_method.removed", "payment_method.role_changed", "payment_method.backup_charged"],
});

import { SystemNotice } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { modelBlockedNotice } from "@TenshiJS/builtin/notification/subscribers/AiMarginNotices";
import { providerRefusedNotice } from "@TenshiJS/builtin/notification/subscribers/AiProviderNotices";
import { autoPayFailedNotice } from "@TenshiJS/builtin/notification/subscribers/AutoPayNotices";
import { capReachedNotice } from "@TenshiJS/builtin/notification/subscribers/CreditCapNotices";
import { creditsExhaustedNotice, creditsExpiringNotice, creditsLowNotice } from "@TenshiJS/builtin/notification/subscribers/CreditNotices";
import { accessNotice, ownerBeforeNotice, ownerNowNotice } from "@TenshiJS/builtin/notification/subscribers/OrganizationAccessNotices";
import { conversationSharedNotice } from "@TenshiJS/builtin/notification/subscribers/ConversationSharedNotices";
import { paymentAttentionNotice } from "@TenshiJS/builtin/notification/subscribers/PaymentAttentionNotices";
import {
    backupChargedNotice, paymentFailedNotice, planEndsSoonNotice, planRenewsSoonNotice, renewalDueNotice, trialEndingNotice,
} from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { domainFailedNotice, domainRecoveredNotice } from "@TenshiJS/builtin/notification/subscribers/CustomDomainNotices";
import { closingCanceledNotice, closingScheduledNotice, organizationClosedNotice } from "@TenshiJS/builtin/notification/subscribers/OrganizationClosingNotices";
import { organizationReactivatedNotice, organizationSuspendedNotice } from "@TenshiJS/builtin/notification/subscribers/OrganizationSuspensionNotices";
import { memberPausedNotice, planFitPausedNotice } from "@TenshiJS/builtin/notification/subscribers/PlanFitNotices";
import {
    activatedNotice, canceledNotice, changeAppliedNotice, changeScheduledNotice, endedNotice, refundedNotice, resumedNotice, seatsChangedNotice,
} from "@TenshiJS/builtin/notification/subscribers/SubscriptionNotices";
import { transferApprovedNotice, transferRejectedNotice, transferToReviewNotice } from "@TenshiJS/builtin/notification/subscribers/TransferNotices";

/*
    Every notice of the framework with sample data. Two things use them: the preview of the emails (npm run tenshi email preview: a notice
    goes by email in the generic "notificationEmail" with its own text, so it renders each one in every language, light and dark) and the
    editor of the notices (NoticeTexts.ts: their variables, the examples of each one and what "send me a test" sends). A notice with several
    cases has one preview per case, the most common first. Pure: no database, no network.
*/

/** A notice of the preview: [id] names its files ("notice-subscription-activated"). */
export interface NoticePreview {
    id: string;
    notice: SystemNotice;
}

/** The pages the buttons of the notices open. */
export interface NoticeLinks {
    billing: string;
    plans: string;
    companies: string;
    brand: string;
    reviewPayment: string;
    credits: string;
    conversation: string;
}

const EXAMPLE_LINKS: NoticeLinks = Object.freeze({
    billing: "https://example.com/billing", plans: "https://example.com/billing/plans", companies: "https://example.com/account/companies", brand: "https://example.com/org/brand",
    reviewPayment: "https://example.com/platform/payments/1", credits: "https://example.com/credits",
    conversation: "https://example.com/ai/chat/1",
});

const TIME_ZONE = "UTC";
const IN_A_MONTH = "2026-02-15T00:00:00.000Z";

/** Every notice with sample data, in the order a plan lives them, with buttons to [links]. */
export function noticePreviews(links: NoticeLinks = EXAMPLE_LINKS): NoticePreview[] {
    const card = { brand: "visa", last4: "4242" };
    return [
        { id: "notice-trial-ending", notice: trialEndingNotice("Pro", "2026-01-29T00:00:00.000Z", TIME_ZONE, 1) },
        { id: "notice-trial-ending-card", notice: trialEndingNotice("Pro", "2026-01-29T00:00:00.000Z", TIME_ZONE, 1, { cardMode: "start", chargeAmount: 1900, currency: "USD", card }) },
        { id: "notice-trial-ending-free", notice: trialEndingNotice("Pro", "2026-01-29T00:00:00.000Z", TIME_ZONE, 1, { cardMode: "end", chargeAmount: 0, currency: "USD" }) },
        { id: "notice-subscription-activated", notice: activatedNotice("Pro", 1, TIME_ZONE, links.billing, { next: { at: IN_A_MONTH, total: 1900, currency: "USD" } }) },
        { id: "notice-subscription-activated-complimentary", notice: activatedNotice("Pro", 1, TIME_ZONE, links.billing, { complimentary: true, endsAt: "2026-06-30T00:00:00.000Z", defaultPlan: "Free" }) },
        { id: "notice-subscription-changed", notice: changeAppliedNotice("Starter", "Pro", 1, links.billing) },
        { id: "notice-subscription-change-scheduled", notice: changeScheduledNotice("Pro", "Starter", IN_A_MONTH, TIME_ZONE, 1, links.billing) },
        { id: "notice-subscription-seats-changed", notice: seatsChangedNotice({ planName: "Team", from: 3, to: 5 }, null, TIME_ZONE, 1, links.billing) },
        { id: "notice-subscription-seats-scheduled", notice: seatsChangedNotice({ planName: "Team", from: 5, to: 4 }, IN_A_MONTH, TIME_ZONE, 1, links.billing) },
        { id: "notice-renewal-due", notice: renewalDueNotice("Pro", IN_A_MONTH, 1900, "USD", false, links.billing, TIME_ZONE, 1) },
        { id: "notice-renewal-due-free", notice: renewalDueNotice("Pro", IN_A_MONTH, 0, "USD", false, links.billing, TIME_ZONE, 1) },
        { id: "notice-subscription-renews-soon", notice: planRenewsSoonNotice("Pro", IN_A_MONTH, 19000, "USD", card, TIME_ZONE, 1, links.billing) },
        { id: "notice-subscription-ends-soon", notice: planEndsSoonNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.plans) },
        { id: "notice-payment-failed", notice: paymentFailedNotice("Pro", "2026-02-18T00:00:00.000Z", "2026-02-22T00:00:00.000Z", TIME_ZONE, 1) },
        { id: "notice-period-ended", notice: paymentFailedNotice("Pro", null, "2026-02-22T00:00:00.000Z", TIME_ZONE, 1, false, links.billing) },
        { id: "notice-payment-method-backup-charged", notice: backupChargedNotice("Pro", { last4: "4242" }, { last4: "1881" }, 1, links.billing) },
        { id: "notice-subscription-canceled", notice: canceledNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing, { defaultPlan: "Free" }) },
        { id: "notice-subscription-resumed", notice: resumedNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing) },
        { id: "notice-subscription-resumed-by-hand", notice: resumedNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing, true) },
        { id: "notice-subscription-ended", notice: endedNotice("Pro", "Free", 1, links.billing) },
        { id: "notice-plan-fit-paused", notice: planFitPausedNotice("Acme Studio", "Starter", { invitations: 1, people: 2, workspaces: 1 }, "org-1", links.plans) },
        { id: "notice-plan-fit-member-paused", notice: memberPausedNotice("Acme Studio", "org-1", links.companies) },
        { id: "notice-custom-domain-failed", notice: domainFailedNotice("Acme Studio", "app.acme.com", 3, "org-1", links.brand) },
        { id: "notice-custom-domain-recovered", notice: domainRecoveredNotice("Acme Studio", "app.acme.com", "org-1", links.brand) },
        { id: "notice-payment-refunded", notice: refundedNotice(700, false, { paymentId: 1, paidAt: "2026-01-15T00:00:00.000Z", total: 1900, currency: "USD", receipt: "R-2026-000123", reference: "pay_123" }, TIME_ZONE) },
        { id: "notice-transfer-approved", notice: transferApprovedNotice({ paymentId: 1, reference: "PAY-123", amount: 1900, currency: "USD" }, links.billing, true) },
        { id: "notice-transfer-rejected", notice: transferRejectedNotice({ paymentId: 1, reference: "PAY-123", amount: 1900, currency: "USD" }, "The amount is not the one of the order", links.billing) },
        { id: "notice-transfer-to-review", notice: transferToReviewNotice({ paymentId: 1, reference: "PAY-123", amount: 1900, currency: "USD" }, "Acme Studio", links.reviewPayment) },
        { id: "notice-payment-needs-attention", notice: paymentAttentionNotice({ paymentId: 1, reference: "PAY-123", provider: "stripe", reason: "wrong_amount" }, links.reviewPayment) },
        { id: "notice-payment-refund-failed", notice: paymentAttentionNotice({ paymentId: 1, reference: "PAY-123", provider: "stripe", reason: "refund_failed" }, links.reviewPayment) },
        { id: "notice-credits-exhausted", notice: creditsExhaustedNotice("Acme Studio", { available: 3, needed: 12, autoPay: "none", autoPayLimit: null }, links.credits) },
        { id: "notice-credits-exhausted-top-up-full", notice: creditsExhaustedNotice("Acme Studio", { available: 3, needed: 12, autoPay: "top_up_full", autoPayLimit: 3 }, links.credits) },
        { id: "notice-credits-low", notice: creditsLowNotice("Acme Studio", { available: 380, total: 2000, usedPercent: 81 }, links.credits) },
        { id: "notice-credits-expiring", notice: creditsExpiringNotice(1200, IN_A_MONTH, TIME_ZONE, links.credits) },
        { id: "notice-credits-cap-reached", notice: capReachedNotice({ cap: "person", source: "role", limit: 500, used: 498, resetsAt: "2026-02-01T00:00:00.000Z" }) },
        { id: "notice-credits-auto-pay-failed", notice: autoPayFailedNotice({ mode: "top_up", owed: 0, reason: "card_declined", paymentId: 1 }) },
        { id: "notice-ai-model-blocked", notice: modelBlockedNotice("anthropic", "claude-opus-5-5", "below_margin", 12) },
        { id: "notice-ai-provider-refused", notice: providerRefusedNotice("anthropic", "key", 401) },
        { id: "notice-ai-provider-balance", notice: providerRefusedNotice("openai", "balance", 429) },
        { id: "notice-ai-conversation-shared", notice: conversationSharedNotice("Ana Rojas", "Wholesale returns", "1", "org-1", links.conversation) },
        { id: "notice-organization-owner-now", notice: ownerNowNotice("Acme Studio", "Ana Rojas", "org-1", links.companies) },
        { id: "notice-organization-owner-now-pay", notice: ownerNowNotice("Acme Studio", "Ana Rojas", "org-1", links.companies,
            { cardsRemoved: 1, payBefore: IN_A_MONTH, cardRenews: true, autoPayStopped: true }, links.billing, TIME_ZONE) },
        { id: "notice-organization-owner-now-by-hand", notice: ownerNowNotice("Acme Studio", "Ana Rojas", "org-1", links.companies,
            { cardsRemoved: 1, payBefore: IN_A_MONTH, cardRenews: false, autoPayStopped: false }, links.billing, TIME_ZONE) },
        { id: "notice-organization-owner-before", notice: ownerBeforeNotice("Acme Studio", "Ana Rojas", "org-1", links.companies) },
        { id: "notice-organization-owner-before-card", notice: ownerBeforeNotice("Acme Studio", "Ana Rojas", "org-1", links.companies, true) },
        { id: "notice-organization-access-added", notice: accessNotice("ADDED", "Acme Studio", "org-1", links.companies) },
        { id: "notice-organization-access-paused", notice: accessNotice("PAUSED", "Acme Studio", "org-1", links.companies) },
        { id: "notice-organization-access-back", notice: accessNotice("BACK", "Acme Studio", "org-1", links.companies) },
        { id: "notice-organization-access-removed", notice: accessNotice("REMOVED", "Acme Studio", "org-1", links.companies) },
        { id: "notice-organization-closing-scheduled", notice: closingScheduledNotice("Acme Studio", IN_A_MONTH, TIME_ZONE, "org-1") },
        { id: "notice-organization-closing-canceled", notice: closingCanceledNotice("Acme Studio", "org-1") },
        { id: "notice-organization-closed", notice: organizationClosedNotice("Acme Studio", "org-1") },
        { id: "notice-organization-suspended", notice: organizationSuspendedNotice("Acme Studio", "Unpaid invoices", "org-1") },
        { id: "notice-organization-reactivated", notice: organizationReactivatedNotice("Acme Studio", "org-1") },
    ];
}

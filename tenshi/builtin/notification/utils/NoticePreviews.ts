import { SystemNotice } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { paymentFailedNotice, renewalDueNotice, trialEndingNotice } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { domainFailedNotice, domainRecoveredNotice } from "@TenshiJS/builtin/notification/subscribers/CustomDomainNotices";
import { memberPausedNotice, planFitPausedNotice } from "@TenshiJS/builtin/notification/subscribers/PlanFitNotices";
import {
    activatedNotice, canceledNotice, changeAppliedNotice, changeScheduledNotice, endedNotice, refundedNotice, resumedNotice, seatsChangedNotice,
} from "@TenshiJS/builtin/notification/subscribers/SubscriptionNotices";

/*
    2.1p.2: the notices of the billing and of the custom domain (BillingNotices, PlanFitNotices, SubscriptionNotices, CustomDomainNotices) with sample data, for the preview of the
    emails (npm run tenshi email preview): a notice goes by email in the generic "notificationEmail" with its own text, so the
    preview renders each one in every language of the preview, light and dark. Pure: no database, no network.
*/

/** A notice of the preview: [id] names its files ("notice-subscription-activated"). */
export interface NoticePreview {
    id: string;
    notice: SystemNotice;
}

const TIME_ZONE = "UTC";
const BILLING_URL = "https://example.com/billing";
const PLANS_URL = "https://example.com/billing/plans";
const BRAND_URL = "https://example.com/org/brand";
const IN_A_MONTH = "2026-02-15T00:00:00.000Z";

/** Every one of those notices with sample data, in the order a plan lives them. */
export function noticePreviews(): NoticePreview[] {
    const card = { brand: "visa", last4: "4242" };
    return [
        { id: "notice-trial-ending", notice: trialEndingNotice("Pro", "2026-01-29T00:00:00.000Z", TIME_ZONE, 1) },
        { id: "notice-trial-ending-card", notice: trialEndingNotice("Pro", "2026-01-29T00:00:00.000Z", TIME_ZONE, 1, { cardMode: "start", chargeAmount: 1900, currency: "USD", card }) },
        { id: "notice-subscription-activated", notice: activatedNotice("Pro", 1, TIME_ZONE, BILLING_URL, { next: { at: IN_A_MONTH, total: 1900, currency: "USD" } }) },
        { id: "notice-subscription-activated-complimentary", notice: activatedNotice("Pro", 1, TIME_ZONE, BILLING_URL, { complimentary: true, endsAt: "2026-06-30T00:00:00.000Z", defaultPlan: "Free" }) },
        { id: "notice-subscription-changed", notice: changeAppliedNotice("Starter", "Pro", 1, BILLING_URL) },
        { id: "notice-subscription-change-scheduled", notice: changeScheduledNotice("Pro", "Starter", IN_A_MONTH, TIME_ZONE, 1, BILLING_URL) },
        { id: "notice-subscription-seats-changed", notice: seatsChangedNotice({ planName: "Team", from: 3, to: 5 }, null, TIME_ZONE, 1, BILLING_URL) },
        { id: "notice-subscription-seats-scheduled", notice: seatsChangedNotice({ planName: "Team", from: 5, to: 4 }, IN_A_MONTH, TIME_ZONE, 1, BILLING_URL) },
        { id: "notice-renewal-due", notice: renewalDueNotice("Pro", IN_A_MONTH, 1900, "USD", false, BILLING_URL, TIME_ZONE, 1) },
        { id: "notice-payment-failed", notice: paymentFailedNotice("Pro", "2026-02-18T00:00:00.000Z", "2026-02-22T00:00:00.000Z", TIME_ZONE, 1) },
        { id: "notice-subscription-canceled", notice: canceledNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, BILLING_URL, { defaultPlan: "Free" }) },
        { id: "notice-subscription-resumed", notice: resumedNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, BILLING_URL) },
        { id: "notice-subscription-ended", notice: endedNotice("Pro", "Free", 1, BILLING_URL) },
        { id: "notice-plan-fit-paused", notice: planFitPausedNotice("Acme Studio", "Starter", { invitations: 1, people: 2, workspaces: 1 }, "org-1", PLANS_URL) },
        { id: "notice-plan-fit-member-paused", notice: memberPausedNotice("Acme Studio", "org-1", "https://example.com/account/companies") },
        { id: "notice-custom-domain-failed", notice: domainFailedNotice("Acme Studio", "app.acme.com", 3, "org-1", BRAND_URL) },
        { id: "notice-custom-domain-recovered", notice: domainRecoveredNotice("Acme Studio", "app.acme.com", "org-1", BRAND_URL) },
        { id: "notice-payment-refunded", notice: refundedNotice(700, false, { paymentId: 1, paidAt: "2026-01-15T00:00:00.000Z", total: 1900, currency: "USD", receipt: "R-2026-000123", reference: "pay_123" }, TIME_ZONE) },
    ];
}

import { SystemNotice } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { paymentFailedNotice, renewalDueNotice, trialEndingNotice } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { domainFailedNotice, domainRecoveredNotice } from "@TenshiJS/builtin/notification/subscribers/CustomDomainNotices";
import { closingCanceledNotice, closingScheduledNotice, organizationClosedNotice } from "@TenshiJS/builtin/notification/subscribers/OrganizationClosingNotices";
import { organizationReactivatedNotice, organizationSuspendedNotice } from "@TenshiJS/builtin/notification/subscribers/OrganizationSuspensionNotices";
import { memberPausedNotice, planFitPausedNotice } from "@TenshiJS/builtin/notification/subscribers/PlanFitNotices";
import {
    activatedNotice, canceledNotice, changeAppliedNotice, changeScheduledNotice, endedNotice, refundedNotice, resumedNotice, seatsChangedNotice,
} from "@TenshiJS/builtin/notification/subscribers/SubscriptionNotices";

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
}

const EXAMPLE_LINKS: NoticeLinks = Object.freeze({
    billing: "https://example.com/billing", plans: "https://example.com/billing/plans", companies: "https://example.com/account/companies", brand: "https://example.com/org/brand",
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
        { id: "notice-payment-failed", notice: paymentFailedNotice("Pro", "2026-02-18T00:00:00.000Z", "2026-02-22T00:00:00.000Z", TIME_ZONE, 1) },
        { id: "notice-period-ended", notice: paymentFailedNotice("Pro", null, "2026-02-22T00:00:00.000Z", TIME_ZONE, 1, false, links.billing) },
        { id: "notice-subscription-canceled", notice: canceledNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing, { defaultPlan: "Free" }) },
        { id: "notice-subscription-resumed", notice: resumedNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing) },
        { id: "notice-subscription-resumed-by-hand", notice: resumedNotice("Pro", IN_A_MONTH, TIME_ZONE, 1, links.billing, true) },
        { id: "notice-subscription-ended", notice: endedNotice("Pro", "Free", 1, links.billing) },
        { id: "notice-plan-fit-paused", notice: planFitPausedNotice("Acme Studio", "Starter", { invitations: 1, people: 2, workspaces: 1 }, "org-1", links.plans) },
        { id: "notice-plan-fit-member-paused", notice: memberPausedNotice("Acme Studio", "org-1", links.companies) },
        { id: "notice-custom-domain-failed", notice: domainFailedNotice("Acme Studio", "app.acme.com", 3, "org-1", links.brand) },
        { id: "notice-custom-domain-recovered", notice: domainRecoveredNotice("Acme Studio", "app.acme.com", "org-1", links.brand) },
        { id: "notice-payment-refunded", notice: refundedNotice(700, false, { paymentId: 1, paidAt: "2026-01-15T00:00:00.000Z", total: 1900, currency: "USD", receipt: "R-2026-000123", reference: "pay_123" }, TIME_ZONE) },
        { id: "notice-organization-closing-scheduled", notice: closingScheduledNotice("Acme Studio", IN_A_MONTH, TIME_ZONE, "org-1") },
        { id: "notice-organization-closing-canceled", notice: closingCanceledNotice("Acme Studio", "org-1") },
        { id: "notice-organization-closed", notice: organizationClosedNotice("Acme Studio", "org-1") },
        { id: "notice-organization-suspended", notice: organizationSuspendedNotice("Acme Studio", "Unpaid invoices", "org-1") },
        { id: "notice-organization-reactivated", notice: organizationReactivatedNotice("Acme Studio", "org-1") },
    ];
}

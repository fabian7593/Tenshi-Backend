import ConfigManager from "@TenshiJS/config/ConfigManager";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { PaymentEventPayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { formatMoney } from "@TenshiJS/i18n/Formats";
import { joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { companyNoticeLink, emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { platformPeopleWith } from "@TenshiJS/builtin/notification/utils/PlatformPeople";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.27: what happened to a payment made by hand (a bank transfer, SINPE Movil). The customer paid outside the app and waits for a
    person to look at it, so nobody but Tenshi can tell them the answer:

      TRANSFER_APPROVED   the money arrived. In the app; also by email only when PAYMENTS.RECEIPTS.EMAIL is off, because the email of the
                          receipt already says it was paid (never two emails for the same thing)
      TRANSFER_REJECTED   it did not arrive, or the receipt is wrong: the reason the admin wrote and what to do. In the app and by email
      TRANSFER_TO_REVIEW  the other side: a customer sent the receipt of a transfer, and it waits until somebody of the platform decides.
                          To who may decide (payment.update on the platform), once per payment, in the app and by email

    The people of the first two: the one who paid and the ones who pay in the company (billingRecipients). They do not depend on
    NOTIFICATIONS.BILLING_UPDATES_ENABLED, which is for the SaaS whose provider already writes to the customers: no provider knows about a
    transfer. The texts are in tenshi/data/json/i18n/notices.<language>.json (transferApproved.*, transferRejected.*, transferToReview.*).
*/

const say = textsFor("notices");

export const TRANSFER_NOTICES = Object.freeze({ APPROVED: "TRANSFER_APPROVED", REJECTED: "TRANSFER_REJECTED", TO_REVIEW: "TRANSFER_TO_REVIEW" });

/** The longest reason that fits in a notice (the admin may have written a whole letter). */
const REASON_LIMIT = 300;

/** The payment a notice of a transfer talks about. */
export type TransferPayment = Pick<PaymentEventPayload, "paymentId" | "reference" | "amount" | "currency">;

/** What the admin wrote, out of the failure reason of the payment ("rejected: the amount is another one"); null when it wrote nothing. */
export function rejectionReason(reason: string | null): string | null {
    const written = String(reason ?? "").replace(/^rejected(: ?|$)/, "").trim().replace(/[.。]+$/, "");
    if (written === "") return null;
    return written.length > REASON_LIMIT ? `${Array.from(written).slice(0, REASON_LIMIT).join("")}…` : written;
}

/** Whether a payment failed because an admin rejected it: a manual payment that nobody paid expires, it is not rejected. */
export function wasRejected(event: Pick<PaymentEventPayload, "flow"> & { reason: string | null }): boolean {
    return event.flow === "manual" && /^rejected(:|$)/.test(String(event.reason ?? ""));
}

const payloadOf = (payment: TransferPayment) => ({
    payment_id: payment.paymentId, reference: payment.reference, amount: payment.amount, currency: payment.currency,
});

const buttonOf = (url: string, key: "button.openBilling" | "button.reviewTransfer" = "button.openBilling"): Pick<SystemNotice, "button"> =>
    url !== "" ? { button: { label: inEveryLanguage(language => say(language, key)), url } } : {};

/** The transfer arrived. [email] false: the receipt goes by email, so this one stays in the app. */
export function transferApprovedNotice(payment: TransferPayment, billingUrl: string, email: boolean): SystemNotice {
    return {
        code: TRANSFER_NOTICES.APPROVED, type: "BILLING", email,
        texts: inEveryLanguage(language => {
            const variables = { amount: formatMoney(payment.amount, payment.currency, language), number: payment.reference };
            return {
                subject: say(language, "transferApproved.subject", variables), message: say(language, "transferApproved.message", variables),
                variables,
            };
        }),
        payload: payloadOf(payment), ...buttonOf(billingUrl),
    };
}

/** The transfer was not accepted: [reason] is what the admin wrote (null: nothing). */
export function transferRejectedNotice(payment: TransferPayment, reason: string | null, billingUrl: string): SystemNotice {
    return {
        code: TRANSFER_NOTICES.REJECTED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { amount: formatMoney(payment.amount, payment.currency, language), number: payment.reference, reason: reason ?? "" };
            return {
                subject: say(language, "transferRejected.subject", variables),
                message: joinSentences(language, [
                    say(language, "transferRejected.message", variables), reason ? say(language, "transferRejected.reason", variables) : null,
                    say(language, "transferRejected.next"),
                ]),
                ...(reason ? { short: say(language, "transferRejected.reason", variables) } : {}),
                variables,
            };
        }),
        payload: { ...payloadOf(payment), reason }, ...buttonOf(billingUrl),
    };
}

/** A customer sent the receipt of a transfer: [payer] is who it is from (a company, or the person). */
export function transferToReviewNotice(payment: TransferPayment, payer: string, reviewUrl: string): SystemNotice {
    return {
        code: TRANSFER_NOTICES.TO_REVIEW, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { amount: formatMoney(payment.amount, payment.currency, language), number: payment.reference, payer };
            return {
                subject: say(language, "transferToReview.subject", variables), message: say(language, "transferToReview.message", variables),
                variables,
            };
        }),
        payload: payloadOf(payment), ...buttonOf(reviewUrl, "button.reviewTransfer"),
    };
}

/** The name of who pays: the company, or the person when there is none (its email when it has no name). */
async function payerName(paymentId: number): Promise<string> {
    const rows: Array<{ company: string | null; person: string; email: string }> = await (await Database.getInstance()).query(
        "SELECT o.name AS company, TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS person, u.email FROM payments p " +
        "INNER JOIN users u ON u.id = p.user_id LEFT JOIN organizations o ON o.id = p.organization_id WHERE p.id = ? LIMIT 1", [paymentId]);
    return rows[0]?.company || rows[0]?.person || rows[0]?.email || "";
}

/** Who is told: the person who paid (a member may pay a pack without seeing the billing of the company) and the ones who pay in it; and the page of that company. */
async function toldOf(event: PaymentEventPayload): Promise<{ people: string[]; billingUrl: string }> {
    const rows: Array<{ organization_id: string | null }> = await (await Database.getInstance()).query(
        "SELECT organization_id FROM payments WHERE id = ? LIMIT 1", [event.paymentId]);
    const organizationId = rows[0]?.organization_id ?? null;
    return { people: [...new Set([event.userId, ...await billingRecipients(event.userId, organizationId)])], billingUrl: companyNoticeLink("billing", organizationId) };
}

export function registerTransferNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("payment.succeeded", async (event) => {
        if (event.flow !== "manual") return;
        const receiptByEmail = ConfigManager.getInstance().getConfig().PAYMENTS.RECEIPTS.EMAIL === true && event.amount > 0;
        const { people, billingUrl } = await toldOf(event);
        await noticeUsers(people, transferApprovedNotice(event, billingUrl, !receiptByEmail));
    }, { mode: "async", name: "notification:transfer-approved" });

    bus.on("payment.proof_uploaded", async (event) => {
        if (!event.first) return;
        await noticeUsers(await platformPeopleWith("payment.update"),
            transferToReviewNotice(event, await payerName(event.paymentId), emailLink("review_payment", String(event.paymentId))));
    }, { mode: "async", name: "notification:transfer-to-review" });

    bus.on("payment.failed", async (event) => {
        if (!wasRejected(event)) return;
        const { people, billingUrl } = await toldOf(event);
        await noticeUsers(people, transferRejectedNotice(event, rejectionReason(event.reason), billingUrl));
    }, { mode: "async", name: "notification:transfer-rejected" });
}

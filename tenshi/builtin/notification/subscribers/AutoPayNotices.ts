import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { AutoPayFailedPayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.3: when an automatic payment of AI credits pauses (its charge failed, or there is no card or
    pack to charge), the member who chose it and the people who pay in the company are told (notice
    and email, in their language; the member may have left): why, and what to do. An overage that could not be charged also pauses the AI until it is paid. The texts
    are in tenshi/data/json/i18n/notices.<language>.json (autoPayFailed.*).
*/

const say = textsFor("notices");

export const AUTO_PAY_NOTICES = Object.freeze({ FAILED: "CREDITS_AUTO_PAY_FAILED" });

/** The notice of an automatic payment that paused. */
export function autoPayFailedNotice(event: Pick<AutoPayFailedPayload, "mode" | "owed" | "reason" | "paymentId">): SystemNotice {
    const which = event.mode === "overage" && event.owed > 0 ? "overage" : "top_up";
    return {
        code: AUTO_PAY_NOTICES.FAILED, type: "BILLING",
        texts: inEveryLanguage(language => ({
            subject: say(language, `autoPayFailed.subject.${which}`),
            message: say(language, `autoPayFailed.${which}`, { reason: event.reason, owed: String(event.owed) }),
            variables: { reason: event.reason, owed: String(event.owed) },
        })),
        payload: { mode: event.mode, owed: event.owed, payment_id: event.paymentId },
    };
}

export function registerAutoPayNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("credits.auto_pay_failed", async (event) => {
        await noticeUsers([...new Set([event.payerId, ...await billingRecipients(event.payerId, event.organizationId)])], autoPayFailedNotice(event));
    }, { mode: "async", name: "notification:credits-auto-pay-failed" });
}

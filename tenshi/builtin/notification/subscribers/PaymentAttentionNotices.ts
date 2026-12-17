import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { PaymentAttentionPayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { platformPeopleWith } from "@TenshiJS/builtin/notification/utils/PlatformPeople";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.27: money came in, or went back, in a way no rule can settle (payment.needs_attention, tenshi/billing/TellPlatform.ts): another amount
    was paid, a refund failed, what was bought could not be given... It was only a line in the error log, so a customer could wait for days.
    Who may manage the payments of the platform (payment.update) is told what happened and what to decide, in the app and by email, with the
    button of the payment. The texts are in tenshi/data/json/i18n/notices.<language>.json (paymentAttention.*).
*/

const say = textsFor("notices");

export const PAYMENT_ATTENTION_NOTICES = Object.freeze({ NEEDED: "PAYMENT_NEEDS_ATTENTION" });

/** The notice of a payment somebody has to look at ([paymentUrl] "": the provider charged something Tenshi has no payment for). */
export function paymentAttentionNotice(event: Pick<PaymentAttentionPayload, "paymentId" | "reference" | "provider" | "reason">, paymentUrl: string): SystemNotice {
    return {
        code: PAYMENT_ATTENTION_NOTICES.NEEDED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { number: event.reference, provider: event.provider };
            return { subject: say(language, "paymentAttention.subject", variables), message: say(language, `paymentAttention.${event.reason}`, variables), variables };
        }),
        payload: { payment_id: event.paymentId, reference: event.reference, provider: event.provider, reason: event.reason },
        ...(paymentUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.openPayment")), url: paymentUrl } } : {}),
    };
}

export function registerPaymentAttentionNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("payment.needs_attention", async (event) => {
        await noticeUsers(await platformPeopleWith("payment.update"),
            paymentAttentionNotice(event, event.paymentId > 0 ? emailLink("review_payment", String(event.paymentId)) : ""));
    }, { mode: "async", name: "notification:payment-needs-attention" });
}

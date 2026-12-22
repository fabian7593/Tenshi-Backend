import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { CreditCapReachedPayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { SystemNotice, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";

/*
    3.1.5: when a monthly cap of the credits refuses a call, the person is told (notice and email, in its
    language): which cap, how much was used, and when it starts again. The cap of the whole wallet also
    tells who manages the billing (they can raise it). A cap of 0 says the credits are turned off.
    Once a month per cap and person (tenshi/credits/CreditCaps.ts). The texts are in
    tenshi/data/json/i18n/notices.<language>.json (capReached.*).
*/

const say = textsFor("notices");

export const CREDIT_CAP_NOTICES = Object.freeze({ REACHED: "CREDITS_CAP_REACHED" });

/** The notice of a cap that refused a call. */
export function capReachedNotice(event: Pick<CreditCapReachedPayload, "cap" | "source" | "limit" | "used" | "resetsAt">): SystemNotice {
    const which = `${event.cap}${event.limit === 0 ? "_none" : ""}`;
    return {
        code: CREDIT_CAP_NOTICES.REACHED, type: "BILLING",
        texts: inEveryLanguage(language => {
            // The caps start again on the first day of the month, UTC
            const variables = { limit: String(event.limit), used: String(event.used), resets: noticeDate(event.resetsAt, language, "UTC") };
            return { subject: say(language, `capReached.subject.${event.cap}`), message: say(language, `capReached.${which}`, variables), variables };
        }),
        payload: { cap: event.cap, source: event.source, limit: event.limit, used: event.used, resets_at: event.resetsAt },
    };
}

/**
 * Who is told: the person; for the cap of the wallet, also who manages the billing. A person inside the client of an agency is not told the cap
 * of the wallet: it is of the agency, and the screen already said to ask the agency.
 */
export async function capReachedRecipients(event: Pick<CreditCapReachedPayload, "cap" | "userId" | "ownerId" | "organizationId"> & { usedBy?: string | null }): Promise<string[]> {
    const person = event.userId !== null && !(event.cap === "wallet" && event.usedBy) ? [event.userId] : [];
    const payers = event.cap === "wallet" ? await billingRecipients(event.userId ?? event.ownerId, event.organizationId) : [];
    return [...new Set([...person, ...payers])];
}

export function registerCreditCapNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("credits.cap_reached", async (event) => {
        await noticeUsers(await capReachedRecipients(event), capReachedNotice(event));
    }, { mode: "async", name: "notification:credits-cap-reached" });
}

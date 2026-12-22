import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { CreditsExhaustedPayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { formatNumber, formatPercent } from "@TenshiJS/i18n/Formats";
import { joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { companyNoticeLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { billingMembersOf, billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { SystemNotice, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.27: the AI credits of a company, told to the people who pay for them:

      CREDITS_EXHAUSTED   there were not enough for a call. The person who made it sees it on the screen; who pays was not there, and the AI
                          of everybody waits for them. Once until credits come in again, and it says why no automatic payment helps. Without
                          companies there is nobody else to tell, so it is not sent
      CREDITS_LOW         most of them are used (CREDITS.LOW_NOTICE_PERCENT, 80 %): there is time to do something. Once until there are enough
                          again; not while an automatic purchase takes care of it. An agency gets it for what its clients use too
      CREDITS_EXPIRING    credits they bought expire soon (CREDITS.EXPIRY_NOTICE_DAYS): how many and when. The ones the plan gives each month
                          are not announced: they come back with the next month

    The texts are in tenshi/data/json/i18n/notices.<language>.json (creditsExhausted.*, creditsLow.*, creditsExpiring.*).
*/

const say = textsFor("notices");

export const CREDIT_NOTICES = Object.freeze({ EXHAUSTED: "CREDITS_EXHAUSTED", LOW: "CREDITS_LOW", EXPIRING: "CREDITS_EXPIRING" });

const buttonOf = (creditsUrl: string): Pick<SystemNotice, "button"> =>
    creditsUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.seeCredits")), url: creditsUrl } } : {};

/** {name} (the company), {left} and {needed} (the credits), with why nothing is bought by itself. */
export function creditsExhaustedNotice(name: string, event: Pick<CreditsExhaustedPayload, "available" | "needed" | "autoPay" | "autoPayLimit">,
                                       creditsUrl: string): SystemNotice {
    return {
        code: CREDIT_NOTICES.EXHAUSTED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { name, left: formatNumber(event.available, language), needed: formatNumber(event.needed, language) };
            return {
                subject: say(language, "creditsExhausted.subject", variables),
                message: joinSentences(language, [say(language, "creditsExhausted.message", variables),
                    say(language, `creditsExhausted.${event.autoPay}`, { limit: formatNumber(event.autoPayLimit ?? 0, language) })]),
                variables,
            };
        }),
        payload: { available: event.available, needed: event.needed, auto_pay: event.autoPay }, ...buttonOf(creditsUrl),
    };
}

/** {name} (the company; null: a person without companies), {percent}, {left} and {total}: most of the credits are used. */
export function creditsLowNotice(name: string | null, event: Pick<TenshiEventMap["credits.low"], "available" | "total" | "usedPercent">, creditsUrl: string): SystemNotice {
    const who = name === null ? "person" : "company";
    return {
        code: CREDIT_NOTICES.LOW, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { name: name ?? "", percent: formatPercent(event.usedPercent, language),
                                left: formatNumber(event.available, language), total: formatNumber(event.total, language) };
            return { subject: say(language, `creditsLow.subject.${who}`, variables),
                     message: joinSentences(language, [say(language, `creditsLow.message.${who}`, variables), say(language, "creditsLow.next")]), variables };
        }),
        payload: { available: event.available, total: event.total, used_percent: event.usedPercent }, ...buttonOf(creditsUrl),
    };
}

/** {credits} and {date}: the ones that were bought and expire soon. */
export function creditsExpiringNotice(credits: number, expiresAt: string, timeZone: string, creditsUrl: string): SystemNotice {
    return {
        code: CREDIT_NOTICES.EXPIRING, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { credits: formatNumber(credits, language), date: noticeDate(expiresAt, language, timeZone) };
            return { subject: say(language, "creditsExpiring.subject", variables), message: say(language, "creditsExpiring.message", variables), variables };
        }),
        payload: { credits, expires_at: expiresAt }, ...buttonOf(creditsUrl),
    };
}

export function registerCreditNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    const companyName = async (organizationId: string): Promise<string> => {
        const rows: Array<{ name: string }> = await (await Database.getInstance()).query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
        return String(rows[0]?.name ?? "");
    };

    bus.on("credits.exhausted", async (event) => {
        if (event.organizationId === null) return;
        await noticeUsers(await billingMembersOf(event.organizationId),
            creditsExhaustedNotice(await companyName(event.organizationId), event, companyNoticeLink("credits", event.organizationId)));
    }, { mode: "async", name: "notification:credits-exhausted" });

    bus.on("credits.low", async (event) => {
        await noticeUsers(await billingRecipients(event.ownerId, event.organizationId),
            creditsLowNotice(event.organizationId === null ? null : await companyName(event.organizationId), event, companyNoticeLink("credits", event.organizationId)));
    }, { mode: "async", name: "notification:credits-low" });

    bus.on("credits.expiring", async (event) => {
        await noticeUsers(await billingRecipients(event.ownerId, event.organizationId),
            creditsExpiringNotice(event.credits, event.expiresAt, ConfigManager.getInstance().getConfig().PLANS.TIMEZONE, companyNoticeLink("credits", event.organizationId)));
    }, { mode: "async", name: "notification:credits-expiring" });
}

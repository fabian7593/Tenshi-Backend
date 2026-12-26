import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { PayerChangePayload, TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { Language, joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { companyNoticeLink, emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { SystemNotice, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.27: somebody else changed what a person can do in a company, and that person was not looking:

      ORGANIZATION_OWNER_NOW       the company (or the workspace an agency hands over) is theirs now: they decide and they pay. When the plan
                                   was paid with the card of who left, until when it runs and that they have to add theirs (PayerChange.ts)
      ORGANIZATION_OWNER_BEFORE    they handed it over. They know it, but if it was not them this email is how they find out. Their card is out
      ORGANIZATION_ACCESS_ADDED    they were added without an invitation
      ORGANIZATION_ACCESS_PAUSED   their access was put on pause by a person (the pause of the plan has its own notice: PlanFitNotices)
      ORGANIZATION_ACCESS_BACK     it came back, by a person or because the plan has room again
      ORGANIZATION_ACCESS_REMOVED  they were taken out

    Nothing is said of what the person did or already knows: who makes a company, accepts an invitation or leaves gets none. In the app and
    by email, with the button of their companies. The texts are in tenshi/data/json/i18n/notices.<language>.json (ownerNow.*, access*.*).
*/

const say = textsFor("notices");

export const ORGANIZATION_ACCESS_NOTICES = Object.freeze({
    OWNER_NOW: "ORGANIZATION_OWNER_NOW", OWNER_BEFORE: "ORGANIZATION_OWNER_BEFORE", ADDED: "ORGANIZATION_ACCESS_ADDED",
    PAUSED: "ORGANIZATION_ACCESS_PAUSED", BACK: "ORGANIZATION_ACCESS_BACK", REMOVED: "ORGANIZATION_ACCESS_REMOVED",
});

/** The prefix of the texts of each change of access. */
const ACCESS_TEXTS = Object.freeze({ ADDED: "accessAdded", PAUSED: "accessPaused", BACK: "accessBack", REMOVED: "accessRemoved" });

const buttonOf = (companiesUrl: string): Pick<SystemNotice, "button"> =>
    companiesUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.myCompanies")), url: companiesUrl } } : {};

/** What the new owner has to know about the payments ("" when nothing changed): {from} and {date}, the day the plan runs until. */
function paymentSentences(language: Language, from: string, payment: PayerChangePayload, timeZone: string): string {
    return joinSentences(language, [
        ...(payment.cardsRemoved > 0 ? [say(language, "ownerNow.cardOut", { from })] : []),
        ...(payment.payBefore !== null ? [say(language, payment.cardRenews ? "ownerNow.addCard" : "ownerNow.payBefore", { date: noticeDate(payment.payBefore, language, timeZone) })] : []),
        ...(payment.autoPayStopped ? [say(language, "ownerNow.autoPayOff")] : []),
    ]);
}

/**
 * {name} (the company) and {from} (the person, or the agency, that handed it over). [payment]: the card that left and until when the plan runs;
 * with something to pay the button opens the billing of the company.
 */
export function ownerNowNotice(name: string, from: string, organizationId: string, companiesUrl: string,
                               payment: PayerChangePayload | null = null, billingUrl: string = "", timeZone: string = "UTC"): SystemNotice {
    const pays = payment !== null && payment.payBefore !== null && billingUrl !== "";
    return {
        code: ORGANIZATION_ACCESS_NOTICES.OWNER_NOW, type: "SYSTEM",
        texts: inEveryLanguage(language => {
            const variables = { name, from };
            const toPay = payment === null ? "" : paymentSentences(language, from, payment, timeZone);
            const message = say(language, "ownerNow.message", variables);
            return {
                subject: say(language, "ownerNow.subject", variables),
                message: toPay === "" ? message : joinSentences(language, [message, toPay]), variables,
                // The bell shows one short text: what there is to do, not the title again
                ...(toPay === "" ? {} : { short: toPay }),
            };
        }),
        payload: { organization_id: organizationId, ...(payment?.payBefore ? { pay_before: payment.payBefore } : {}) },
        ...(pays ? { button: { label: inEveryLanguage(language => say(language, "button.openBilling")), url: billingUrl } } : buttonOf(companiesUrl)),
    };
}

/** {name} (the company) and {to} (its new owner). [cardOut]: a card of theirs was taken out of the company. */
export function ownerBeforeNotice(name: string, to: string, organizationId: string, companiesUrl: string, cardOut: boolean = false): SystemNotice {
    return {
        code: ORGANIZATION_ACCESS_NOTICES.OWNER_BEFORE, type: "SECURITY", always: true,
        texts: inEveryLanguage(language => {
            const variables = { name, to };
            return {
                subject: say(language, "ownerBefore.subject", variables),
                message: say(language, cardOut ? "ownerBefore.messageCard" : "ownerBefore.message", variables), variables,
                ...(cardOut ? { short: say(language, "ownerBefore.cardOut") } : {}),
            };
        }),
        payload: { organization_id: organizationId }, ...buttonOf(companiesUrl),
    };
}

/** What happened to the access of a person to the company [name]. */
export function accessNotice(change: keyof typeof ACCESS_TEXTS, name: string, organizationId: string, companiesUrl: string): SystemNotice {
    return {
        code: ORGANIZATION_ACCESS_NOTICES[change], type: "SYSTEM",
        texts: inEveryLanguage(language => ({
            subject: say(language, `${ACCESS_TEXTS[change]}.subject`, { name }), message: say(language, `${ACCESS_TEXTS[change]}.message`, { name }), variables: { name },
        })),
        payload: { organization_id: organizationId }, ...buttonOf(companiesUrl),
    };
}

/** The change of access that [changes] of a member says to them, or null (only its role changed). */
export function accessChangeOf(changes: Record<string, { from: unknown; to: unknown }>): "PAUSED" | "BACK" | null {
    if (changes.status?.to === "suspended") return "PAUSED";
    return changes.status?.to === "active" ? "BACK" : null;
}

async function nameOfCompany(id: string): Promise<string> {
    const rows: Array<{ name: string }> = await (await Database.getInstance()).query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [id]);
    return String(rows[0]?.name ?? "");
}

/** How a person is called in the notice of another one: the name, else the email. */
async function nameOfPerson(id: string): Promise<string> {
    const rows: Array<{ name: string | null; email: string }> = await (await Database.getInstance()).query(
        "SELECT TRIM(CONCAT_WS(' ', first_name, last_name)) AS name, email FROM users WHERE id = ? LIMIT 1", [id]);
    return String(rows[0]?.name || rows[0]?.email || "");
}

export function registerOrganizationAccessNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    const tell = async (userId: string, change: keyof typeof ACCESS_TEXTS, organizationId: string) => {
        await noticeUsers([userId], accessNotice(change, await nameOfCompany(organizationId), organizationId, emailLink("companies")));
    };

    const tellNewOwner = async (userId: string, name: string, from: string, organizationId: string, payment: PayerChangePayload) => {
        await noticeUsers([userId], ownerNowNotice(name, from, organizationId, emailLink("companies"), payment, companyNoticeLink("billing", organizationId),
            ConfigManager.getInstance().getConfig().PLANS.TIMEZONE));
    };

    bus.on("organization.ownership_transferred", async (event) => {
        const name = await nameOfCompany(event.organizationId);
        await tellNewOwner(event.toUserId, name, await nameOfPerson(event.fromUserId), event.organizationId, event.payment);
        await noticeUsers([event.fromUserId], ownerBeforeNotice(name, await nameOfPerson(event.toUserId), event.organizationId, emailLink("companies"),
            event.payment.cardsRemoved > 0));
    }, { mode: "async", name: "notification:organization-owner-changed" });

    bus.on("organization.client_transferred", async (event) => {
        await tellNewOwner(event.toUserId, await nameOfCompany(event.organizationId), await nameOfCompany(event.agencyId), event.organizationId, event.payment);
    }, { mode: "async", name: "notification:organization-client-handed-over" });

    bus.on("organization.member_added", async (event) => {
        if (event.via === "direct") await tell(event.userId, "ADDED", event.organizationId);
    }, { mode: "async", name: "notification:organization-access-added" });

    bus.on("organization.member_changed", async (event) => {
        const change = accessChangeOf(event.changes);
        // The pause of the plan has its own notice, which says that it is the plan
        if (change === null || (change === "PAUSED" && event.via === "plan_limit")) return;
        await tell(event.userId, change, event.organizationId);
    }, { mode: "async", name: "notification:organization-access-changed" });

    bus.on("organization.member_removed", async (event) => {
        if (event.via !== undefined || event.context.actorId === event.userId) return;
        await tell(event.userId, "REMOVED", event.organizationId);
    }, { mode: "async", name: "notification:organization-access-removed" });
}

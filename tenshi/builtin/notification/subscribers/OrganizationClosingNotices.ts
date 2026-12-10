import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { SystemNotice, activeMemberIds, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B7: the members of an organization are told when its closing is scheduled for the last paid day, when the owner undoes it,
    and when it closes. The notices are of the module notification (one per member, in its language, plus the email); their texts
    are in tenshi/data/json/i18n/notices.<language>.json.
    They run in the background: the closing never waits for them nor fails because of them.
*/

const say = textsFor("notices");

export const ORGANIZATION_CLOSING_NOTICES = Object.freeze({
    SCHEDULED: "ORGANIZATION_CLOSING_SCHEDULED",
    CANCELED: "ORGANIZATION_CLOSING_CANCELED",
    CLOSED: "ORGANIZATION_CLOSED",
});

async function nameOf(organizationId: string): Promise<string> {
    const dataSource = await Database.getInstance();
    const rows: Array<{ name: string }> = await dataSource.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
    return rows[0]?.name ?? "";
}

/** The notice of a closing that waits for [closesAt]. */
export function closingScheduledNotice(name: string, closesAt: string, timeZone: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_CLOSING_NOTICES.SCHEDULED, type: "SYSTEM",
        texts: inEveryLanguage(language => {
            const variables = { name, date: noticeDate(closesAt, language, timeZone) };
            return {
                subject: say(language, "closingScheduled.subject", variables), message: say(language, "closingScheduled.message", variables),
                short: say(language, "closingScheduled.short", variables), variables,
            };
        }),
        payload: { organization_id: organizationId, closes_at: closesAt },
    };
}

/** The notice of a closing the owner undid. */
export function closingCanceledNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_CLOSING_NOTICES.CANCELED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({ subject: say(language, "closingCanceled.subject", { name }), message: say(language, "closingCanceled.message", { name }), variables: { name } })),
        payload: { organization_id: organizationId },
    };
}

/** The notice of an organization that closed. */
export function organizationClosedNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_CLOSING_NOTICES.CLOSED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({ subject: say(language, "closed.subject", { name }), message: say(language, "closed.message", { name }), variables: { name } })),
        payload: { organization_id: organizationId },
    };
}

export function registerOrganizationClosingNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.closing_scheduled", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await activeMemberIds(event.organizationId),
            closingScheduledNotice(await nameOf(event.organizationId), event.closesAt, timeZone, event.organizationId));
    }, { mode: "async", name: "notification:organization-closing-scheduled" });

    bus.on("organization.closing_canceled", async (event) => {
        await noticeUsers(await activeMemberIds(event.organizationId), closingCanceledNotice(await nameOf(event.organizationId), event.organizationId));
    }, { mode: "async", name: "notification:organization-closing-canceled" });

    bus.on("organization.closed", async (event) => {
        await noticeUsers(await activeMemberIds(event.organizationId), organizationClosedNotice(await nameOf(event.organizationId), event.organizationId));
    }, { mode: "async", name: "notification:organization-closed" });
}

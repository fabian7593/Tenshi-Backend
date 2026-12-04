import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { SystemNotice, activeMemberIds, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B7: the members of an organization are told when its closing is scheduled for the last paid day, when the owner undoes it,
    and when it closes. The notices are of the module notification (one per member, in its language, plus the email).
    They run in the background: the closing never waits for them nor fails because of them.
*/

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
    const en = noticeDate(closesAt, "en", timeZone);
    const es = noticeDate(closesAt, "es", timeZone);
    return {
        code: ORGANIZATION_CLOSING_NOTICES.SCHEDULED, type: "SYSTEM",
        texts: {
            en: {
                subject: `${name} will close on ${en}`,
                message: `The organization ${name} is set to close on ${en}, the last day of its paid period. Until then everyone keeps working as usual and the recurring charges have stopped. The owner can undo it before that day. The credits that are left when it closes are lost, and nothing is deleted.`,
                short: `${name} closes on ${en}`,
            },
            es: {
                subject: `${name} se cerrará el ${es}`,
                message: `La organización ${name} se cerrará el ${es}, el último día de su período pagado. Hasta entonces todos siguen trabajando con normalidad y los cobros recurrentes ya se detuvieron. El dueño puede deshacerlo antes de ese día. Los créditos que queden al cerrar se pierden y no se borra nada.`,
                short: `${name} se cierra el ${es}`,
            },
        },
        payload: { organization_id: organizationId, closes_at: closesAt },
    };
}

export function closingCanceledNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_CLOSING_NOTICES.CANCELED, type: "SYSTEM",
        texts: {
            en: { subject: `The closing of ${name} was canceled`, message: `The owner canceled the closing of ${name}. The organization goes on as before.` },
            es: { subject: `Se canceló el cierre de ${name}`, message: `El dueño canceló el cierre de ${name}. La organización sigue como antes.` },
        },
        payload: { organization_id: organizationId },
    };
}

export function organizationClosedNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_CLOSING_NOTICES.CLOSED, type: "SYSTEM",
        texts: {
            en: { subject: `${name} was closed`, message: `The organization ${name} was closed and you can no longer enter it. Nothing was deleted.` },
            es: { subject: `Se cerró ${name}`, message: `La organización ${name} se cerró y ya no puedes entrar en ella. No se borró nada.` },
        },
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

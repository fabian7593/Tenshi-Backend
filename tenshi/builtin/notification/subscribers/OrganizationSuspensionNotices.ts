import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { SystemNotice, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    The platform console: the owners of a company are told (notice and email, in their language) when the platform suspends it,
    with the reason, and when it reactivates it. The notices run in the background: suspending never waits for them nor fails
    because of them. Members who are not owners are not told: the owner decides what to say to the team.
*/

export const ORGANIZATION_SUSPENSION_NOTICES = Object.freeze({
    SUSPENDED: "ORGANIZATION_SUSPENDED",
    REACTIVATED: "ORGANIZATION_REACTIVATED",
});

async function ownersOf(organizationId: string): Promise<{ name: string; ids: string[] }> {
    const dataSource = await Database.getInstance();
    const names: Array<{ name: string }> = await dataSource.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
    const rows: Array<{ user_id: string }> = await dataSource.query(
        "SELECT user_id FROM organization_members WHERE organization_id = ? AND role_code = ? AND status = 'active' AND is_deleted = 0", [organizationId, ownerRoleCode()]);
    return { name: names[0]?.name ?? "", ids: rows.map(row => row.user_id) };
}

/** The notice of a suspension: what it means for the company and why. */
export function organizationSuspendedNotice(name: string, reason: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_SUSPENSION_NOTICES.SUSPENDED, type: "SYSTEM",
        texts: {
            en: {
                subject: `${name} was suspended`,
                message: `The platform suspended the organization ${name}. Nobody can enter it until it is reactivated and billing is paused meanwhile. Nothing was deleted. Reason: ${reason}`,
                short: `${name} was suspended`,
            },
            es: {
                subject: `Se suspendió ${name}`,
                message: `La plataforma suspendió la organización ${name}. Nadie puede entrar hasta que se reactive y los cobros quedan en pausa mientras tanto. No se borró nada. Motivo: ${reason}`,
                short: `Se suspendió ${name}`,
            },
        },
        payload: { organization_id: organizationId, reason },
    };
}

/** The notice of a reactivation. */
export function organizationReactivatedNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_SUSPENSION_NOTICES.REACTIVATED, type: "SYSTEM",
        texts: {
            en: { subject: `${name} is active again`, message: `The organization ${name} was reactivated: everyone can enter it again and billing runs as before, with the paid days given back.` },
            es: { subject: `${name} está activa de nuevo`, message: `La organización ${name} se reactivó: todos pueden volver a entrar y los cobros siguen como antes, con los días pagados devueltos.` },
        },
        payload: { organization_id: organizationId },
    };
}

export function registerOrganizationSuspensionNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.suspended", async (event) => {
        const owners = await ownersOf(event.organizationId);
        await noticeUsers(owners.ids, organizationSuspendedNotice(owners.name, event.reason, event.organizationId));
    }, { mode: "async", name: "notification:organization-suspended" });

    bus.on("organization.reactivated", async (event) => {
        const owners = await ownersOf(event.organizationId);
        await noticeUsers(owners.ids, organizationReactivatedNotice(owners.name, event.organizationId));
    }, { mode: "async", name: "notification:organization-reactivated" });
}

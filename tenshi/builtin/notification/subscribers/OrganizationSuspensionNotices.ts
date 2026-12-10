import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    The platform console: the owners of a company are told (notice and email, in their language) when the platform suspends it,
    with the reason, and when it reactivates it. The notices run in the background: suspending never waits for them nor fails
    because of them. Members who are not owners are not told: the owner decides what to say to the team. The texts are in
    tenshi/data/json/i18n/notices.<language>.json (the reason is printed as the platform wrote it).
*/

const say = textsFor("notices");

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
        texts: inEveryLanguage(language => ({ subject: say(language, "suspended.subject", { name }), message: say(language, "suspended.message", { name, reason }), variables: { name, reason } })),
        payload: { organization_id: organizationId, reason },
    };
}

/** The notice of a reactivation. */
export function organizationReactivatedNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: ORGANIZATION_SUSPENSION_NOTICES.REACTIVATED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({ subject: say(language, "reactivated.subject", { name }), message: say(language, "reactivated.message", { name }), variables: { name } })),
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

import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { billingMembersOf } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { companyNoticeLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { verifyRecordName } from "@TenshiJS/tenancy/CustomDomain";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    2.1q (ADR 0032): the custom domain of a company stopped working (3 days in a row without its TXT record) or works again. The owners and
    admins of the company are told in the app and by email, each one in their language; a client workspace with nobody of its own tells the
    ones of its agency. Nobody is told about a domain that was not opening the app (the plan or the switch did not apply it), nor the first
    time one is verified: who did it is looking at the answer. They run in the background. The texts are in
    tenshi/data/json/i18n/notices.<language>.json.
*/

export const CUSTOM_DOMAIN_NOTICES = Object.freeze({
    FAILED: "CUSTOM_DOMAIN_FAILED",
    RECOVERED: "CUSTOM_DOMAIN_RECOVERED",
});

const say = textsFor("notices");

/** The button of both notices: the page with the brand and the domain of the company (EMAIL.LINKS.BRAND). */
const brandButton = (url: string): Pick<SystemNotice, "button"> =>
    url === "" ? {} : { button: { label: inEveryLanguage(language => say(language, "button.openDomain")), url } };

/** The domain [domain] of [name] stopped working: its TXT record has been missing for [days] days in a row. */
export function domainFailedNotice(name: string, domain: string, days: number, organizationId: string, brandUrl: string): SystemNotice {
    const variables = { name, domain, days: String(days), record: verifyRecordName(domain) };
    return {
        code: CUSTOM_DOMAIN_NOTICES.FAILED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({ subject: say(language, "domainFailed.subject", variables), message: say(language, "domainFailed.message", variables), variables })),
        payload: { organization_id: organizationId, domain },
        ...brandButton(brandUrl),
    };
}

/** The domain [domain] of [name] works again. */
export function domainRecoveredNotice(name: string, domain: string, organizationId: string, brandUrl: string): SystemNotice {
    const variables = { name, domain };
    return {
        code: CUSTOM_DOMAIN_NOTICES.RECOVERED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({ subject: say(language, "domainRecovered.subject", variables), message: say(language, "domainRecovered.message", variables), variables })),
        payload: { organization_id: organizationId, domain },
        ...brandButton(brandUrl),
    };
}

/** The name of the company and who is told about its domain. */
async function peopleOf(organizationId: string): Promise<{ name: string; ids: string[] }> {
    const dataSource = await Database.getInstance();
    const rows: Array<{ name: string; parent_id: string | null; transferred_at: Date | null }> =
        await dataSource.query("SELECT name, parent_id, transferred_at FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
    const company = rows[0];
    const own = await billingMembersOf(organizationId);
    const ids = own.length === 0 && company?.parent_id && company.transferred_at === null ? await billingMembersOf(company.parent_id) : own;
    return { name: company?.name ?? "", ids };
}

export function registerCustomDomainNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.domain_failed", async (event) => {
        if (!event.applied) return;
        const { name, ids } = await peopleOf(event.organizationId);
        await noticeUsers(ids, domainFailedNotice(name, event.domain, event.days, event.organizationId, companyNoticeLink("brand", event.organizationId)));
    }, { mode: "async", name: "notification:custom-domain-failed" });

    bus.on("organization.domain_verified", async (event) => {
        if (!event.recovered || !event.applied) return;
        const { name, ids } = await peopleOf(event.organizationId);
        await noticeUsers(ids, domainRecoveredNotice(name, event.domain, event.organizationId, companyNoticeLink("brand", event.organizationId)));
    }, { mode: "async", name: "notification:custom-domain-recovered" });
}

import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { billingMembersOf, planNames } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { companyNoticeLink, emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { defaultLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { NoticeName, SystemNotice, inEveryLanguage, nameIn, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    2.1p (ADR 0031): when the plan of a company shrank and what did not fit was paused (PlanFitEnforcement), the people are told, in their
    language, in the app and by email:
      - the people who pay (the owners and admins of the company; the payer when there is none): what was paused, how many people and
        client workspaces, that nothing was deleted and how to bring it back;
      - each suspended member: their access to that company is on pause because of the plan of the company.
    They run in the background: the billing never waits for them nor fails because of them. The texts are in
    tenshi/data/json/i18n/notices.<language>.json.
*/

export const PLAN_FIT_NOTICES = Object.freeze({
    PAUSED: "PLAN_FIT_PAUSED",
    MEMBER_PAUSED: "PLAN_FIT_MEMBER_PAUSED",
});

const say = textsFor("notices");

/** What was paused, as the notice of the people who pay counts it. */
export interface PlanFitCounts {
    invitations: number;
    people: number;
    workspaces: number;
}

/** The owners and admins of [organizationId] (the roles that have organization.billing by default); [payerUserId] when there is none. */
async function payersOf(organizationId: string, payerUserId: string | null): Promise<string[]> {
    const members = await billingMembersOf(organizationId);
    if (members.length > 0) return members;
    return payerUserId ? [payerUserId] : [];
}

/** The notice of the people who pay: what did not fit the plan [planName] of [name] was paused, and how to bring it back ([plansUrl]: EMAIL.LINKS.PLANS). */
export function planFitPausedNotice(name: string, planName: NoticeName, counts: PlanFitCounts, organizationId: string, plansUrl: string): SystemNotice {
    const paused = [["people", counts.people], ["workspaces", counts.workspaces], ["invitations", counts.invitations]] as const;
    return {
        code: PLAN_FIT_NOTICES.PAUSED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = {
                plan: nameIn(planName, language), name,
                what: paused.filter(([, count]) => count > 0).map(([what, count]) => say(language, `planFit.${what}${count === 1 ? "One" : "Other"}`, { count }))
                    .join(say(language, "planFit.separator")),
            };
            return { subject: say(language, "planFit.subject", variables), message: say(language, "planFit.message", variables), variables };
        }),
        payload: { organization_id: organizationId, plan_name: nameIn(planName, defaultLanguage()), invitations_canceled: counts.invitations, people_paused: counts.people,
                   workspaces_paused: counts.workspaces },
        ...(plansUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.seePlans")), url: plansUrl } } : {}),
    };
}

/** The notice of a member whose access to [name] the plan of the company put on pause ([companiesUrl]: their companies, EMAIL.LINKS.COMPANIES). */
export function memberPausedNotice(name: string, organizationId: string, companiesUrl: string): SystemNotice {
    return {
        code: PLAN_FIT_NOTICES.MEMBER_PAUSED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({
            subject: say(language, "memberPaused.subject", { name }), message: say(language, "memberPaused.message", { name }), short: say(language, "memberPaused.short", { name }),
            variables: { name },
        })),
        payload: { organization_id: organizationId, reason: "plan_limit" },
        ...(companiesUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.myCompanies")), url: companiesUrl } } : {}),
    };
}

/** Sends both notices after a plan fit cut something (organization.plan_fit_enforced, in the background). */
export function registerPlanFitNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.plan_fit_enforced", async (event) => {
        const dataSource = await Database.getInstance();
        const names: Array<{ name: string }> = await dataSource.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [event.organizationId]);
        await noticeUsers(await payersOf(event.organizationId, event.payerUserId), planFitPausedNotice(String(names[0]?.name ?? ""), await planNames(event.planCode),
            { invitations: event.invitationsCanceled, people: event.suspended.length, workspaces: event.workspacesPaused }, event.organizationId, companyNoticeLink("plans", event.organizationId)));
        for (const person of event.suspended) {
            await noticeUsers([person.userId], memberPausedNotice(person.organizationName, person.organizationId, emailLink("companies")));
        }
    }, { mode: "async", name: "notification:plan-fit-enforced" });
}

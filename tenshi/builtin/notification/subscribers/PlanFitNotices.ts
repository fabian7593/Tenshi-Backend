import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { billingMembersOf } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { getPlan } from "@TenshiJS/billing/Plans";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { SystemNotice, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    2.1p (ADR 0031): when the plan of a company shrank and what did not fit was paused (PlanFitEnforcement), the people are told, in their
    language, in the app and by email:
      - the people who pay (the owners and admins of the company; the payer when there is none): what was paused, how many people and
        client workspaces, that nothing was deleted and how to bring it back;
      - each suspended member: their access to that company is on pause because of the plan of the company.
    They run in the background: the billing never waits for them nor fails because of them.
*/

export const PLAN_FIT_NOTICES = Object.freeze({
    PAUSED: "PLAN_FIT_PAUSED",
    MEMBER_PAUSED: "PLAN_FIT_MEMBER_PAUSED",
});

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

/** "3 people" / "3 personas", in the language of the notice. */
function countOf(count: number, en: [string, string], es: [string, string]): { en: string; es: string } {
    return { en: `${count} ${count === 1 ? en[0] : en[1]}`, es: `${count} ${count === 1 ? es[0] : es[1]}` };
}

/** The notice of the people who pay: what did not fit the plan [planName] of [name] was paused, and how to bring it back. */
export function planFitPausedNotice(name: string, planName: string, counts: PlanFitCounts, organizationId: string, billingUrl: string): SystemNotice {
    const people = countOf(counts.people, ["person", "people"], ["persona", "personas"]);
    const workspaces = countOf(counts.workspaces, ["client workspace", "client workspaces"], ["espacio de cliente", "espacios de cliente"]);
    const invitations = countOf(counts.invitations, ["pending invitation", "pending invitations"], ["invitación pendiente", "invitaciones pendientes"]);
    const what = { en: [] as string[], es: [] as string[] };
    if (counts.people > 0) { what.en.push(`the access of ${people.en} is on pause`); what.es.push(`el acceso de ${people.es} quedó en pausa`); }
    if (counts.workspaces > 0) { what.en.push(`${workspaces.en} paused`); what.es.push(`${workspaces.es} en pausa`); }
    if (counts.invitations > 0) { what.en.push(`${invitations.en} canceled`); what.es.push(`${invitations.es} cancelada${counts.invitations === 1 ? "" : "s"}`); }
    return {
        code: PLAN_FIT_NOTICES.PAUSED, type: "BILLING",
        texts: {
            en: {
                subject: `What did not fit the ${planName} plan of ${name} is on pause`,
                message: `${name} is now on the ${planName} plan, which allows less than it had: ${what.en.join(", ")}. Nothing was deleted. ` +
                    "Move to a plan with more room and it all comes back by itself, or choose yourself who and what stays: remove people or invitations, " +
                    "hand a client workspace over or close it, and resume what you want.",
                short: `What did not fit the ${planName} plan of ${name} is on pause`,
            },
            es: {
                subject: `Lo que no cabe en el plan ${planName} de ${name} quedó en pausa`,
                message: `${name} ahora está en el plan ${planName}, que permite menos de lo que tenía: ${what.es.join(", ")}. No se borró nada. ` +
                    "Pasa a un plan con más espacio y todo vuelve solo, o elige tú quién y qué sigue: quita personas o invitaciones, " +
                    "entrega o cierra un espacio de cliente y reactiva lo que quieras.",
                short: `Lo que no cabe en el plan ${planName} de ${name} quedó en pausa`,
            },
        },
        payload: { organization_id: organizationId, plan_name: planName, invitations_canceled: counts.invitations, people_paused: counts.people, workspaces_paused: counts.workspaces },
        ...(billingUrl !== "" ? { button: { label: { en: "See the plans", es: "Ver los planes" }, url: billingUrl } } : {}),
    };
}

/** The notice of a member whose access to [name] the plan of the company put on pause. */
export function memberPausedNotice(name: string, organizationId: string): SystemNotice {
    return {
        code: PLAN_FIT_NOTICES.MEMBER_PAUSED, type: "SYSTEM",
        texts: {
            en: {
                subject: `Your access to ${name} is on pause because of the plan of the company`,
                message: `Your access to ${name} is on pause because of the plan of the company. Nothing of yours was deleted. ` +
                    "When the company moves to a plan with room, your access comes back by itself; you can also ask its owner.",
                short: `Your access to ${name} is on pause`,
            },
            es: {
                subject: `Tu acceso a ${name} está en pausa por el plan de la empresa`,
                message: `Tu acceso a ${name} está en pausa por el plan de la empresa. No se borró nada tuyo. ` +
                    "Cuando la empresa pase a un plan con espacio, tu acceso vuelve solo; también puedes hablar con su dueño.",
                short: `Tu acceso a ${name} está en pausa`,
            },
        },
        payload: { organization_id: organizationId, reason: "plan_limit" },
    };
}

/** Sends both notices after a plan fit cut something (organization.plan_fit_enforced, in the background). */
export function registerPlanFitNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.plan_fit_enforced", async (event) => {
        const dataSource = await Database.getInstance();
        const names: Array<{ name: string }> = await dataSource.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [event.organizationId]);
        const planName = (await getPlan(event.planCode))?.name ?? event.planCode ?? "";
        await noticeUsers(await payersOf(event.organizationId, event.payerUserId), planFitPausedNotice(String(names[0]?.name ?? ""), planName,
            { invitations: event.invitationsCanceled, people: event.suspended.length, workspaces: event.workspacesPaused }, event.organizationId, emailLink("billing")));
        for (const person of event.suspended) {
            await noticeUsers([person.userId], memberPausedNotice(person.organizationName, person.organizationId));
        }
    }, { mode: "async", name: "notification:plan-fit-enforced" });
}

import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { formatAmount } from "@TenshiJS/payments/Money";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { subscriptionOf } from "@TenshiJS/billing/SubscriptionRepository";
import { defaultPlanCode, getPlan, getPrice, planCatalog } from "@TenshiJS/billing/Plans";
import { nextChargeOf } from "@TenshiJS/billing/NextCharge";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { SystemNotice, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    2.1p.2 (A13): the people who pay are told, in the app and by email, about each step of the life of their plan, like the customer
    emails of Stripe Billing:

      SUBSCRIPTION_ACTIVATED   a purchase, or a free trial that became paid: "your plan is active" and the next payment.
                               A complimentary plan (given by the platform): "you have the plan", with its end and no word about payments
      SUBSCRIPTION_CHANGED     an upgrade (or a change) applied: the new plan from today; a downgrade scheduled: "it changes on {date}"
                               (when that downgrade takes effect nothing more is sent: the notice of the schedule said it)
      SUBSCRIPTION_CANCELED    canceled at the end of the period: active until {date}, and how to undo it
      SUBSCRIPTION_RESUMED     the cancel was undone: the plan goes on
      SUBSCRIPTION_ENDED       the plan ended (not renewed, a trial not paid, a gift that ended, canceled now): the default plan it is on now
      PAYMENT_REFUNDED         what was refunded and of which payment (its receipt number, else its reference)

    Never two emails for the same thing: the receipt of each payment already covers the money, so these never say what was paid; a free
    trial that starts, a cancel or an end because the organization closes (those notices say it), a cancel that applies now (the ended
    notice says it), an end replaced by another plan (the new plan is the news) and a resume that undoes a closing send nothing.
    The people: billingRecipients (the owners and admins of the organization; the payer when there is none). In the background: the
    billing never waits for them nor fails because of them. NOTIFICATIONS.BILLING_UPDATES_ENABLED false turns them all off.
*/

export const SUBSCRIPTION_NOTICES = Object.freeze({
    ACTIVATED: "SUBSCRIPTION_ACTIVATED",
    CHANGED: "SUBSCRIPTION_CHANGED",
    CANCELED: "SUBSCRIPTION_CANCELED",
    RESUMED: "SUBSCRIPTION_RESUMED",
    ENDED: "SUBSCRIPTION_ENDED",
    REFUNDED: "PAYMENT_REFUNDED",
});

/** The dates of a notice in both languages. */
interface Dates { en: string; es: string }

function datesOf(date: Date | string, timeZone: string): Dates {
    return { en: noticeDate(date, "en", timeZone), es: noticeDate(date, "es", timeZone) };
}

/** The button of the billing page of the front end (EMAIL.LINKS.BILLING), when there is one. */
function billingButton(url: string, en: string, es: string): Pick<SystemNotice, "button"> {
    return url !== "" ? { button: { label: { en, es }, url } } : {};
}

/** What the notice of a plan that became active says of the next payment (null: nothing, a complimentary plan or a free price). */
export interface NextPayment {
    /** The date of the next payment (the end of the current period) */
    at: string;
    /** What it costs (coupon and credit taken off), already formatted ("7.00 USD") */
    amount: string;
}

/**
 * "Your plan {plan} is active" and the next payment. [complimentary]: the plan the platform gave, with its end ([endsAt]; null = no end)
 * and the plan the account goes to then ([defaultPlan]); never a word about payments.
 */
export function activatedNotice(planName: string, subscriptionId: number, timeZone: string, billingUrl: string,
                                details: { complimentary?: boolean; next?: NextPayment | null; endsAt?: string | null; defaultPlan?: string | null } = {}): SystemNotice {
    if (details.complimentary) {
        const ends = details.endsAt ? datesOf(details.endsAt, timeZone) : null;
        const after = details.defaultPlan ? { en: ` Then your account moves to the ${details.defaultPlan} plan.`, es: ` Después tu cuenta pasa al plan ${details.defaultPlan}.` } : { en: "", es: "" };
        return {
            code: SUBSCRIPTION_NOTICES.ACTIVATED, type: "BILLING",
            texts: {
                en: {
                    subject: `You have the ${planName} plan`,
                    message: `You have the ${planName} plan for free, a gift of the platform. ` + (ends ? `It lasts until ${ends.en}.${after.en}` : "It has no end date."),
                    short: `You have the ${planName} plan`,
                },
                es: {
                    subject: `Tienes el plan ${planName}`,
                    message: `Tienes el plan ${planName} gratis, un regalo de la plataforma. ` + (ends ? `Dura hasta el ${ends.es}.${after.es}` : "No tiene fecha de fin."),
                    short: `Tienes el plan ${planName}`,
                },
            },
            payload: { subscription_id: subscriptionId, complimentary: true, ends_at: details.endsAt ?? null },
            ...billingButton(billingUrl, "Open billing", "Abrir facturación"),
        };
    }
    const next = details.next ? { dates: datesOf(details.next.at, timeZone), amount: details.next.amount } : null;
    return {
        code: SUBSCRIPTION_NOTICES.ACTIVATED, type: "BILLING",
        texts: {
            en: {
                subject: `Your ${planName} plan is active`,
                message: `Your ${planName} plan is active from today.` + (next ? ` Your next payment, ${next.amount}, is on ${next.dates.en}.` : "") +
                    " You can see or change your plan on your billing page.",
                short: next ? `Your ${planName} plan is active. Next payment: ${next.dates.en}` : `Your ${planName} plan is active`,
            },
            es: {
                subject: `Tu plan ${planName} está activo`,
                message: `Tu plan ${planName} está activo desde hoy.` + (next ? ` Tu próximo pago, ${next.amount}, es el ${next.dates.es}.` : "") +
                    " Puedes ver o cambiar tu plan en tu página de facturación.",
                short: next ? `Tu plan ${planName} está activo. Próximo pago: ${next.dates.es}` : `Tu plan ${planName} está activo`,
            },
        },
        payload: { subscription_id: subscriptionId, next_payment_at: details.next?.at ?? null },
        ...billingButton(billingUrl, "Open billing", "Abrir facturación"),
    };
}

/** An upgrade (or a change) applied today: the new plan [toPlan] from today ([fromPlan] "" when the old one is not known). */
export function changeAppliedNotice(fromPlan: string, toPlan: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.CHANGED, type: "BILLING",
        texts: {
            en: {
                subject: `Your plan is now ${toPlan}`,
                message: (fromPlan ? `Your plan changed from ${fromPlan} to ${toPlan}.` : `Your plan changed to ${toPlan}.`) +
                    ` It applies from today, with everything ${toPlan} includes.`,
                short: `Your plan is now ${toPlan}`,
            },
            es: {
                subject: `Tu plan ahora es ${toPlan}`,
                message: (fromPlan ? `Tu plan cambió de ${fromPlan} a ${toPlan}.` : `Tu plan cambió a ${toPlan}.`) +
                    ` Aplica desde hoy, con todo lo que incluye ${toPlan}.`,
                short: `Tu plan ahora es ${toPlan}`,
            },
        },
        payload: { subscription_id: subscriptionId, status: "applied", from_plan: fromPlan, to_plan: toPlan },
        ...billingButton(billingUrl, "Open billing", "Abrir facturación"),
    };
}

/** A downgrade scheduled: [fromPlan] stays until [effectiveAt], then [toPlan] starts; it can be undone before that day. */
export function changeScheduledNotice(fromPlan: string, toPlan: string, effectiveAt: string, timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    const when = datesOf(effectiveAt, timeZone);
    return {
        code: SUBSCRIPTION_NOTICES.CHANGED, type: "BILLING",
        texts: {
            en: {
                subject: `Your plan changes to ${toPlan} on ${when.en}`,
                message: `You keep the ${fromPlan} plan until ${when.en}; then the ${toPlan} plan starts. ` +
                    "Changed your mind? You can undo the change on your billing page before that day.",
                short: `Your plan changes to ${toPlan} on ${when.en}`,
            },
            es: {
                subject: `Tu plan cambia a ${toPlan} el ${when.es}`,
                message: `Conservas el plan ${fromPlan} hasta el ${when.es}; después empieza el plan ${toPlan}. ` +
                    "¿Cambiaste de idea? Puedes deshacer el cambio en tu página de facturación antes de ese día.",
                short: `Tu plan cambia a ${toPlan} el ${when.es}`,
            },
        },
        payload: { subscription_id: subscriptionId, status: "scheduled", from_plan: fromPlan, to_plan: toPlan, effective_at: effectiveAt },
        ...billingButton(billingUrl, "Open billing", "Abrir facturación"),
    };
}

/** Canceled at the end of the period: active until [endsAt], then [defaultPlan]; how to undo it. [complimentary]: no word about payments. */
export function canceledNotice(planName: string, endsAt: string, timeZone: string, subscriptionId: number, billingUrl: string,
                               details: { complimentary?: boolean; defaultPlan?: string | null } = {}): SystemNotice {
    const ends = datesOf(endsAt, timeZone);
    const after = details.defaultPlan ? { en: ` then your account moves to the ${details.defaultPlan} plan`, es: ` después tu cuenta pasa al plan ${details.defaultPlan}` } : null;
    const charges = details.complimentary ? { en: "", es: "" } : { en: " Nothing more will be charged.", es: " No se cobra nada más." };
    return {
        code: SUBSCRIPTION_NOTICES.CANCELED, type: "BILLING",
        texts: {
            en: {
                subject: `You canceled ${planName}: it stays active until ${ends.en}`,
                message: `You canceled the ${planName} plan. It stays active until ${ends.en}${after ? `;${after.en}` : ""}.${charges.en} ` +
                    `Changed your mind? Resume it on your billing page before ${ends.en} and nothing changes.`,
                short: `${planName} stays active until ${ends.en}`,
            },
            es: {
                subject: `Cancelaste ${planName}: sigue activo hasta el ${ends.es}`,
                message: `Cancelaste el plan ${planName}. Sigue activo hasta el ${ends.es}${after ? `;${after.es}` : ""}.${charges.es} ` +
                    `¿Cambiaste de idea? Reactívalo en tu página de facturación antes del ${ends.es} y nada cambia.`,
                short: `${planName} sigue activo hasta el ${ends.es}`,
            },
        },
        payload: { subscription_id: subscriptionId, ends_at: endsAt },
        ...billingButton(billingUrl, "Resume the plan", "Reactivar el plan"),
    };
}

/** The cancel was undone: the plan goes on after [periodEnd]. */
export function resumedNotice(planName: string, periodEnd: string, timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    const end = datesOf(periodEnd, timeZone);
    return {
        code: SUBSCRIPTION_NOTICES.RESUMED, type: "BILLING",
        texts: {
            en: {
                subject: `Your ${planName} plan is still active`,
                message: `You resumed the ${planName} plan: it no longer ends on ${end.en} and goes on as before.`,
                short: `Your ${planName} plan is still active`,
            },
            es: {
                subject: `Tu plan ${planName} sigue activo`,
                message: `Reactivaste el plan ${planName}: ya no termina el ${end.es} y sigue como antes.`,
                short: `Tu plan ${planName} sigue activo`,
            },
        },
        payload: { subscription_id: subscriptionId },
        ...billingButton(billingUrl, "Open billing", "Abrir facturación"),
    };
}

/** The plan [planName] ended: the account is on [defaultPlan] now (null: no plan), nothing was deleted. */
export function endedNotice(planName: string, defaultPlan: string | null, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.ENDED, type: "BILLING",
        texts: {
            en: {
                subject: `Your ${planName} plan ended`,
                message: `Your ${planName} plan ended. ` + (defaultPlan ? `Your account is now on the ${defaultPlan} plan. ` : "") +
                    "Nothing was deleted: choose a plan on your billing page whenever you want.",
                short: defaultPlan ? `Your ${planName} plan ended. You are on ${defaultPlan} now` : `Your ${planName} plan ended`,
            },
            es: {
                subject: `Tu plan ${planName} terminó`,
                message: `Tu plan ${planName} terminó. ` + (defaultPlan ? `Tu cuenta ahora está en el plan ${defaultPlan}. ` : "") +
                    "No se borró nada: elige un plan en tu página de facturación cuando quieras.",
                short: defaultPlan ? `Tu plan ${planName} terminó. Ahora estás en ${defaultPlan}` : `Tu plan ${planName} terminó`,
            },
        },
        payload: { subscription_id: subscriptionId, default_plan: defaultPlan },
        ...billingButton(billingUrl, "See the plans", "Ver los planes"),
    };
}

/** What a refund notice says of its payment: when it was made, what it was, and its receipt number (else its reference). */
export interface RefundedPayment {
    paymentId: number;
    paidAt: string;
    total: number;
    currency: string;
    receipt: string | null;
    reference: string;
}

/** [refunded] of the payment [payment] was refunded ([full]: all of it). */
export function refundedNotice(refunded: number, full: boolean, payment: RefundedPayment, timeZone: string): SystemNotice {
    const amount = formatAmount(refunded, payment.currency);
    const total = formatAmount(payment.total, payment.currency);
    const paid = datesOf(payment.paidAt, timeZone);
    const which = payment.receipt ? { en: `receipt ${payment.receipt}`, es: `recibo ${payment.receipt}` } : { en: `reference ${payment.reference}`, es: `referencia ${payment.reference}` };
    return {
        code: SUBSCRIPTION_NOTICES.REFUNDED, type: "BILLING",
        texts: {
            en: {
                subject: `We refunded ${amount}`,
                message: `We refunded ${amount}${full ? ", all" : ""} of your payment of ${total} made on ${paid.en} (${which.en}). ` +
                    "It can take a few days to show in your account, depending on your bank.",
                short: `We refunded ${amount} of your payment of ${paid.en}`,
            },
            es: {
                subject: `Te devolvimos ${amount}`,
                message: `Te devolvimos ${amount}${full ? ", todo" : ""} de tu pago de ${total} del ${paid.es} (${which.es}). ` +
                    "Puede tardar unos días en verse en tu cuenta, según tu banco.",
                short: `Te devolvimos ${amount} de tu pago del ${paid.es}`,
            },
        },
        payload: { payment_id: payment.paymentId, refunded_amount: refunded, currency: payment.currency, full, receipt: payment.receipt },
    };
}

//*************************************** */
//   What the subscribers read
//*************************************** */

/** The subscription [id] as it is now (any organization: the subscriber runs in the background). */
async function subscriptionById(id: number): Promise<Subscription | null> {
    const dataSource = await Database.getInstance();
    const rows: any[] = await dataSource.query("SELECT * FROM subscriptions WHERE id = ? LIMIT 1", [id]);
    return rows.length > 0 ? subscriptionOf(rows[0]) : null;
}

/** Whether [ownerId] has a current subscription (one that ended because another one replaced it). */
async function hasCurrent(ownerId: string): Promise<boolean> {
    const dataSource = await Database.getInstance();
    return (await dataSource.query("SELECT id FROM subscriptions WHERE current_owner = ? LIMIT 1", [ownerId])).length > 0;
}

/** The name of the plan [code] (its code when it is gone). */
async function planName(code: string | null | undefined): Promise<string> {
    return (await getPlan(code))?.name ?? String(code ?? "");
}

/** The name of the plan of the price [priceId], or [fallback]. */
async function planNameOfPrice(priceId: number | null | undefined, fallback: string): Promise<string> {
    const price = await getPrice(priceId);
    const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
    return plan?.name ?? fallback;
}

/** The name of the plan every owner without a subscription is on, or null. */
async function defaultPlanName(): Promise<string | null> {
    const code = await defaultPlanCode();
    return code ? planName(code) : null;
}

/** The next payment of a paid plan that renews (null: a complimentary plan, a prepaid or lifetime one, or a free price). */
async function nextPaymentOf(subscription: Subscription): Promise<NextPayment | null> {
    if (subscription.complimentary) return null;
    const next = await nextChargeOf(subscription);
    if (!next || next.price.type !== "recurring" || next.total <= 0) return null;
    return { at: new Date(subscription.current_period_end).toISOString(), amount: formatAmount(next.total, next.currency) };
}

/** The payment [paymentId] as its refund notice tells it, with its organization. */
async function refundedPaymentOf(paymentId: number, reference: string): Promise<(RefundedPayment & { organizationId: string | null }) | null> {
    const dataSource = await Database.getInstance();
    const rows: any[] = await dataSource.query("SELECT id, amount, currency, created_date, organization_id FROM payments WHERE id = ? LIMIT 1", [paymentId]);
    if (rows.length === 0) return null;
    const receipts: any[] = await dataSource.query("SELECT number FROM receipts WHERE payment_id = ? LIMIT 1", [paymentId]).catch(() => []);
    return {
        paymentId, paidAt: new Date(rows[0].created_date).toISOString(), total: Number(rows[0].amount), currency: String(rows[0].currency),
        receipt: receipts.length > 0 ? String(receipts[0].number) : null, reference, organizationId: rows[0].organization_id ?? null,
    };
}

/** Whether these notices are on (NOTIFICATIONS.BILLING_UPDATES_ENABLED, read at each event: it applies live). */
function enabled(): boolean {
    return ConfigManager.getInstance().getConfig().NOTIFICATIONS.BILLING_UPDATES_ENABLED !== false;
}

const timeZone = (): string => ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;

/** Registers the notices (see the top). */
export function registerSubscriptionNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    const activated = async (event: TenshiEventMap["subscription.activated"]) => {
        const subscription = await subscriptionById(event.subscriptionId);
        if (!subscription) return;
        const complimentary = Boolean(subscription.complimentary);
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null), activatedNotice(await planName(subscription.plan_code), subscription.id, timeZone(), emailLink("billing"), {
            complimentary,
            next: complimentary ? null : await nextPaymentOf(subscription),
            endsAt: complimentary && subscription.expires_at ? new Date(subscription.expires_at).toISOString() : null,
            defaultPlan: complimentary ? await defaultPlanName() : null,
        }));
    };

    bus.on("subscription.activated", async (event) => {
        // A free trial that starts is not a plan that is active yet: its notices are the ones of the trial
        if (!enabled() || event.status === "trialing") return;
        await activated(event);
    }, { mode: "async", name: "notification:subscription-activated" });

    bus.on("subscription.renewed", async (event) => {
        // Only the first paid period of a free trial: the plan is active now (the other renewals have their receipt)
        if (!enabled() || event.fromTrial !== true) return;
        await activated(event);
    }, { mode: "async", name: "notification:subscription-trial-converted" });

    bus.on("subscription.changed", async (event) => {
        if (!enabled() || event.fromSchedule === true || (event.status !== "applied" && event.status !== "scheduled")) return;
        // Scheduled: the subscription is still on the old plan; applied: it is on the new one
        const scheduled = event.status === "scheduled";
        const current = await planName(event.planCode);
        const fromPlan = await planNameOfPrice(event.fromPriceId, scheduled ? current : "");
        const toPlan = await planNameOfPrice(event.toPriceId, scheduled ? "" : current);
        if (toPlan === "") return;
        const notice = scheduled
            ? changeScheduledNotice(fromPlan, toPlan, event.effectiveAt, timeZone(), event.subscriptionId, emailLink("billing"))
            : changeAppliedNotice(fromPlan, toPlan, event.subscriptionId, emailLink("billing"));
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null), notice);
    }, { mode: "async", name: "notification:subscription-changed" });

    bus.on("subscription.canceled", async (event) => {
        // A cancel that applies now is told by the notice of the end
        if (!enabled() || !event.atPeriodEnd) return;
        const subscription = await subscriptionById(event.subscriptionId);
        // The closing of the organization says it in its own notice
        if (!subscription || subscription.cancel_reason === "organization_closed") return;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            canceledNotice(await planName(subscription.plan_code), new Date(subscription.current_period_end).toISOString(), timeZone(), subscription.id, emailLink("billing"),
                { complimentary: Boolean(subscription.complimentary), defaultPlan: await defaultPlanName() }));
    }, { mode: "async", name: "notification:subscription-canceled" });

    bus.on("subscription.resumed", async (event) => {
        // Undoing a closing: the notice of the closing that was canceled says it
        if (!enabled() || event.closingCanceled === true) return;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            resumedNotice(await planName(event.planCode), event.periodEnd, timeZone(), event.subscriptionId, emailLink("billing")));
    }, { mode: "async", name: "notification:subscription-resumed" });

    bus.on("subscription.expired", async (event) => {
        if (!enabled()) return;
        const subscription = await subscriptionById(event.subscriptionId);
        if (!subscription || subscription.cancel_reason === "organization_closed") return;
        // Another plan replaced it (a purchase, a gift of the platform): the new plan is the news
        if (await hasCurrent(event.organizationId ?? event.userId)) return;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            endedNotice(await planName(subscription.plan_code), await defaultPlanName(), subscription.id, emailLink("billing")));
    }, { mode: "async", name: "notification:subscription-ended" });

    bus.on("payment.refunded", async (event) => {
        if (!enabled()) return;
        const payment = await refundedPaymentOf(event.paymentId, event.reference);
        if (!payment) return;
        await noticeUsers(await billingRecipients(event.userId, payment.organizationId), refundedNotice(event.refundedAmount, event.full, payment, timeZone()));
    }, { mode: "async", name: "notification:payment-refunded" });
}

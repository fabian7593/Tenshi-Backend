import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { formatAmount } from "@TenshiJS/payments/Money";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { SystemNotice, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B9: the people who pay are told about the dates that matter, with the date in their language:
      - the free trial ends in a few days (PLANS.TRIAL_NOTICE_DAYS before, once);
      - an owner that pays each period by hand is told to pay: PLANS.RENEWAL_NOTICE_DAYS before the period ends, and a reminder on the
        last day (once each per period); when the period ends unpaid the failed-charge notice says "your period ended, pay to keep the plan";
      - a renewal charge failed (the first time and after each retry): when the next retry is, or that there is none, and until
        when the plan keeps working (the grace days).
    Single mode: the user who owns the subscription. Multi-tenant: the owners and admins of the organization (the roles that
    have organization.billing by default). They run in the background: the billing never waits for them nor fails because of them.
*/

export const BILLING_NOTICES = Object.freeze({
    TRIAL_ENDING: "SUBSCRIPTION_TRIAL_ENDING",
    PAYMENT_FAILED: "SUBSCRIPTION_PAYMENT_FAILED",
    RENEWAL_DUE: "SUBSCRIPTION_RENEWAL_DUE",
});

/**
 * The active owners and admins of [organizationId]: the roles that have organization.billing by default. The codes come from the
 * configuration (TENANCY.OWNER_ROLE, ROLES.ADMIN_ROLE), never written here: the owner role is "org_owner" by default, not "owner".
 */
export async function billingMembersOf(organizationId: string): Promise<string[]> {
    const dataSource = await Database.getInstance();
    const rows: Array<{ user_id: string }> = await dataSource.query(
        "SELECT user_id FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0 AND role_code IN (?, ?)",
        [organizationId, ownerRoleCode(), ConfigManager.getInstance().getConfig().ROLES.ADMIN_ROLE]);
    return rows.map(row => String(row.user_id));
}

/** Who is told about the billing of a subscription: the owners and admins of its organization, or the payer when there is none. */
export async function billingRecipients(userId: string, organizationId: string | null): Promise<string[]> {
    if (!organizationId) return [userId];
    const members = await billingMembersOf(organizationId);
    return members.length > 0 ? members : [userId];
}

/** What the notice of the end of a trial needs besides its date: the mode the trial started with and, in "start", what is charged and to which card. */
export interface TrialChargeInfo {
    cardMode?: "end" | "start";
    chargeAmount?: number | null;
    currency?: string | null;
    card?: { brand: string | null; last4: string | null } | null;
}

export function trialEndingNotice(planCode: string, trialEndsAt: string, timeZone: string, subscriptionId: number, charge: TrialChargeInfo = {}): SystemNotice {
    const en = noticeDate(trialEndsAt, "en", timeZone);
    const es = noticeDate(trialEndsAt, "es", timeZone);
    const start = charge.cardMode === "start";
    const amount = start && typeof charge.chargeAmount === "number" && charge.currency ? formatAmount(charge.chargeAmount, charge.currency) : null;
    const cardEn = charge.card?.last4 ? `the card ending ${charge.card.last4}` : "your saved payment method";
    const cardEs = charge.card?.last4 ? `la tarjeta terminada en ${charge.card.last4}` : "tu medio de pago guardado";
    return {
        code: BILLING_NOTICES.TRIAL_ENDING, type: "BILLING",
        texts: {
            en: {
                subject: `Your free trial ends on ${en}`,
                message: start
                    ? `Your free trial of the ${planCode} plan ends on ${en}. We will charge ${amount ?? "the price of the plan"} on ${en} to ${cardEn}. You can cancel before that day and nothing is charged.`
                    : `Your free trial of the ${planCode} plan ends on ${en}. Add a payment method before ${en} to keep the plan; nothing is charged by itself, and your data stays safe if you do not. You can cancel before that day.`,
                short: `Your free trial ends on ${en}`,
            },
            es: {
                subject: `Tu prueba gratis termina el ${es}`,
                message: start
                    ? `Tu prueba gratis del plan ${planCode} termina el ${es}. Cobraremos ${amount ?? "el precio del plan"} el ${es} a ${cardEs}. Puedes cancelar antes de ese día y no se cobra nada.`
                    : `Tu prueba gratis del plan ${planCode} termina el ${es}. Agrega un medio de pago antes del ${es} para conservar el plan; no se cobra nada por sí solo y tus datos quedan a salvo si no lo haces. Puedes cancelar antes de ese día.`,
                short: `Tu prueba gratis termina el ${es}`,
            },
        },
        payload: { subscription_id: subscriptionId, trial_ends_at: trialEndsAt, card_mode: start ? "start" : "end",
                   ...(start ? { charge_amount: charge.chargeAmount ?? null, currency: charge.currency ?? null, card_last4: charge.card?.last4 ?? null } : {}) },
    };
}

/**
 * "Pay your next period": for an owner that pays each period by hand. [reminder] is the one of the last day. The amount already has the
 * coupon and the credit of the owner taken off. [payUrl] is the page of the front end that pays (EMAIL.LINKS.BILLING).
 */
export function renewalDueNotice(planCode: string, dueAt: string, amount: number, currency: string, reminder: boolean, payUrl: string,
                                 timeZone: string, subscriptionId: number): SystemNotice {
    const en = noticeDate(dueAt, "en", timeZone);
    const es = noticeDate(dueAt, "es", timeZone);
    const price = formatAmount(amount, currency);
    return {
        code: BILLING_NOTICES.RENEWAL_DUE, type: "BILLING",
        texts: {
            en: {
                subject: reminder ? "Last day to pay your plan" : `Pay your ${planCode} plan before ${en}`,
                message: (reminder
                    ? `Your ${planCode} plan period ends on ${en}. Pay ${price} today to keep it without interruption. `
                    : `Your ${planCode} plan period ends on ${en}. To keep it, pay ${price} before that day: the new period starts when the current one ends, so paying early loses nothing. `) +
                    "If you do not pay, your plan keeps working for a few more days and then it ends. If you do not want to renew, you can ignore this message.",
                short: reminder ? `Last day to pay your ${planCode} plan (${price})` : `Pay ${price} before ${en} to keep ${planCode}`,
            },
            es: {
                subject: reminder ? "Último día para pagar tu plan" : `Paga tu plan ${planCode} antes del ${es}`,
                message: (reminder
                    ? `El periodo de tu plan ${planCode} termina el ${es}. Paga ${price} hoy para conservarlo sin interrupciones. `
                    : `El periodo de tu plan ${planCode} termina el ${es}. Para conservarlo, paga ${price} antes de ese día: el nuevo periodo empieza cuando termina el actual, así que pagar antes no pierde nada. `) +
                    "Si no pagas, tu plan sigue funcionando unos días más y luego termina. Si no quieres renovar, puedes ignorar este mensaje.",
                short: reminder ? `Último día para pagar tu plan ${planCode} (${price})` : `Paga ${price} antes del ${es} para conservar ${planCode}`,
            },
        },
        payload: { subscription_id: subscriptionId, due_at: dueAt, amount, currency, reminder, pay_url: payUrl },
        ...(payUrl !== "" ? { button: { label: { en: "Pay now", es: "Pagar ahora" }, url: payUrl } } : {}),
    };
}

export function paymentFailedNotice(planCode: string, nextRetryAt: string | null, graceEndsAt: string, timeZone: string, subscriptionId: number,
                                    chargedByItself: boolean = true, payUrl: string = ""): SystemNotice {
    const graceEn = noticeDate(graceEndsAt, "en", timeZone);
    const graceEs = noticeDate(graceEndsAt, "es", timeZone);
    const retryEn = nextRetryAt ? noticeDate(nextRetryAt, "en", timeZone) : null;
    const retryEs = nextRetryAt ? noticeDate(nextRetryAt, "es", timeZone) : null;
    if (!chargedByItself) {
        // Nobody charges this plan: its period ended without a payment (the grace days run, then it ends)
        return {
            code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
            texts: {
                en: {
                    subject: `Your period ended: pay to keep ${planCode}`,
                    message: `Your ${planCode} plan period ended and we have not received your payment. Pay to keep ${planCode}: your plan keeps working until ${graceEn}; after that it ends.`,
                    short: `Your period ended. Pay to keep ${planCode}`,
                },
                es: {
                    subject: `Tu periodo terminó: paga para seguir con ${planCode}`,
                    message: `El periodo de tu plan ${planCode} terminó y no hemos recibido tu pago. Paga para seguir con ${planCode}: tu plan sigue funcionando hasta el ${graceEs}; después termina.`,
                    short: `Tu periodo terminó. Paga para seguir con ${planCode}`,
                },
            },
            payload: { subscription_id: subscriptionId, next_retry_at: null, grace_ends_at: graceEndsAt, pay_url: payUrl },
            ...(payUrl !== "" ? { button: { label: { en: "Pay now", es: "Pagar ahora" }, url: payUrl } } : {}),
        };
    }
    return {
        code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
        texts: {
            en: {
                subject: "We could not charge your plan",
                message: `The charge for your ${planCode} plan failed. ` +
                    (retryEn ? `We will try again on ${retryEn}. ` : "We will not try again by ourselves. ") +
                    `Your plan keeps working until ${graceEn}; after that it ends. Update your payment method to keep it.`,
                short: retryEn ? `Charge failed. Next try: ${retryEn}` : "Charge failed. Update your payment method",
            },
            es: {
                subject: "No pudimos cobrar tu plan",
                message: `El cobro de tu plan ${planCode} falló. ` +
                    (retryEs ? `Volveremos a intentarlo el ${retryEs}. ` : "No lo intentaremos de nuevo por nuestra cuenta. ") +
                    `Tu plan sigue funcionando hasta el ${graceEs}; después termina. Actualiza tu medio de pago para conservarlo.`,
                short: retryEs ? `El cobro falló. Próximo intento: ${retryEs}` : "El cobro falló. Actualiza tu medio de pago",
            },
        },
        payload: { subscription_id: subscriptionId, next_retry_at: nextRetryAt, grace_ends_at: graceEndsAt },
    };
}

export function registerBillingNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("subscription.trial_ending", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            trialEndingNotice(event.planCode, event.trialEndsAt, timeZone, event.subscriptionId,
                { cardMode: event.cardMode, chargeAmount: event.chargeAmount, currency: event.currency, card: event.card }));
    }, { mode: "async", name: "notification:subscription-trial-ending" });

    bus.on("subscription.renewal_failed", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            paymentFailedNotice(event.planCode, event.nextRetryAt, event.graceEndsAt, timeZone, event.subscriptionId, event.chargedByItself !== false, emailLink("billing")));
    }, { mode: "async", name: "notification:subscription-payment-failed" });

    bus.on("subscription.renewal_due", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            renewalDueNotice(event.planCode, event.dueAt, event.amount, event.currency, event.reminder, emailLink("billing"), timeZone, event.subscriptionId));
    }, { mode: "async", name: "notification:subscription-renewal-due" });
}

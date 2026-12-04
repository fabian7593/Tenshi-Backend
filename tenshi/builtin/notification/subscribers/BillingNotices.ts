import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { SystemNotice, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B9: the people who pay are told about the dates that matter, with the date in their language:
      - the free trial ends in a few days (PLANS.TRIAL_NOTICE_DAYS before, once);
      - a renewal charge failed (the first time and after each retry): when the next retry is, or that there is none, and until
        when the plan keeps working (the grace days).
    Single mode: the user who owns the subscription. Multi-tenant: the owners and admins of the organization (the roles that
    have organization.billing by default). They run in the background: the billing never waits for them nor fails because of them.
*/

export const BILLING_NOTICES = Object.freeze({
    TRIAL_ENDING: "SUBSCRIPTION_TRIAL_ENDING",
    PAYMENT_FAILED: "SUBSCRIPTION_PAYMENT_FAILED",
});

/** Who is told about the billing of a subscription. */
export async function billingRecipients(userId: string, organizationId: string | null): Promise<string[]> {
    if (!organizationId) return [userId];
    const dataSource = await Database.getInstance();
    const rows: Array<{ user_id: string }> = await dataSource.query(
        "SELECT user_id FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0 AND role_code IN ('owner', 'admin')", [organizationId]);
    return rows.length > 0 ? rows.map(row => row.user_id) : [userId];
}

export function trialEndingNotice(planCode: string, trialEndsAt: string, timeZone: string, subscriptionId: number): SystemNotice {
    const en = noticeDate(trialEndsAt, "en", timeZone);
    const es = noticeDate(trialEndsAt, "es", timeZone);
    return {
        code: BILLING_NOTICES.TRIAL_ENDING, type: "BILLING",
        texts: {
            en: {
                subject: `Your free trial ends on ${en}`,
                message: `Your free trial of the ${planCode} plan ends on ${en}. If you want to keep it, check your payment method before then; if you do nothing, the plan is charged when the trial ends. You can cancel before that day and nothing is charged.`,
                short: `Your free trial ends on ${en}`,
            },
            es: {
                subject: `Tu prueba gratis termina el ${es}`,
                message: `Tu prueba gratis del plan ${planCode} termina el ${es}. Si quieres conservarlo, revisa tu medio de pago antes de esa fecha; si no haces nada, el plan se cobra cuando termine la prueba. Puedes cancelar antes de ese día y no se cobra nada.`,
                short: `Tu prueba gratis termina el ${es}`,
            },
        },
        payload: { subscription_id: subscriptionId, trial_ends_at: trialEndsAt },
    };
}

export function paymentFailedNotice(planCode: string, nextRetryAt: string | null, graceEndsAt: string, timeZone: string, subscriptionId: number): SystemNotice {
    const graceEn = noticeDate(graceEndsAt, "en", timeZone);
    const graceEs = noticeDate(graceEndsAt, "es", timeZone);
    const retryEn = nextRetryAt ? noticeDate(nextRetryAt, "en", timeZone) : null;
    const retryEs = nextRetryAt ? noticeDate(nextRetryAt, "es", timeZone) : null;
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
            trialEndingNotice(event.planCode, event.trialEndsAt, timeZone, event.subscriptionId));
    }, { mode: "async", name: "notification:subscription-trial-ending" });

    bus.on("subscription.renewal_failed", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            paymentFailedNotice(event.planCode, event.nextRetryAt, event.graceEndsAt, timeZone, event.subscriptionId));
    }, { mode: "async", name: "notification:subscription-payment-failed" });
}

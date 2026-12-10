import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { formatMoney } from "@TenshiJS/i18n/Formats";
import { joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { SystemNotice, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B9: the people who pay are told about the dates that matter, with the date and the amounts in their language:
      - the free trial ends in a few days (PLANS.TRIAL_NOTICE_DAYS before, once);
      - an owner that pays each period by hand is told to pay: PLANS.RENEWAL_NOTICE_DAYS before the period ends, and a reminder on the
        last day (once each per period); when the period ends unpaid the failed-charge notice says "your period ended, pay to keep the plan";
      - a renewal charge failed (the first time and after each retry): when the next retry is, or that there is none, and until
        when the plan keeps working (the grace days).
    Single mode: the user who owns the subscription. Multi-tenant: the owners and admins of the organization (the roles that
    have organization.billing by default). They run in the background: the billing never waits for them nor fails because of them.
    The texts are in tenshi/data/json/i18n/notices.<language>.json.
*/

export const BILLING_NOTICES = Object.freeze({
    TRIAL_ENDING: "SUBSCRIPTION_TRIAL_ENDING",
    PAYMENT_FAILED: "SUBSCRIPTION_PAYMENT_FAILED",
    RENEWAL_DUE: "SUBSCRIPTION_RENEWAL_DUE",
});

const say = textsFor("notices");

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

/** The "pay now" button of the billing page, when there is one. */
function payButton(payUrl: string): Pick<SystemNotice, "button"> {
    return payUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.payNow")), url: payUrl } } : {};
}

/** What the notice of the end of a trial needs besides its date: the mode the trial started with and, in "start", what is charged and to which card. */
export interface TrialChargeInfo {
    cardMode?: "end" | "start";
    chargeAmount?: number | null;
    currency?: string | null;
    card?: { brand: string | null; last4: string | null } | null;
}

export function trialEndingNotice(planCode: string, trialEndsAt: string, timeZone: string, subscriptionId: number, charge: TrialChargeInfo = {}): SystemNotice {
    const start = charge.cardMode === "start";
    return {
        code: BILLING_NOTICES.TRIAL_ENDING, type: "BILLING",
        texts: inEveryLanguage(language => {
            const date = noticeDate(trialEndsAt, language, timeZone);
            const amount = typeof charge.chargeAmount === "number" && charge.currency ? formatMoney(charge.chargeAmount, charge.currency, language) : say(language, "trialEnding.priceOfPlan");
            const card = charge.card?.last4 ? say(language, "trialEnding.cardEnding", { last4: charge.card.last4 }) : say(language, "trialEnding.savedMethod");
            return {
                subject: say(language, "trialEnding.subject", { date }),
                message: start ? say(language, "trialEnding.messageCharge", { plan: planCode, date, amount, card }) : say(language, "trialEnding.message", { plan: planCode, date }),
            };
        }),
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
    return {
        code: BILLING_NOTICES.RENEWAL_DUE, type: "BILLING",
        texts: inEveryLanguage(language => {
            const values = { plan: planCode, date: noticeDate(dueAt, language, timeZone), amount: formatMoney(amount, currency, language) };
            return {
                subject: say(language, reminder ? "renewalDue.subjectLastDay" : "renewalDue.subject", values),
                message: joinSentences(language, [say(language, reminder ? "renewalDue.messageLastDay" : "renewalDue.message", values), say(language, "renewalDue.ifNotPaid")]),
                short: say(language, reminder ? "renewalDue.shortLastDay" : "renewalDue.short", values),
            };
        }),
        payload: { subscription_id: subscriptionId, due_at: dueAt, amount, currency, reminder, pay_url: payUrl },
        ...payButton(payUrl),
    };
}

export function paymentFailedNotice(planCode: string, nextRetryAt: string | null, graceEndsAt: string, timeZone: string, subscriptionId: number,
                                    chargedByItself: boolean = true, payUrl: string = ""): SystemNotice {
    if (!chargedByItself) {
        // Nobody charges this plan: its period ended without a payment (the grace days run, then it ends)
        return {
            code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
            texts: inEveryLanguage(language => ({
                subject: say(language, "periodEnded.subject", { plan: planCode }),
                message: say(language, "periodEnded.message", { plan: planCode, date: noticeDate(graceEndsAt, language, timeZone) }),
                short: say(language, "periodEnded.short", { plan: planCode }),
            })),
            payload: { subscription_id: subscriptionId, next_retry_at: null, grace_ends_at: graceEndsAt, pay_url: payUrl },
            ...payButton(payUrl),
        };
    }
    return {
        code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const retry = nextRetryAt ? noticeDate(nextRetryAt, language, timeZone) : null;
            return {
                subject: say(language, "paymentFailed.subject"),
                message: joinSentences(language, [
                    say(language, "paymentFailed.message", { plan: planCode }),
                    retry ? say(language, "paymentFailed.retry", { date: retry }) : say(language, "paymentFailed.noRetry"),
                    say(language, "paymentFailed.until", { date: noticeDate(graceEndsAt, language, timeZone) }),
                ]),
                short: retry ? say(language, "paymentFailed.shortRetry", { date: retry }) : say(language, "paymentFailed.shortNoRetry"),
            };
        }),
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

import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { companyNoticeLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { getPlan } from "@TenshiJS/billing/Plans";
import { formatMoney } from "@TenshiJS/i18n/Formats";
import { Language, joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { textIn } from "@TenshiJS/i18n/Translations";
import { NoticeName, SystemNotice, inEveryLanguage, nameIn, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    B9: the people who pay are told about the dates that matter, with the date and the amounts in their language:
      - the free trial ends in a few days (PLANS.TRIAL_NOTICE_DAYS before, once);
      - an owner that pays each period by hand is told to pay: PLANS.RENEWAL_NOTICE_DAYS before the period ends, and a reminder on the
        last day (once each per period); when the period ends unpaid the failed-charge notice says "your period ended, pay to keep the plan";
      - a renewal charge failed (the first time and after each retry): when the next retry is, or that there is none, and until
        when the plan keeps working (the grace days);
      - 2.1x: the principal payment method was declined and the backup paid the renewal (update the principal);
      - 3.1.27: a plan paid in advance ends in a few days and does not renew by itself (PLANS.EXPIRY_NOTICE_DAYS before, once);
      - 3.1.27: a plan of 6 months or more renews by itself in a few days: when, how much, to which card and how to avoid it
        (PLANS.AUTO_RENEWAL_NOTICE_DAYS before, once per period).
    Single mode: the user who owns the subscription. Multi-tenant: the owners and admins of the organization (the roles that
    have organization.billing by default). They run in the background: the billing never waits for them nor fails because of them.
    The texts are in tenshi/data/json/i18n/notices.<language>.json.
*/

export const BILLING_NOTICES = Object.freeze({
    TRIAL_ENDING: "SUBSCRIPTION_TRIAL_ENDING",
    PAYMENT_FAILED: "SUBSCRIPTION_PAYMENT_FAILED",
    RENEWAL_DUE: "SUBSCRIPTION_RENEWAL_DUE",
    BACKUP_CHARGED: "PAYMENT_METHOD_BACKUP_CHARGED",
    ENDS_SOON: "SUBSCRIPTION_ENDS_SOON",
    RENEWS_SOON: "SUBSCRIPTION_RENEWS_SOON",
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

/** The name of the plan [code] as each person reads it (its code when the plan is gone). */
export async function planNames(code: string | null | undefined): Promise<NoticeName> {
    const plan = await getPlan(code);
    return plan ? inEveryLanguage(language => textIn(plan, language).name) : String(code ?? "");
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

export function trialEndingNotice(plan: NoticeName, trialEndsAt: string, timeZone: string, subscriptionId: number, charge: TrialChargeInfo = {}): SystemNotice {
    const start = charge.cardMode === "start";
    // A coupon or a credit covers the first period: nobody has to pay it nor to add a card
    const free = charge.chargeAmount === 0;
    return {
        code: BILLING_NOTICES.TRIAL_ENDING, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = {
                plan: nameIn(plan, language), date: noticeDate(trialEndsAt, language, timeZone),
                amount: typeof charge.chargeAmount === "number" && charge.currency ? formatMoney(charge.chargeAmount, charge.currency, language) : say(language, "trialEnding.priceOfPlan"),
                card: charge.card?.last4 ? say(language, "trialEnding.cardEnding", { last4: charge.card.last4 }) : say(language, "trialEnding.savedMethod"),
            };
            return {
                subject: say(language, "trialEnding.subject", variables),
                message: say(language, free ? "trialEnding.messageFree" : start ? "trialEnding.messageCharge" : "trialEnding.message", variables),
                variables,
            };
        }),
        payload: { subscription_id: subscriptionId, trial_ends_at: trialEndsAt, card_mode: start ? "start" : "end",
                   ...(start || free ? { charge_amount: charge.chargeAmount ?? null, currency: charge.currency ?? null, card_last4: charge.card?.last4 ?? null } : {}) },
    };
}

/**
 * "Pay your next period": for an owner that pays each period by hand. [reminder] is the one of the last day. The amount already has the
 * coupon and the credit of the owner taken off: with 0 there is nothing to pay, and it says that the plan renews by itself. [payUrl] is the page of
 * the front end that pays (EMAIL.LINKS.BILLING).
 */
export function renewalDueNotice(plan: NoticeName, dueAt: string, amount: number, currency: string, reminder: boolean, payUrl: string,
                                 timeZone: string, subscriptionId: number): SystemNotice {
    const free = amount <= 0;
    return {
        code: BILLING_NOTICES.RENEWAL_DUE, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { plan: nameIn(plan, language), date: noticeDate(dueAt, language, timeZone), amount: formatMoney(amount, currency, language) };
            if (free) {
                return { subject: say(language, "renewalDue.subjectFree", variables), message: say(language, "renewalDue.messageFree", variables),
                         short: say(language, "renewalDue.shortFree", variables), variables };
            }
            return {
                subject: say(language, reminder ? "renewalDue.subjectLastDay" : "renewalDue.subject", variables),
                message: joinSentences(language, [say(language, reminder ? "renewalDue.messageLastDay" : "renewalDue.message", variables), say(language, "renewalDue.ifNotPaid")]),
                short: say(language, reminder ? "renewalDue.shortLastDay" : "renewalDue.short", variables),
                variables,
            };
        }),
        payload: { subscription_id: subscriptionId, due_at: dueAt, amount, currency, reminder, pay_url: free ? "" : payUrl },
        ...(free ? {} : payButton(payUrl)),
    };
}

/** {plan}, {date} (until when the plan keeps working) and {retry} (when the next try is, or that there is none). */
export function paymentFailedNotice(plan: NoticeName, nextRetryAt: string | null, graceEndsAt: string, timeZone: string, subscriptionId: number,
                                    chargedByItself: boolean = true, payUrl: string = ""): SystemNotice {
    const variablesIn = (language: Language) => ({
        plan: nameIn(plan, language), date: noticeDate(graceEndsAt, language, timeZone),
        retry: nextRetryAt && chargedByItself ? say(language, "paymentFailed.retry", { date: noticeDate(nextRetryAt, language, timeZone) }) : say(language, "paymentFailed.noRetry"),
    });
    if (!chargedByItself) {
        // Nobody charges this plan: its period ended without a payment (the grace days run, then it ends)
        return {
            code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
            texts: inEveryLanguage(language => {
                const variables = variablesIn(language);
                return {
                    subject: say(language, "periodEnded.subject", variables), message: say(language, "periodEnded.message", variables),
                    short: say(language, "periodEnded.short", variables), variables,
                };
            }),
            payload: { subscription_id: subscriptionId, next_retry_at: null, grace_ends_at: graceEndsAt, pay_url: payUrl },
            ...payButton(payUrl),
        };
    }
    return {
        code: BILLING_NOTICES.PAYMENT_FAILED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = variablesIn(language);
            return {
                subject: say(language, "paymentFailed.subject"),
                message: joinSentences(language, [say(language, "paymentFailed.message", variables), variables.retry, say(language, "paymentFailed.until", variables)]),
                short: nextRetryAt ? say(language, "paymentFailed.shortRetry", { date: noticeDate(nextRetryAt, language, timeZone) }) : say(language, "paymentFailed.shortNoRetry"),
                variables,
            };
        }),
        payload: { subscription_id: subscriptionId, next_retry_at: nextRetryAt, grace_ends_at: graceEndsAt },
    };
}

/** 2.1x. {plan}, {principal} (the card that was declined) and {backup} (the card that paid), with the button of the billing page. */
export function backupChargedNotice(plan: NoticeName, principal: { last4: string | null } | null, backup: { last4: string | null },
                                    subscriptionId: number | null, billingUrl: string): SystemNotice {
    return {
        code: BILLING_NOTICES.BACKUP_CHARGED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = {
                plan: nameIn(plan, language),
                principal: principal?.last4 ? say(language, "trialEnding.cardEnding", { last4: principal.last4 }) : say(language, "backupCharged.principalCard"),
                backup: backup.last4 ? say(language, "trialEnding.cardEnding", { last4: backup.last4 }) : say(language, "backupCharged.backupCard"),
            };
            return { subject: say(language, "backupCharged.subject"), message: say(language, "backupCharged.message", variables),
                     short: say(language, "backupCharged.short"), variables };
        }),
        payload: { subscription_id: subscriptionId, principal_last4: principal?.last4 ?? null, backup_last4: backup.last4 },
        ...(billingUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.openBilling")), url: billingUrl } } : {}),
    };
}

/** 3.1.27. {plan} and {date}: a plan paid in advance ends, with the button of the page that pays it again. */
export function planEndsSoonNotice(plan: NoticeName, endsAt: string, timeZone: string, subscriptionId: number, plansUrl: string): SystemNotice {
    return {
        code: BILLING_NOTICES.ENDS_SOON, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { plan: nameIn(plan, language), date: noticeDate(endsAt, language, timeZone) };
            return { subject: say(language, "endsSoon.subject", variables), message: say(language, "endsSoon.message", variables),
                     short: say(language, "endsSoon.short", variables), variables };
        }),
        payload: { subscription_id: subscriptionId, ends_at: endsAt },
        ...(plansUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.seePlans")), url: plansUrl } } : {}),
    };
}

/** 3.1.27. {plan}, {date}, {amount} and {card}: a long period is charged by itself, with the button of the page that cancels it. */
export function planRenewsSoonNotice(plan: NoticeName, renewsAt: string, amount: number, currency: string, card: { last4: string | null } | null,
                                     timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: BILLING_NOTICES.RENEWS_SOON, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = {
                plan: nameIn(plan, language), date: noticeDate(renewsAt, language, timeZone), amount: formatMoney(amount, currency, language),
                card: card?.last4 ? say(language, "trialEnding.cardEnding", { last4: card.last4 }) : say(language, "trialEnding.savedMethod"),
            };
            return { subject: say(language, "renewsSoon.subject", variables), message: say(language, "renewsSoon.message", variables),
                     short: say(language, "renewsSoon.short", variables), variables };
        }),
        payload: { subscription_id: subscriptionId, renews_at: renewsAt, amount, currency },
        ...(billingUrl !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.openBilling")), url: billingUrl } } : {}),
    };
}

export function registerBillingNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("subscription.trial_ending", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            trialEndingNotice(await planNames(event.planCode), event.trialEndsAt, timeZone, event.subscriptionId,
                { cardMode: event.cardMode, chargeAmount: event.chargeAmount, currency: event.currency, card: event.card }));
    }, { mode: "async", name: "notification:subscription-trial-ending" });

    bus.on("subscription.renewal_failed", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            paymentFailedNotice(await planNames(event.planCode), event.nextRetryAt, event.graceEndsAt, timeZone, event.subscriptionId, event.chargedByItself !== false, companyNoticeLink("billing", event.organizationId)));
    }, { mode: "async", name: "notification:subscription-payment-failed" });

    bus.on("subscription.renewal_due", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            renewalDueNotice(await planNames(event.planCode), event.dueAt, event.amount, event.currency, event.reminder, companyNoticeLink("billing", event.organizationId), timeZone, event.subscriptionId));
    }, { mode: "async", name: "notification:subscription-renewal-due" });

    bus.on("payment_method.backup_charged", async (event) => {
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            backupChargedNotice(await planNames(event.planCode), event.principal, event.backup, event.subscriptionId, companyNoticeLink("billing", event.organizationId)));
    }, { mode: "async", name: "notification:payment-method-backup-charged" });

    bus.on("subscription.expiring", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            planEndsSoonNotice(await planNames(event.planCode), event.expiresAt, timeZone, event.subscriptionId, companyNoticeLink("plans", event.organizationId)));
    }, { mode: "async", name: "notification:subscription-ends-soon" });

    bus.on("subscription.renewing_soon", async (event) => {
        const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
        await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
            planRenewsSoonNotice(await planNames(event.planCode), event.renewsAt, event.amount, event.currency, event.card, timeZone, event.subscriptionId, companyNoticeLink("billing", event.organizationId)));
    }, { mode: "async", name: "notification:subscription-renews-soon" });
}

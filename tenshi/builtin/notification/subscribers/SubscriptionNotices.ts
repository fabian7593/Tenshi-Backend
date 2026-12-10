import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { emailLink } from "@TenshiJS/services/EmailServices/EmailLinks";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { subscriptionOf } from "@TenshiJS/billing/SubscriptionRepository";
import { defaultPlanCode, getPlan, getPrice, planCatalog } from "@TenshiJS/billing/Plans";
import { nextChargeOf } from "@TenshiJS/billing/NextCharge";
import { formatMoney, formatNumber } from "@TenshiJS/i18n/Formats";
import { joinSentences } from "@TenshiJS/i18n/Languages";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { SystemNotice, inEveryLanguage, noticeDate, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    2.1p.2 (A13): the people who pay are told, in the app and by email, about each step of the life of their plan, like the customer
    emails of Stripe Billing:

      SUBSCRIPTION_ACTIVATED   a purchase, or a free trial that became paid: "your plan is active" and the next payment.
                               A complimentary plan (given by the platform): "you have the plan", with its end and no word about payments
      SUBSCRIPTION_CHANGED     an upgrade (or a change) applied: the new plan from today; a downgrade scheduled: "it changes on {date}"
                               (when that downgrade takes effect nothing more is sent: the notice of the schedule said it). On a plan paid
                               per seat a change of seats says how many there were and how many there are or will be
      SUBSCRIPTION_CANCELED    canceled at the end of the period: active until {date}, and how to undo it
      SUBSCRIPTION_RESUMED     the cancel was undone: the plan goes on
      SUBSCRIPTION_ENDED       the plan ended (not renewed, a trial not paid, a gift that ended, canceled now): the default plan it is on now
      PAYMENT_REFUNDED         what was refunded and of which payment (its receipt number, else its reference)

    Never two emails for the same thing: the receipt of each payment already covers the money, so these never say what was paid; a free
    trial that starts, a cancel or an end because the organization closes (those notices say it), a cancel that applies now (the ended
    notice says it), an end replaced by another plan (the new plan is the news) and a resume that undoes a closing send nothing.
    The people: billingRecipients (the owners and admins of the organization; the payer when there is none), each one in its language
    (the texts are in tenshi/data/json/i18n/notices.<language>.json). In the background: the billing never waits for them nor fails
    because of them. NOTIFICATIONS.BILLING_UPDATES_ENABLED false turns them all off.
*/

export const SUBSCRIPTION_NOTICES = Object.freeze({
    ACTIVATED: "SUBSCRIPTION_ACTIVATED",
    CHANGED: "SUBSCRIPTION_CHANGED",
    CANCELED: "SUBSCRIPTION_CANCELED",
    RESUMED: "SUBSCRIPTION_RESUMED",
    ENDED: "SUBSCRIPTION_ENDED",
    REFUNDED: "PAYMENT_REFUNDED",
});

const say = textsFor("notices");

/** The button of the billing page of the front end (EMAIL.LINKS.BILLING), when there is one: [key] is its text in notices.json. */
function billingButton(url: string, key: "button.openBilling" | "button.resumePlan" | "button.seePlans"): Pick<SystemNotice, "button"> {
    return url !== "" ? { button: { label: inEveryLanguage(language => say(language, key)), url } } : {};
}

/** What the notice of a plan that became active says of the next payment (null: nothing, a complimentary plan or a free price). */
export interface NextPayment {
    /** The date of the next payment (the end of the current period) */
    at: string;
    /** What it costs (coupon and credit taken off), in minor units */
    total: number;
    currency: string;
}

/**
 * "Your plan {plan} is active" and the next payment. [complimentary]: the plan the platform gave, with its end ([endsAt]; null = no end)
 * and the plan the account goes to then ([defaultPlan]); never a word about payments.
 */
export function activatedNotice(planName: string, subscriptionId: number, timeZone: string, billingUrl: string,
                                details: { complimentary?: boolean; next?: NextPayment | null; endsAt?: string | null; defaultPlan?: string | null } = {}): SystemNotice {
    const { next, endsAt, defaultPlan } = details;
    if (details.complimentary) {
        return {
            code: SUBSCRIPTION_NOTICES.ACTIVATED, type: "BILLING",
            texts: inEveryLanguage(language => ({
                subject: say(language, "gift.subject", { plan: planName }),
                message: joinSentences(language, [
                    say(language, "gift.message", { plan: planName }),
                    endsAt ? say(language, "gift.until", { date: noticeDate(endsAt, language, timeZone) }) : say(language, "gift.noEnd"),
                    endsAt && defaultPlan ? say(language, "gift.then", { next: defaultPlan }) : null,
                ]),
            })),
            payload: { subscription_id: subscriptionId, complimentary: true, ends_at: endsAt ?? null },
            ...billingButton(billingUrl, "button.openBilling"),
        };
    }
    return {
        code: SUBSCRIPTION_NOTICES.ACTIVATED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const date = next ? noticeDate(next.at, language, timeZone) : null;
            return {
                subject: say(language, "activated.subject", { plan: planName }),
                message: joinSentences(language, [
                    say(language, "activated.message", { plan: planName }),
                    next && date ? say(language, "activated.nextPayment", { amount: formatMoney(next.total, next.currency, language), date }) : null,
                    say(language, "activated.seeBilling"),
                ]),
                ...(date ? { short: say(language, "activated.shortNext", { plan: planName, date }) } : {}),
            };
        }),
        payload: { subscription_id: subscriptionId, next_payment_at: next?.at ?? null },
        ...billingButton(billingUrl, "button.openBilling"),
    };
}

/** An upgrade (or a change) applied today: the new plan [toPlan] from today ([fromPlan] "" when the old one is not known). */
export function changeAppliedNotice(fromPlan: string, toPlan: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.CHANGED, type: "BILLING",
        texts: inEveryLanguage(language => ({
            subject: say(language, "changed.subject", { to: toPlan }),
            message: joinSentences(language, [
                fromPlan ? say(language, "changed.message", { from: fromPlan, to: toPlan }) : say(language, "changed.messageNoFrom", { to: toPlan }),
                say(language, "changed.applies", { to: toPlan }),
            ]),
        })),
        payload: { subscription_id: subscriptionId, status: "applied", from_plan: fromPlan, to_plan: toPlan },
        ...billingButton(billingUrl, "button.openBilling"),
    };
}

/** A downgrade scheduled: [fromPlan] stays until [effectiveAt], then [toPlan] starts; it can be undone before that day. */
export function changeScheduledNotice(fromPlan: string, toPlan: string, effectiveAt: string, timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.CHANGED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const date = noticeDate(effectiveAt, language, timeZone);
            return {
                subject: say(language, "changeScheduled.subject", { to: toPlan, date }),
                message: joinSentences(language, [say(language, "changeScheduled.message", { from: fromPlan, to: toPlan, date }), say(language, "changeScheduled.undo")]),
            };
        }),
        payload: { subscription_id: subscriptionId, status: "scheduled", from_plan: fromPlan, to_plan: toPlan, effective_at: effectiveAt },
        ...billingButton(billingUrl, "button.openBilling"),
    };
}

/** 2.1r: the seats of the plan [planName] before and after a change that keeps the price. */
export interface SeatsChange {
    planName: string;
    from: number;
    to: number;
}

/** Another number of seats (2.1r): from today, or ([effectiveAt]) at the end of the period, when it can still be undone. */
export function seatsChangedNotice(seats: SeatsChange, effectiveAt: string | null, timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.CHANGED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const variables = { plan: seats.planName, from: formatNumber(seats.from, language), to: formatNumber(seats.to, language) };
            if (effectiveAt === null) {
                return {
                    subject: say(language, "seatsChanged.subject", variables),
                    message: joinSentences(language, [say(language, "seatsChanged.message", variables), say(language, "seatsChanged.applies")]),
                };
            }
            const date = noticeDate(effectiveAt, language, timeZone);
            return {
                subject: say(language, "seatsScheduled.subject", { ...variables, date }),
                message: joinSentences(language, [say(language, "seatsScheduled.message", { ...variables, date }), say(language, "changeScheduled.undo")]),
            };
        }),
        payload: {
            subscription_id: subscriptionId, status: effectiveAt === null ? "applied" : "scheduled", from_plan: seats.planName, to_plan: seats.planName,
            from_quantity: seats.from, to_quantity: seats.to, ...(effectiveAt === null ? {} : { effective_at: effectiveAt }),
        },
        ...billingButton(billingUrl, "button.openBilling"),
    };
}

/** Canceled at the end of the period: active until [endsAt], then [defaultPlan]; how to undo it. [complimentary]: no word about payments. */
export function canceledNotice(planName: string, endsAt: string, timeZone: string, subscriptionId: number, billingUrl: string,
                               details: { complimentary?: boolean; defaultPlan?: string | null } = {}): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.CANCELED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const date = noticeDate(endsAt, language, timeZone);
            return {
                subject: say(language, "canceled.subject", { plan: planName, date }),
                message: joinSentences(language, [
                    details.defaultPlan ? say(language, "canceled.messageThen", { plan: planName, date, next: details.defaultPlan })
                        : say(language, "canceled.message", { plan: planName, date }),
                    details.complimentary ? null : say(language, "canceled.noMoreCharges"),
                    say(language, "canceled.undo", { date }),
                ]),
                short: say(language, "canceled.short", { plan: planName, date }),
            };
        }),
        payload: { subscription_id: subscriptionId, ends_at: endsAt },
        ...billingButton(billingUrl, "button.resumePlan"),
    };
}

/** The cancel was undone: the plan goes on after [periodEnd]. */
export function resumedNotice(planName: string, periodEnd: string, timeZone: string, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.RESUMED, type: "BILLING",
        texts: inEveryLanguage(language => ({
            subject: say(language, "resumed.subject", { plan: planName }),
            message: say(language, "resumed.message", { plan: planName, date: noticeDate(periodEnd, language, timeZone) }),
        })),
        payload: { subscription_id: subscriptionId },
        ...billingButton(billingUrl, "button.openBilling"),
    };
}

/** The plan [planName] ended: the account is on [defaultPlan] now (null: no plan), nothing was deleted. */
export function endedNotice(planName: string, defaultPlan: string | null, subscriptionId: number, billingUrl: string): SystemNotice {
    return {
        code: SUBSCRIPTION_NOTICES.ENDED, type: "BILLING",
        texts: inEveryLanguage(language => ({
            subject: say(language, "ended.subject", { plan: planName }),
            message: joinSentences(language, [
                say(language, "ended.message", { plan: planName }),
                defaultPlan ? say(language, "ended.nowOn", { next: defaultPlan }) : null,
                say(language, "ended.nothingDeleted"),
            ]),
            ...(defaultPlan ? { short: say(language, "ended.shortNext", { plan: planName, next: defaultPlan }) } : {}),
        })),
        payload: { subscription_id: subscriptionId, default_plan: defaultPlan },
        ...billingButton(billingUrl, "button.seePlans"),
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
    return {
        code: SUBSCRIPTION_NOTICES.REFUNDED, type: "BILLING",
        texts: inEveryLanguage(language => {
            const amount = formatMoney(refunded, payment.currency, language);
            const date = noticeDate(payment.paidAt, language, timeZone);
            const which = payment.receipt ? say(language, "refunded.receipt", { number: payment.receipt }) : say(language, "refunded.reference", { number: payment.reference });
            return {
                subject: say(language, "refunded.subject", { amount }),
                message: joinSentences(language, [
                    say(language, full ? "refunded.messageAll" : "refunded.message", { amount, total: formatMoney(payment.total, payment.currency, language), date, which }),
                    say(language, "refunded.days"),
                ]),
                short: say(language, "refunded.short", { amount, date }),
            };
        }),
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
    return { at: new Date(subscription.current_period_end).toISOString(), total: next.total, currency: next.currency };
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
        // 2.1r: the same price with another number of seats: the notice talks of the seats, the plan did not change
        if (event.fromPriceId === event.toPriceId && typeof event.fromQuantity === "number" && typeof event.toQuantity === "number") {
            await noticeUsers(await billingRecipients(event.userId, event.organizationId ?? null),
                seatsChangedNotice({ planName: current, from: event.fromQuantity, to: event.toQuantity }, scheduled ? event.effectiveAt : null, timeZone(), event.subscriptionId, emailLink("billing")));
            return;
        }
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

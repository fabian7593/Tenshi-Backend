import { EntityManager } from "typeorm";
import { ConstLogs } from "tenshi/consts/Const";
import logger from "tenshi/utils/logger";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { EventContext } from "tenshi/events/TenshiEvents";
import { User } from "tenshi/entity/User";

/*
    The delivery state of the emails of an account (users.email_status) and what it allows.

      ok            every email is sent
      unsubscribed  the user asked for no news: only "transactional" emails are sent
      bounced       the address does not receive (a hard bounce): nothing is sent, not even transactional
      complained    the user marked an email as spam: only "transactional" emails are sent

    Every email declares its category (IEmailOptions.category, "transactional" by default):

      transactional  the account and its security (confirmation, reset, notices): sent always, except to a bounced address
      news           news and marketing: sent only to an "ok" address, and carries the List-Unsubscribe headers (Unsubscribe.ts)

    EmailService checks it before it sends. What is not sent is counted in emailMetrics (and logged without the address).
*/

export type EmailStatus = "ok" | "unsubscribed" | "bounced" | "complained";
export type EmailCategory = "transactional" | "news";

/** Who changed the state: the provider, the link of an email, the switch of the profile, a consent of the page of privacy or the sign-up. */
export type NewsVia = "webhook" | "unsubscribe" | "resubscribe" | "profile" | "consent";

export const EMAIL_STATUSES: ReadonlyArray<EmailStatus> = Object.freeze(["ok", "unsubscribed", "bounced", "complained"]);

/** Why an email of [category] is not sent to an address in [status], or null when it is sent. */
export function suppressionReason(status: EmailStatus | null, category: EmailCategory): string | null {
    if (status === null || status === "ok") return null;
    if (status === "bounced") return "bounced";
    return category === "news" ? status : null;
}

/** What EmailService counted since the process started (a counter per outcome; nothing personal). */
export interface EmailMetrics {
    sent: number;
    failed: number;
    suppressed: number;
    suppressedByReason: Record<string, number>;
    suppressedByCategory: Record<string, number>;
}

const counters: EmailMetrics = { sent: 0, failed: 0, suppressed: 0, suppressedByReason: {}, suppressedByCategory: {} };

export const emailMetrics = {
    sent(): void { counters.sent++; },
    failed(): void { counters.failed++; },
    suppressed(reason: string, category: EmailCategory): void {
        counters.suppressed++;
        counters.suppressedByReason[reason] = (counters.suppressedByReason[reason] ?? 0) + 1;
        counters.suppressedByCategory[category] = (counters.suppressedByCategory[category] ?? 0) + 1;
    },
    /** A copy of the counters. */
    snapshot(): EmailMetrics {
        return { ...counters, suppressedByReason: { ...counters.suppressedByReason }, suppressedByCategory: { ...counters.suppressedByCategory } };
    },
    /** Tests only. */
    reset(): void {
        counters.sent = 0; counters.failed = 0; counters.suppressed = 0;
        counters.suppressedByReason = {}; counters.suppressedByCategory = {};
    },
};

/**
 * The status of the account that has [email], or null when there is none or the database is not connected (a unit test, a
 * script): then nothing is suppressed. Never throws: the state is a courtesy of the service, it must not stop an email by an error.
 */
export async function emailStatusOf(email: string): Promise<EmailStatus | null> {
    try {
        const dataSource = Database.current();
        if (dataSource === null || dataSource.isInitialized !== true) return null;
        const rows = await dataSource.query("SELECT email_status FROM users WHERE email = ? AND is_deleted = 0 LIMIT 1", [email]);
        const status = rows?.[0]?.email_status;
        return (EMAIL_STATUSES as ReadonlyArray<string>).includes(status) ? status as EmailStatus : null;
    } catch (error: any) {
        await logger(ConstLogs.LOG_ERROR, `EmailDelivery.emailStatusOf: ` + (error?.message ?? error));
        return null;
    }
}

/**
 * Sets the status of the account with [email] (the event user.email_status_changed goes to the audit when it changed).
 * "complained" is never lowered to "bounced" by a webhook: a complaint is the stronger fact. Returns whether it changed.
 */
export async function setEmailStatus(email: string, status: EmailStatus, via: NewsVia): Promise<boolean> {
    const dataSource = Database.current();
    if (dataSource === null) return false;
    const rows = await dataSource.query("SELECT id, email_status FROM users WHERE email = ? AND is_deleted = 0 LIMIT 1", [email]);
    if (!rows?.[0]) return false;
    return setEmailStatusOf(String(rows[0].id), rows[0].email_status as EmailStatus, status, via);
}

/** Sets the status of the user [userId], that has [from] now (inside the transaction of [manager] when there is one). Returns whether it changed. */
export async function setEmailStatusOf(userId: string, from: EmailStatus, status: EmailStatus, via: NewsVia,
    options: { manager?: EntityManager | null; context?: EventContext } = {}): Promise<boolean> {
    if (from === status || (from === "complained" && status === "bounced")) return false;
    const dataSource = Database.current();
    if (dataSource === null) return false;
    await (options.manager ?? dataSource.manager).getRepository(User).update({ id: userId }, { email_status: status, email_status_updated_at: new Date() });
    await eventBus.publish("user.email_status_changed", { userId, from, to: status, via, context: options.context ?? systemContext() });
    return true;
}
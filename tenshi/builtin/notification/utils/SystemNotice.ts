import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { debuggingMessage } from "@TenshiJS/utils/logsUtils";

/*
    The notices the framework itself sends to people (a closing of the organization, a trial that ends, a charge that failed...):
    one notification of the module notification per user, in the language of the user, and the email of the same text.

    Each kind has a notification definition (table notifications, is_system = 1) that is created the first time it is used, so a
    project does not have to seed anything; an admin can read it in GET /notification/get_all. The texts of the person are not in
    that row: they come in English and Spanish from the caller and the one of the user wins (GET/PUT /me/preferences language, else
    the language of the account, else English). The channels the user turned off (notification_channels) are respected, per
    code. Nothing here ever throws: a notice is a courtesy, the thing that caused it is never undone because it failed.
*/

/** The text of a notice in one language. */
export interface NoticeText {
    /** Subject of the email and title of the notification (100 characters at most) */
    subject: string;
    /** The body of the email and of the notification */
    message: string;
    /** The short text the bell shows (the subject when missing) */
    short?: string;
}

export interface SystemNotice {
    /** The code of the definition (60 characters at most), for example ORGANIZATION_CLOSING_SCHEDULED */
    code: string;
    /** The type of the definition: one of NOTIFICATIONS.TYPES */
    type: "SYSTEM" | "BILLING" | "GENERAL" | "SECURITY";
    texts: { en: NoticeText; es: NoticeText };
    /** Attached to the notification of each user (any JSON the front end can use) */
    payload?: Record<string, unknown>;
    /** The button of the email */
    button?: { label: { en: string; es: string }; url: string };
}

/** The codes whose definition exists (the table is read once per process and code). */
const known = new Set<string>();

const clip = (text: string, size: number): string => (text.length > size ? text.slice(0, size - 1) + "…" : text);

/** "es" for any Spanish language tag, English otherwise. */
export function noticeLanguage(...candidates: Array<string | null | undefined>): "en" | "es" {
    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim() !== "") return /^es([-_]|$)/i.test(candidate.trim()) ? "es" : "en";
    }
    return "en";
}

/** Creates the definition of [notice] when it does not exist yet (a race with another process is not an error). */
async function ensureDefinition(notice: SystemNotice): Promise<void> {
    if (known.has(notice.code)) return;
    const dataSource = await Database.getInstance();
    const en = notice.texts.en;
    await dataSource.query(
        "INSERT IGNORE INTO notifications (code, type, subject, email_message, another_message, notification_message, required_send_email, " +
        "text_from_email_message_json, email_template, language, is_system) VALUES (?, ?, ?, ?, '', ?, 0, 0, NULL, 'en', 1)",
        [notice.code, notice.type, clip(en.subject, 100), clip(en.message, 800), clip(en.short ?? en.subject, 800)]);
    known.add(notice.code);
}

/**
 * Sends [notice] to [userIds] (the module notification must be on; otherwise nothing is sent). Answers how many users got
 * the notification in the app. The emails go out too, to the ones who did not turn the email channel of this code off.
 */
export async function noticeUsers(userIds: string[], notice: SystemNotice): Promise<number> {
    try {
        if (userIds.length === 0 || !moduleRegistry.isActive("notification")) return 0;
        await ensureDefinition(notice);
        const dataSource = await Database.getInstance();
        const users: Array<{ id: string; email: string; first_name: string | null; last_name: string | null; language: string | null }> =
            await dataSource.query("SELECT id, email, first_name, last_name, language FROM users WHERE id IN (?) AND is_deleted = 0", [[...new Set(userIds)]]);
        const preferences = new PreferenceService();
        let stored = 0;
        for (const user of users) {
            const language = noticeLanguage(await preferences.languageOf(user.id), user.language);
            const text = notice.texts[language];
            if (await preferences.allowsChannel(user.id, notice.code, "in_app")) {
                await dataSource.query(
                    "INSERT INTO user_notifications (subject, email_message, another_message, notification_message, payload, is_read, is_deleted, created_date, " +
                    "notification, user_send, user_receive) VALUES (?, ?, '', ?, ?, 0, 0, ?, ?, NULL, ?)",
                    [clip(text.subject, 100), clip(text.message, 800), clip(text.short ?? text.subject, 800),
                     notice.payload ? JSON.stringify(notice.payload) : null, new Date(), notice.code, user.id]);
                stored++;
            }
            if (await preferences.allowsChannel(user.id, notice.code, "email")) {
                await sendAccountEmail({ email: user.email, language, first_name: user.first_name, last_name: user.last_name }, "notificationEmail", {
                    emailSubject: text.subject, emailContent: text.message,
                    ...(notice.button ? { buttonLabel: notice.button.label[language], buttonUrl: notice.button.url } : {}),
                });
            }
        }
        return stored;
    } catch (error) {
        debuggingMessage(`The notice ${notice.code} could not be sent: ${error instanceof Error ? error.message : String(error)}`);
        return 0;
    }
}

/** The ids of the active members of an organization (to tell them what happens to it). */
export async function activeMemberIds(organizationId: string): Promise<string[]> {
    const dataSource = await Database.getInstance();
    const rows: Array<{ user_id: string }> = await dataSource.query(
        "SELECT user_id FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0", [organizationId]);
    return rows.map(row => row.user_id);
}

/** A date for a person: "December 4, 2026" / "4 de diciembre de 2026", in the time zone of the billing calendar. */
export function noticeDate(date: Date | string, language: "en" | "es", timeZone: string): string {
    return new Intl.DateTimeFormat(language === "es" ? "es" : "en", { dateStyle: "long", timeZone }).format(new Date(date));
}

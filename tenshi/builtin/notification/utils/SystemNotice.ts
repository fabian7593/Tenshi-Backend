import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { Language, SUPPORTED_LANGUAGES } from "@TenshiJS/i18n/Languages";
import { formatDate } from "@TenshiJS/i18n/Formats";
import { languageOfPerson } from "@TenshiJS/i18n/PersonLanguage";
import { fillVariables } from "@TenshiJS/i18n/Texts";
import { inAppUrl } from "@TenshiJS/services/EmailServices/EmailLinks";
import { debuggingMessage } from "@TenshiJS/utils/logsUtils";

/*
    The notices the framework itself sends to people (a closing of the organization, a trial that ends, a charge that failed...):
    one notification of the module notification per user, in the language of the user, and the email of the same text.

    The text: the one of Tenshi (tenshi/data/json/i18n/notices.<language>.json, built in every language by the caller with
    inEveryLanguage) until the owner of the SaaS writes theirs for that notice and language (notifications.customized = 1, see
    NoticeTexts.ts). Then theirs goes out, with the variables of the notice: the same values, plus {title}, {details} and {short}, which are
    the whole text of Tenshi for what happened. Each person gets the one of its language (its preference, else users.language, else the
    default one). The channels the user turned off (notification_channels) are respected, per code (but for a notice with "always"). Nothing here ever throws: a notice is
    a courtesy, the thing that caused it is never undone because it failed.
*/

/** The text of a notice in one language. */
export interface NoticeText {
    /** Subject of the email and title of the notification (100 characters at most) */
    subject: string;
    /** The body of the email and of the notification */
    message: string;
    /** The short text the bell shows (the subject when missing) */
    short?: string;
    /** What the owner of the SaaS may use in their own text: { plan: "Pro" } for {plan}. The same names in every language and every time */
    variables?: Readonly<Record<string, string>>;
}

export interface SystemNotice {
    /** The code of the definition (60 characters at most), for example ORGANIZATION_CLOSING_SCHEDULED */
    code: string;
    /** The type of the definition: one of NOTIFICATIONS.TYPES */
    type: "SYSTEM" | "BILLING" | "GENERAL" | "SECURITY";
    /** The text in every language of Tenshi (inEveryLanguage) */
    texts: Readonly<Record<Language, NoticeText>>;
    /** Attached to the notification of each user (any JSON the front end can use) */
    payload?: Record<string, unknown>;
    /** The button of the email, and what the notification in the app opens (action_url and action_text, kept in its payload) */
    button?: { label: Readonly<Record<Language, string>>; url: string };
    /** 3.1.26: false = only in the app, whatever the channels of the person say (it chose no email for what caused it) */
    email?: boolean;
    /** 3.1.27: true = a warning nobody can turn off: whoever stole a session would silence it first. The channels of the person do not count */
    always?: boolean;
    /** 3.1.26: files that go with the email */
    attachments?: Array<{ filename: string; content: Buffer }>;
}

/** A name of a notice: the same for everybody, or what each person reads in its language (the plan). */
export type NoticeName = string | Readonly<Record<Language, string>>;

/** [name] as somebody who reads [language] gets it. */
export const nameIn = (name: NoticeName, language: Language): string => typeof name === "string" ? name : name[language];

/** The codes whose definition exists (the table is read once per process and code). */
const known = new Set<string>();

const clip = (text: string, size: number): string => (text.length > size ? text.slice(0, size - 1) + "…" : text);

/** [build] once per language of Tenshi: the texts (or the label of the button) of a notice. */
export function inEveryLanguage<T>(build: (language: Language) => T): Readonly<Record<Language, T>> {
    return Object.freeze(Object.fromEntries(SUPPORTED_LANGUAGES.map(language => [language, build(language)]))) as Readonly<Record<Language, T>>;
}

/** The payload of the notification of one person: the one of [notice] plus its button in [language], which the bell opens; null when both are missing. */
export function payloadOf(notice: SystemNotice, language: Language): Record<string, unknown> | null {
    if (!notice.button) return notice.payload ?? null;
    return { ...notice.payload, action_url: inAppUrl(notice.button.url), action_text: notice.button.label[language] };
}

/** Every variable a text of the owner may use in [text], with its value: the ones of the notice and the text of Tenshi itself. */
export function noticeVariables(text: NoticeText): Record<string, string> {
    return { ...text.variables, title: text.subject, details: text.message, short: text.short ?? text.subject };
}

/** A version the owner of the SaaS wrote, as the table has it. */
export interface OwnNoticeText {
    subject: string;
    email_message: string;
    notification_message: string;
}

/** What goes out: the text of the owner ([own]) filled with the variables of [text], else [text], the one of Tenshi. */
export function noticeTextOf(text: NoticeText, own: OwnNoticeText | undefined): NoticeText {
    if (own === undefined) return text;
    const variables = noticeVariables(text);
    const short = fillVariables(own.notification_message, variables).trim();
    return { subject: fillVariables(own.subject, variables).trim(), message: fillVariables(own.email_message, variables).trim(), ...(short !== "" ? { short } : {}) };
}

/** The versions of the notice [code] somebody wrote, by language. */
async function ownTextsOf(code: string): Promise<Map<string, OwnNoticeText>> {
    const dataSource = await Database.getInstance();
    const rows: Array<OwnNoticeText & { language: string }> = await dataSource.query(
        "SELECT language, subject, email_message, notification_message FROM notifications WHERE code = ? AND customized = 1 AND is_deleted = 0", [code]);
    return new Map(rows.map(row => [row.language, row]));
}

/**
 * Creates the definition of [notice] when its code has none: a notice of a project that did not declare it (declareSystemNotice). The row has
 * no text, because nothing would use it (a race with another process is not an error).
 */
async function ensureDefinition(notice: SystemNotice): Promise<void> {
    if (known.has(notice.code)) return;
    const dataSource = await Database.getInstance();
    await dataSource.query(
        "INSERT IGNORE INTO notifications (code, type, subject, email_message, another_message, notification_message, required_send_email, " +
        "text_from_email_message_json, email_template, language, is_system, customized) " +
        "SELECT ?, ?, ?, '', '', '', 1, 0, NULL, 'en', 1, 0 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM notifications AS existing WHERE existing.code = ?)",
        [notice.code, notice.type, notice.code, notice.code]);
    known.add(notice.code);
}

/**
 * Sends [notice] to [userIds] (the module notification must be on; otherwise nothing is sent). Answers how many users got
 * the notification in the app. The emails go out too, to the ones who did not turn the email channel of this code off.
 * [only]: in this language whoever reads it (the test of one version).
 */
export async function noticeUsers(userIds: string[], notice: SystemNotice, only: Language | null = null): Promise<number> {
    try {
        if (userIds.length === 0 || !moduleRegistry.isActive("notification")) return 0;
        await ensureDefinition(notice);
        const dataSource = await Database.getInstance();
        const users: Array<{ id: string; email: string; first_name: string | null; last_name: string | null; language: string | null }> =
            await dataSource.query("SELECT id, email, first_name, last_name, language FROM users WHERE id IN (?) AND is_deleted = 0", [[...new Set(userIds)]]);
        const own = await ownTextsOf(notice.code);
        const preferences = new PreferenceService();
        let stored = 0;
        for (const user of users) {
            const language = only ?? languageOfPerson(await preferences.languageOf(user.id), user.language);
            const text = noticeTextOf(notice.texts[language], own.get(language));
            if (notice.always === true || await preferences.allowsChannel(user.id, notice.code, "in_app")) {
                const payload = payloadOf(notice, language);
                await dataSource.query(
                    "INSERT INTO user_notifications (subject, email_message, another_message, notification_message, payload, is_read, is_deleted, created_date, " +
                    "notification, user_send, user_receive) VALUES (?, ?, '', ?, ?, 0, 0, ?, ?, NULL, ?)",
                    [clip(text.subject, 100), clip(text.message, 800), clip(text.short ?? text.subject, 800),
                     payload ? JSON.stringify(payload) : null, new Date(), notice.code, user.id]);
                stored++;
            }
            if (notice.email !== false && (notice.always === true || await preferences.allowsChannel(user.id, notice.code, "email"))) {
                await sendAccountEmail({ email: user.email, language, first_name: user.first_name, last_name: user.last_name }, "notificationEmail", {
                    emailSubject: text.subject, emailContent: text.message,
                    ...(notice.button ? { buttonLabel: notice.button.label[language], buttonUrl: notice.button.url } : {}),
                }, null, notice.attachments);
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

/** A date for a person in its language ("December 4, 2026", "4 de diciembre de 2026", "2026年12月4日"), in the time zone of the billing calendar. */
export function noticeDate(date: Date | string, language: Language, timeZone: string): string {
    return formatDate(date, language, timeZone);
}

import { DataSource } from "typeorm";
import { Notification } from "@TenshiJS/entity/Notification";
import { booleanTinyint } from "@TenshiJS/entity/booleanTinyint";
import { FieldError, fieldError } from "@TenshiJS/errors/FieldErrors";
import { activeLanguages } from "@TenshiJS/i18n/ActiveLanguages";
import { Language, isSupportedLanguage, resolveLanguage } from "@TenshiJS/i18n/Languages";
import { textsOf } from "@TenshiJS/i18n/Texts";
import { emailLink, frontPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import { noticePreviews } from "@TenshiJS/builtin/notification/utils/NoticePreviews";
import { OwnNoticeText, SystemNotice, noticeVariables } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    The text of the system notices in the hands of the owner of the SaaS (2.1r.2), as Shopify does with its notifications: each notice goes
    out with the text of Tenshi until somebody writes theirs, notice by notice and language by language.

      - There is one row of notifications per declared notice and active language (the start adds the ones that are missing). customized says
        which text goes out: 0 = the one of Tenshi (the row shows it, and a better text of a new version arrives by itself), 1 = the one of
        the row. Never a comparison of texts.
      - A text may have the variables of its notice ({plan}, {date}...) and no other: noticeEdit refuses the rest when it is saved.
      - A notice that says different things in different cases (an upgrade now or a downgrade at the end of the period) keeps saying the
        right one: {title}, {details} and {short} are the text of Tenshi for what happened, and its editor starts from them.

    The notices of the framework are declared here, from their samples (NoticePreviews.ts). A module of the project declares its own with
    declareSystemNotice(code, () => theNoticeWithSampleData); one that nobody declared is sent as the code wrote it, and the API says
    editable: false.
*/

/** The notices that say the same in every case, with the prefix of their texts in notices.<language>.json: the editor starts from them. */
const ONE_TEXT: Readonly<Record<string, string>> = Object.freeze({
    PLAN_FIT_PAUSED: "planFit", PLAN_FIT_MEMBER_PAUSED: "memberPaused", CUSTOM_DOMAIN_FAILED: "domainFailed",
    CUSTOM_DOMAIN_RECOVERED: "domainRecovered", ORGANIZATION_CLOSING_SCHEDULED: "closingScheduled", ORGANIZATION_CLOSING_CANCELED: "closingCanceled",
    ORGANIZATION_CLOSED: "closed", ORGANIZATION_SUSPENDED: "suspended", ORGANIZATION_REACTIVATED: "reactivated",
    ORGANIZATION_OWNER_NOW: "ownerNow", ORGANIZATION_OWNER_BEFORE: "ownerBefore", ORGANIZATION_ACCESS_ADDED: "accessAdded",
    ORGANIZATION_ACCESS_PAUSED: "accessPaused", ORGANIZATION_ACCESS_BACK: "accessBack", ORGANIZATION_ACCESS_REMOVED: "accessRemoved",
    SUBSCRIPTION_ENDS_SOON: "endsSoon", SUBSCRIPTION_RENEWS_SOON: "renewsSoon", CREDITS_EXPIRING: "creditsExpiring", AI_CONVERSATION_SHARED: "conversationShared",
});

/** The longest text of each field (the columns of notifications). */
const LIMITS = Object.freeze({ subject: 100, email_message: 800, notification_message: 800 });

/** What the code decides in a notice: an edit that changes one of these would do nothing, so it is refused. */
const FIXED = ["type", "another_message", "required_send_email", "email_template", "action_url", "action_text", "text_from_email_message_json", "is_deleted"] as const;

/** code -> the notice with sample data: the ones the project declared. */
const declared = new Map<string, () => SystemNotice>();
/** "<code>.<language>" -> its variables (the samples never change while the process runs). */
const variables = new Map<string, NoticeVariable[]>();
let ownCodes: ReadonlySet<string> | null = null;

/** The codes of the framework (read once). */
function frameworkCodes(): ReadonlySet<string> {
    return ownCodes ??= new Set(noticePreviews().map(preview => preview.notice.code));
}

/**
 * Lets the owner of the SaaS rewrite the notice [code] of a module of the project: [sample] builds it with sample data, and its
 * NoticeText.variables are the ones a text may have. Call it when the module loads.
 */
export function declareSystemNotice(code: string, sample: () => SystemNotice): void {
    declared.set(code, sample);
}

/** Whether the owner can rewrite the notice [code]. */
export function isDeclaredNotice(code: string | null | undefined): boolean {
    return typeof code === "string" && (declared.has(code) || frameworkCodes().has(code));
}

/** The notice [code] with sample data and the pages of this SaaS in its button (the test of a version); null when nobody declared it. */
export function sampleNotice(code: string): SystemNotice | null {
    const own = declared.get(code);
    if (own) return own();
    if (!frameworkCodes().has(code)) return null;
    const links = { billing: emailLink("billing"), plans: emailLink("plans"), companies: emailLink("companies"), brand: emailLink("brand"),
                    reviewPayment: emailLink("review_payment", "1"), credits: emailLink("credits"), conversation: frontPage("/ai/chat") };
    return noticePreviews(links).find(preview => preview.notice.code === code)?.notice ?? null;
}

/** A variable of a notice: {name} in the text, and what a person would read. */
export interface NoticeVariable {
    name: string;
    example: string;
}

/** The variables a text of the notice [code] may have, with their examples in [language] ([] when nobody declared it). */
export function variablesOfNotice(code: string | null | undefined, language: string | null | undefined): NoticeVariable[] {
    if (!isDeclaredNotice(code)) return [];
    const reads: Language = isSupportedLanguage(language) ? language : "en";
    const id = `${code}.${reads}`;
    const known = variables.get(id);
    if (known) return known;
    const notice = sampleNotice(String(code));
    const list = notice === null ? [] : Object.entries(noticeVariables(notice.texts[reads])).map(([name, example]) => ({ name, example }));
    variables.set(id, list);
    return list;
}

/** The text of Tenshi for the notice [code] in [language], with its variables: what the editor starts from and "restore" goes back to. */
export function originalNoticeText(code: string, language: string): OwnNoticeText {
    const prefix = ONE_TEXT[code];
    if (prefix === undefined) return { subject: "{title}", email_message: "{details}", notification_message: "{short}" };
    const texts = textsOf("notices", isSupportedLanguage(language) ? language : "en");
    return { subject: texts[`${prefix}.subject`] ?? "{title}", email_message: texts[`${prefix}.message`] ?? "{details}", notification_message: texts[`${prefix}.short`] ?? "" };
}

/** A version of the notice [code] as Tenshi ships it. */
export function originalVersion(code: string, language: Language): Notification {
    return Object.assign(new Notification(), {
        code, language, type: sampleNotice(code)?.type ?? "SYSTEM", ...originalNoticeText(code, language), another_message: "", required_send_email: true,
        text_from_email_message_json: false, email_template: null, action_url: null, action_text: null, is_system: true, is_deleted: false, customized: false,
    });
}

/** The first thing between braces in [text] that is not one of [names] (a loose brace too), or null. */
export function unknownVariable(text: string, names: ReadonlyArray<string>): string | null {
    const rest = text.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => names.includes(name) ? "" : match);
    return rest.match(/\{[^{}]*\}|[{}]/)?.[0] ?? null;
}

/** Whether [sent] says the same as [current] for a field of a notice (null and "" are the same nothing). */
function sameValue(sent: unknown, current: unknown): boolean {
    return typeof current === "boolean" ? booleanTinyint.from(sent) === current : String(sent ?? "") === String(current ?? "");
}

/**
 * What the body [sent] changes in the version [current] of a declared notice: its texts and the mark that says they are the ones of the
 * owner, {} when it says what is already there. Every wrong field is in [errors].
 */
export function noticeEdit(current: Notification, sent: Record<string, unknown>): { change: Partial<Notification>; errors: FieldError[] } {
    const errors: FieldError[] = FIXED.filter(field => sent[field] !== undefined && !sameValue(sent[field], current[field]))
        .map(field => fieldError(field, "invalid", { reason: "not_editable" }));
    if (sent.language !== undefined && sent.language !== null && sent.language !== "" && resolveLanguage(sent.language) !== current.language) {
        errors.push(fieldError("language", "invalid", { reason: "not_editable" }));
    }
    const names = variablesOfNotice(current.code, current.language).map(variable => variable.name);
    const texts: OwnNoticeText = { subject: current.subject, email_message: current.email_message, notification_message: current.notification_message };
    for (const field of Object.keys(LIMITS) as Array<keyof OwnNoticeText>) {
        const value = sent[field];
        if (value === undefined) continue;
        const text = typeof value === "string" ? value.trim() : value === null ? "" : null;
        const unknown = text === null ? null : unknownVariable(text, names);
        if (text === null) errors.push(fieldError(field, "invalid"));
        else if (text === "" && field !== "notification_message") errors.push(fieldError(field, "required"));
        else if (text.length > LIMITS[field]) errors.push(fieldError(field, "too_long", { max: LIMITS[field] }));
        else if (unknown !== null) errors.push(fieldError(field, "invalid", { reason: "unknown_variable", variable: unknown, allowed: names.join(", ") }));
        else texts[field] = text;
    }
    const changed = (Object.keys(LIMITS) as Array<keyof OwnNoticeText>).some(field => texts[field] !== current[field]);
    return { change: errors.length === 0 && changed ? { ...texts, customized: true } : {}, errors };
}

/**
 * Adds the versions of the declared notices that are missing (one per active language) and puts the ones that exist up to date with the code:
 * what the code decides in all of them, the text of this version of Tenshi in the ones nobody changed. It runs at every start; a text the
 * owner wrote is never touched. Answers how many rows it added.
 */
export async function seedSystemNotices(dataSource: DataSource): Promise<number> {
    const codes = [...new Set([...frameworkCodes(), ...declared.keys()])];
    const rows: Array<OwnNoticeText & Record<"id" | "required_send_email" | "is_system" | "is_deleted", number> & { code: string; type: string; language: string; customized: number | null }> =
        await dataSource.query("SELECT id, code, type, language, subject, email_message, notification_message, required_send_email, is_system, is_deleted, customized " +
            "FROM notifications WHERE code IN (?)", [codes]);
    const missing: unknown[][] = [];
    for (const code of codes) {
        for (const language of activeLanguages()) {
            const version = originalVersion(code, language);
            const row = rows.find(item => item.code === code && item.language === language);
            if (row === undefined) {
                missing.push([code, version.type, version.subject, version.email_message, "", version.notification_message, 1, 0, language, 1, 0]);
                continue;
            }
            // null: a template somebody made with this code
            if (row.customized === null) continue;
            const text: OwnNoticeText = row.customized === 0 ? version : row;
            const same = row.subject === text.subject && row.email_message === text.email_message && row.notification_message === text.notification_message
                && row.type === version.type && row.required_send_email === 1 && row.is_system === 1 && row.is_deleted === 0;
            if (same) continue;
            await dataSource.query("UPDATE notifications SET type = ?, subject = ?, email_message = ?, notification_message = ?, required_send_email = 1, is_system = 1, is_deleted = 0 " +
                "WHERE id = ? AND customized = ?", [version.type, text.subject, text.email_message, text.notification_message, row.id, row.customized]);
        }
    }
    if (missing.length === 0) return 0;
    const result: any = await dataSource.query(
        "INSERT IGNORE INTO notifications (code, type, subject, email_message, another_message, notification_message, required_send_email, text_from_email_message_json, " +
        "language, is_system, customized) VALUES ?", [missing]);
    return Number(result?.affectedRows ?? 0);
}

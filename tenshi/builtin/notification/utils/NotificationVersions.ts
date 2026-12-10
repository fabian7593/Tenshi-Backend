import { In } from "typeorm";
import { Notification } from "@TenshiJS/entity/Notification";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { Language, resolveLanguage } from "@TenshiJS/i18n/Languages";
import { activeLanguages, defaultLanguage } from "@TenshiJS/i18n/PersonLanguage";

/*
    The versions of a notification template: one row of notifications per code and language. The super admin writes the notification
    in its main language and, if it wants, adds other versions; nothing is translated by itself.

        versionsOf([code])          the versions that are not deleted, the oldest first
        pickVersion(list, language) the one a person gets: its language, else the default language, else the oldest

    What belongs to the notification and not to its texts (SHARED_SETTINGS: the type, whether it sends an email and with which
    template) is the same in every version: a change in one is made in all of them.
*/

/** The fields of a template that are the same in all its versions. */
export const SHARED_SETTINGS = ["type", "required_send_email", "email_template"] as const;

/** The versions of each code of [codes] that are not deleted, the oldest first. */
export async function versionsOf(codes: ReadonlyArray<string | null | undefined>): Promise<Map<string, Notification[]>> {
    const wanted = [...new Set(codes.filter((code): code is string => typeof code === "string" && code !== ""))];
    const versions = new Map<string, Notification[]>();
    if (wanted.length === 0) return versions;
    const rows: Notification[] = (await new GenericRepository(Notification).findAll(true, { where: { code: In(wanted) }, order: { id: "ASC" } })) ?? [];
    for (const row of rows) {
        // The code as it was asked: the database compares it without upper and lower case
        const code = wanted.find(item => item === row.code) ?? wanted.find(item => item.toLowerCase() === row.code.toLowerCase()) ?? row.code;
        versions.set(code, [...(versions.get(code) ?? []), row]);
    }
    return versions;
}

/** The version a person who reads [language] gets: its language, else the default one, else the oldest; null without versions. */
export function pickVersion(versions: ReadonlyArray<Notification> | null | undefined, language: Language): Notification | null {
    if (!versions || versions.length === 0) return null;
    const oldest = [...versions].sort((a, b) => a.id - b.id);
    const inLanguage = (wanted: Language) => oldest.find(version => resolveLanguage(version.language) === wanted);
    return inLanguage(language) ?? inLanguage(defaultLanguage()) ?? oldest[0];
}

/** The language a request writes a version in: the default one when it says none, null when it is not an active language. */
export function versionLanguage(value: unknown): Language | null {
    if (value === undefined || value === null || value === "") return defaultLanguage();
    const language = resolveLanguage(value);
    return language !== null && activeLanguages().includes(language) ? language : null;
}

/**
 * A new version of the template that already has the version [oldest]: the texts of [body], with the code and the SHARED_SETTINGS of
 * the template (they are changed by editing a version, never by adding one), and its button address when the request ([sent]) has none.
 */
export function inheritedSettings(body: Notification, sent: Record<string, unknown>, oldest: Notification): Notification {
    const version: any = Object.assign(new Notification(), body);
    for (const field of ["code", "is_system", ...SHARED_SETTINGS] as const) version[field] = oldest[field];
    if (sent.action_url === undefined) version.action_url = oldest.action_url;
    return version as Notification;
}

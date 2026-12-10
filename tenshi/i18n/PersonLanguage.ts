import { EntityManager } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { PreferenceRepository } from "tenshi/preferences/PreferenceRepository";
import { PreferenceService } from "tenshi/preferences/PreferenceService";
import { Language, resolveLanguage } from "tenshi/i18n/Languages";
import { languageOfPerson } from "tenshi/i18n/ActiveLanguages";

/*
    The language each person gets its emails, receipts and notices in. The language belongs to the person, not to its country: the
    browser sends it when the account is created and the person changes it in Preferences.

        languageOfUser(userId)                what every send uses: the preference of the user, else users.language, else the default
        languageOfPerson(preference, account) the same rule when both values are already at hand
        requestLanguage(header)               the language of a request (Accept-Language), for the texts of the permissions

    Only an active language (PREFERENCES.LANGUAGES) is ever used: a preference or an account in a language that was turned off goes
    to the default one (SERVER.DEFAULT_LANGUAGE). Saving the preference also updates users.language (PreferenceService), so both
    always agree; the module preferences off reads users.language alone. The rules that need no database are in ActiveLanguages.ts
    (what the start of the server loads imports them from there) and are answered here too.
*/
export { activeLanguages, defaultLanguage, languageOfPerson, pickLanguage, requestLanguage } from "tenshi/i18n/ActiveLanguages";

/**
 * The language of the user [userId] (the default one when the user does not exist). Inside a transaction give its [manager], so the
 * reads do not take a second connection of the pool.
 */
export async function languageOfUser(userId: string, manager?: EntityManager): Promise<Language> {
    const target = manager ?? (await Database.getInstance()).manager;
    const preference = moduleRegistry.isActive("preferences")
        ? await new PreferenceService(new PreferenceRepository().withManager(target)).languageOf(userId) : null;
    const rows: Array<{ language: string | null }> = await target.query("SELECT language FROM users WHERE id = ? LIMIT 1", [userId]);
    return languageOfPerson(preference, rows[0]?.language ?? null);
}

/**
 * After users.language changed outside the preferences (the profile, an admin who edits the user): a stored preference takes the
 * same [language], so the account keeps one language. Without a stored preference users.language is already the one that counts.
 */
export async function syncLanguagePreference(userId: string, language: string | null | undefined): Promise<void> {
    const resolved = resolveLanguage(language);
    if (resolved === null || !moduleRegistry.isActive("preferences")) return;
    await new PreferenceRepository().replaceStored(userId, "language", resolved);
}

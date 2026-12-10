import ConfigManager from "tenshi/config/ConfigManager";
import { Language, isSupportedLanguage, languagesOfHeader, resolveLanguage } from "tenshi/i18n/Languages";

/*
    The languages this SaaS works in, from the configuration alone (no database, so the module registry and the checks of the start
    can use it): PREFERENCES.LANGUAGES and SERVER.DEFAULT_LANGUAGE.

        activeLanguages()                     the languages that are on, the default one first
        pickLanguage(...candidates)           the first candidate that is on, else the default one
        languageOfPerson(preference, account) the language of a person when both values are already at hand
        requestLanguage(header)               the language of a request (Accept-Language), for the texts of the permissions

    The language of a person from its id is in PersonLanguage.ts (languageOfUser).
*/

/** SERVER.DEFAULT_LANGUAGE when Tenshi has texts for it, else English. */
export function defaultLanguage(): Language {
    const configured = ConfigManager.getInstance().getConfig().SERVER?.DEFAULT_LANGUAGE;
    return isSupportedLanguage(configured) ? configured : resolveLanguage(configured) ?? "en";
}

/** The languages of the configuration Tenshi has texts for, the default first when it is one of them. */
export function activeLanguages(): Language[] {
    const listed = (ConfigManager.getInstance().getConfig().PREFERENCES?.LANGUAGES ?? []).filter(isSupportedLanguage);
    const unique = [...new Set(listed)];
    const fallback = defaultLanguage();
    if (unique.length === 0) return [fallback];
    return unique.includes(fallback) ? [fallback, ...unique.filter(language => language !== fallback)] : unique;
}

/** The first of [candidates] that is an active language, else the default language. */
export function pickLanguage(...candidates: unknown[]): Language {
    const active = activeLanguages();
    for (const candidate of candidates) {
        const language = resolveLanguage(candidate);
        if (language !== null && active.includes(language)) return language;
    }
    return defaultLanguage();
}

/** The language of a person from its [preference] (or null) and the language of its [account] (users.language). */
export function languageOfPerson(preference: string | null | undefined, account: string | null | undefined): Language {
    return pickLanguage(preference, account);
}

/** The language of a request from its Accept-Language header (the first active language it asks for, else the default one). */
export function requestLanguage(header: unknown): Language {
    return pickLanguage(...languagesOfHeader(header));
}

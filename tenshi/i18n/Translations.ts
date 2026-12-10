import { Language, isSupportedLanguage } from "tenshi/i18n/Languages";
import { activeLanguages } from "tenshi/i18n/ActiveLanguages";
import { FieldError, fieldError } from "tenshi/errors/FieldErrors";

/*
    The texts a SaaS writes and its customers read (the plans, the packs of credits, the actions that cost credits), in each language:
    the rule of Shopify and Stripe, one optional version per language and the original when there is none.

        row.name, row.description    the original: what the owner of the SaaS wrote first, in any language
        row.translations             { "es": { "name": "Equipo", "description": "Para empresas que crecen" }, "ja": { "name": "チーム" } }

        textIn(row, "es")            { name, description } in Spanish; a text without a Spanish version is the original one
        translationsChange(...)      checks what a form sends (400 per field)
        translationsAfter(old, new)  applies it: only what was sent changes, "" removes one text, null removes the language

    Nobody is ever answered in a third language, and a machine never writes a translation. A language that is turned off
    (PREFERENCES.LANGUAGES) is neither shown nor edited; what was written stays and works again when it is on.

    The texts Tenshi itself writes (notices, receipts, roles) are in tenshi/data/json/i18n (Texts.ts).
*/

/** The texts of a row that can have a version per language. */
export type TranslatedField = "name" | "description";

/** language -> its texts. Only what was translated is there. */
export type Translations = Partial<Record<Language, Partial<Record<TranslatedField, string>>>>;

/** What a form sends: null in a language removes it, "" or null in a text removes that text, null for everything removes them all. */
export type TranslationsChange = Partial<Record<Language, Partial<Record<TranslatedField, string | null>> | null>> | null;

const FIELDS: ReadonlyArray<TranslatedField> = ["name", "description"];

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The column translations of a row as an object: a driver answers JSON as a text or already parsed, and a broken value is {}. */
export function parseTranslations(value: unknown): Translations {
    let source = value;
    if (typeof value === "string") {
        try { source = JSON.parse(value); } catch { return {}; }
    }
    if (!isObject(source)) return {};
    const result: Translations = {};
    for (const [language, texts] of Object.entries(source)) {
        if (!isSupportedLanguage(language) || !isObject(texts)) continue;
        const clean: Partial<Record<TranslatedField, string>> = {};
        for (const field of FIELDS) {
            const text = texts[field];
            if (typeof text === "string" && text !== "") clean[field] = text;
        }
        if (Object.keys(clean).length > 0) result[language] = clean;
    }
    return result;
}

/** What the column stores: null when nothing is translated. */
export function storedTranslations(translations: Translations): Translations | null {
    return Object.keys(translations).length > 0 ? translations : null;
}

/** The name and the description of [row] in [language] (null: the original), each one on its own. */
export function textIn(row: { name: string; description?: string | null; translations?: unknown }, language: Language | null): { name: string; description: string | null } {
    const texts = language !== null && activeLanguages().includes(language) ? parseTranslations(row.translations)[language] : undefined;
    return { name: texts?.name ?? row.name, description: texts?.description ?? row.description ?? null };
}

/** The translations of [row] an editor sees: the ones of the languages that are on, in their order ({} without any). */
export function editableTranslations(row: { translations?: unknown }): Translations {
    const all = parseTranslations(row.translations);
    return Object.fromEntries(activeLanguages().filter(language => all[language] !== undefined).map(language => [language, all[language]]));
}

/**
 * Checks the translations of a body: [limits] says which texts the row has and how long each one may be. Every mistake is in [errors], with
 * the path of its field ("translations.es.name"). undefined: the body does not send them.
 */
export function translationsChange(value: unknown, limits: Partial<Record<TranslatedField, number>>): { change: TranslationsChange | undefined; errors: FieldError[] } {
    if (value === undefined || value === null) return { change: value, errors: [] };
    if (!isObject(value)) return { change: undefined, errors: [fieldError("translations", "invalid")] };
    const active = activeLanguages();
    const errors: FieldError[] = [];
    const change: NonNullable<TranslationsChange> = {};
    for (const [key, texts] of Object.entries(value)) {
        const path = `translations.${key.slice(0, 40)}`;
        const language = active.find(item => item === key);
        if (language === undefined) {
            errors.push(fieldError(path, "invalid", { reason: "language", allowed: active.join(", ") }));
        } else if (texts === null) {
            change[language] = null;
        } else if (!isObject(texts)) {
            errors.push(fieldError(path, "invalid"));
        } else {
            change[language] = textsChange(texts, limits, path, errors);
        }
    }
    return errors.length > 0 ? { change: undefined, errors } : { change, errors };
}

/** What a 400 of translationsChange says to a developer. */
export function translationsMessage(limits: Partial<Record<TranslatedField, number>>): string {
    return `translations must be an object by language (${activeLanguages().join(", ")}) with ` +
        `${Object.entries(limits).map(([field, max]) => `${field} (at most ${max} characters)`).join(" and ")}; an empty text removes that translation`;
}

function textsChange(texts: Record<string, unknown>, limits: Partial<Record<TranslatedField, number>>, path: string, errors: FieldError[]): Partial<Record<TranslatedField, string | null>> {
    const result: Partial<Record<TranslatedField, string | null>> = {};
    for (const [key, text] of Object.entries(texts)) {
        const field = FIELDS.find(item => item === key && limits[item] !== undefined);
        const where = `${path}.${key.slice(0, 40)}`;
        if (field === undefined) {
            errors.push(fieldError(where, "invalid", { reason: "unknown_field", allowed: Object.keys(limits).join(", ") }));
        } else if (text !== null && typeof text !== "string") {
            errors.push(fieldError(where, "invalid"));
        } else if (text !== null && text.trim().length > (limits[field] as number)) {
            errors.push(fieldError(where, "too_long", { max: limits[field] as number }));
        } else {
            result[field] = text?.trim() || null;
        }
    }
    return result;
}

/** What the column stores after [change] (undefined: nothing was sent), [current] being what it has now. */
export function translationsAfter(current: unknown, change: TranslationsChange | undefined): Translations | null {
    const before = parseTranslations(current);
    return storedTranslations(change === undefined ? before : mergeTranslations(before, change));
}

/** [current] after [change]: what was not sent stays, also the languages that are off. */
export function mergeTranslations(current: Translations, change: TranslationsChange): Translations {
    if (change === null) return {};
    const result: Translations = { ...current };
    for (const [language, texts] of Object.entries(change) as Array<[Language, NonNullable<TranslationsChange>[Language]]>) {
        const merged = texts === null ? {} : { ...result[language], ...texts };
        const kept = Object.fromEntries(Object.entries(merged).filter(([, text]) => text !== null && text !== undefined));
        if (Object.keys(kept).length > 0) result[language] = kept;
        else delete result[language];
    }
    return result;
}

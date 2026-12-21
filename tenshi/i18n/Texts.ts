import fs from "fs";
import path from "path";
import ConfigManager from "tenshi/config/ConfigManager";
import { Language, SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";

/*
    The texts Tenshi writes for people, one JSON file per area and language: tenshi/data/json/i18n/<area>.<language>.json, next to
    the texts of the emails (emailMessages). A file is a flat object { "key": "text" }; a variable is written {name}.

        translate("ja", "notices", "trialEnding.subject", { date })   the text of a key in a language, with its variables
        textsFor("notices")                                          the same, bound to one area: say(language, key, variables)

    One loader with a cache (each file is read once per process). A key a language does not have is taken from the default language
    (SERVER.DEFAULT_LANGUAGE) and else from English, and the log says it once; a key is never shown raw (a key no file has is an
    empty text, also said once in the log). test/unit/I18nTexts.test.ts fails when the files of a language do not have the same keys
    and the same variables as English, or when a text is empty.
*/

/**
 * The areas of texts: the notices of the system, the receipts, the page of unsubscribe, the permissions and the roles Tenshi ships,
 * (3.1.21) what the AI answers by itself (a refusal, the message for out of bounds), and what a plan can include (plans).
 */
export const TEXT_AREAS = ["notices", "receipts", "unsubscribe", "permissions", "roles", "ai", "reports", "webhooks", "plans", "checkout"] as const;
export type TextArea = typeof TEXT_AREAS[number];

/** The values of the variables of a text. */
export type TextVariables = Record<string, string | number>;

/** The folder of the files (tenshi/data/json/i18n; the build copies it with the same path). */
export const I18N_DIRECTORY = path.join(__dirname, "..", "data", "json", "i18n");

let directory = I18N_DIRECTORY;
const cache = new Map<string, Readonly<Record<string, string>>>();
const warned = new Set<string>();

/** Tests only: read the files of another folder (null: back to the one of Tenshi). The cache is emptied. */
export function setTextsDirectoryForTests(folder: string | null): void {
    directory = folder ?? I18N_DIRECTORY;
    cache.clear();
    warned.clear();
}

/** The texts of [area] in [language] ({} when the file is missing or broken: the fallback of translate covers it). */
export function textsOf(area: TextArea, language: Language): Readonly<Record<string, string>> {
    const id = `${area}.${language}`;
    const cached = cache.get(id);
    if (cached) return cached;
    let texts: Record<string, string> = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(directory, `${id}.json`), "utf8"));
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) texts = parsed;
    } catch {
        warnOnce(`file:${id}`, `The texts file ${id}.json cannot be read: its texts come from the default language`);
    }
    const frozen = Object.freeze({ ...texts });
    cache.set(id, frozen);
    return frozen;
}

function warnOnce(id: string, message: string): void {
    if (warned.has(id)) return;
    warned.add(id);
    console.warn(`i18n: ${message}.`);
}

/** {name} -> the value of the variable (a variable that is not given is an empty text). */
export function fillVariables(text: string, variables: TextVariables = {}): string {
    return text.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name: string) => variables[name] === undefined ? "" : String(variables[name]));
}

/** The default language of the server when it is supported, else English. */
function fallbackLanguage(): Language {
    const configured = ConfigManager.getInstance().getConfig().SERVER?.DEFAULT_LANGUAGE;
    return isSupportedLanguage(configured) ? configured : "en";
}

/** The text of [key] of [area] in [language], with its [variables] (see the top for the fallback). */
export function translate(language: Language, area: TextArea, key: string, variables: TextVariables = {}): string {
    const own = textsOf(area, language)[key];
    if (typeof own === "string" && own !== "") return fillVariables(own, variables);
    for (const other of [fallbackLanguage(), "en" as const]) {
        if (other === language) continue;
        const text = textsOf(area, other)[key];
        if (typeof text === "string" && text !== "") {
            warnOnce(`${area}.${language}.${key}`, `${area}.${language}.json has no text "${key}": the one of ${other} is used`);
            return fillVariables(text, variables);
        }
    }
    warnOnce(`${area}.*.${key}`, `no file of ${area} has the text "${key}"`);
    return "";
}

/** Whether [area] has a text [key] in English (the reference language of the files). */
export function hasText(area: TextArea, key: string): boolean {
    const text = textsOf(area, "en")[key];
    return typeof text === "string" && text !== "";
}

/** translate bound to one area: const say = textsFor("notices"); say("ja", "trialEnding.subject", { date }). */
export function textsFor(area: TextArea): (language: Language, key: string, variables?: TextVariables) => string {
    return (language, key, variables = {}) => translate(language, area, key, variables);
}

/** The languages that have a file of [area] in the folder (for the checks and the tests). */
export function languagesWithFiles(area: TextArea): Language[] {
    return SUPPORTED_LANGUAGES.filter(language => fs.existsSync(path.join(directory, `${area}.${language}.json`)));
}

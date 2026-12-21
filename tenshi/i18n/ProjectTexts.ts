/*
    A text the project writes itself (the name of an importer, of a feature flag): one text for everybody, or one for each
    language ({ "en": "Customers", "es": "Clientes" }). Nothing here reads the configuration or the database.
*/

export type ProjectText = string | Partial<Record<string, string>>;

/** [text] in [language]: the one of the language, of its family ("es" for "es-CR"), English, any other, else [fallback]. */
export function projectText(text: ProjectText | undefined | null, language: string, fallback: string): string {
    if (typeof text === "string") return text;
    if (text === undefined || text === null) return fallback;
    return text[language] ?? text[language.split("-")[0]] ?? text.en ?? Object.values(text).find(value => typeof value === "string") ?? fallback;
}

/** What the configuration has as a text of the project: a text, or an object of texts; anything else is none. */
export function readProjectText(value: unknown): ProjectText {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return typeof value === "string" ? value : "";
    const texts = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "");
    return texts.length === 0 ? "" : Object.fromEntries(texts);
}

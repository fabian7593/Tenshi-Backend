import { checkTexts, PlanOptionTexts } from "tenshi/billing/PlanOptionDefinition";
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";
import type { Translations } from "tenshi/i18n/Translations";

/*
    A list of options a module needs, with its name for people and the options it starts with:

        defineModule({
            name: "pets",
            udcLists: [{
                type: "PET_KIND",
                texts: { en: { name: "Kinds of pet" }, es: { name: "Tipos de mascota" } },
                items: [{ name: "Dog", translations: { es: { name: "Perro" } } }, { name: "Cat", translations: { es: { name: "Gato" } } }],
            }],
        });

    The entity connects a field to it (static choices = { kind: udcList("PET_KIND") }, tenshi/entity/FieldValues.ts) and whoever
    runs the SaaS edits it on the screen of the lists. The options are written once, the first time the list is empty: what a
    person removes never comes back. This file has no imports of the database: defineModule checks the declarations with it.
*/

export interface UdcListItem {
    /** The name people read, in the default language of the SaaS or in English (at most 100 characters) */
    name: string;
    /** What the rows keep; without it, one made from the type and the name ("PET_KIND_DOG"). It never changes */
    code?: string;
    /** The name in other languages */
    translations?: Translations;
}

export interface UdcListDeclaration {
    /** Letters, digits or "_" ("PET_KIND") */
    type: string;
    /** Its name and what it is for, by language, English at least */
    texts?: PlanOptionTexts;
    items?: UdcListItem[];
}

/** A UDC type: letters, digits and "_" (they are upper case by convention). */
export const UDC_TYPE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;
export const UDC_NAME_MAX = 100;

/** Checks the lists a module declares (a mistake stops the start with its name). */
export function checkUdcLists(lists: UdcListDeclaration[] | undefined, moduleName: string): UdcListDeclaration[] {
    if (lists === undefined) return [];
    if (!Array.isArray(lists)) throw new Error(`The module "${moduleName}": udcLists must be a list`);
    const seen = new Set<string>();
    for (const list of lists) {
        const type = String(list?.type ?? "").slice(0, 100);
        const label = `The module "${moduleName}", udcLists "${type}"`;
        if (!UDC_TYPE_NAME.test(type)) throw new Error(`${label}: the UDC type must be letters, digits or "_"`);
        if (seen.has(type)) throw new Error(`${label}: it is declared twice`);
        seen.add(type);
        checkTexts(list.texts, label);
        for (const item of list.items ?? []) checkItem(item, label);
    }
    return [...lists];
}

function checkItem(item: UdcListItem, label: string): void {
    const names = [item?.name, ...Object.values(item?.translations ?? {}).map(texts => texts?.name ?? "x")];
    if (names.some(name => typeof name !== "string" || name.trim() === "" || name.length > UDC_NAME_MAX)) {
        throw new Error(`${label}: every item needs a name of at most ${UDC_NAME_MAX} characters, also in its translations`);
    }
    const language = Object.keys(item.translations ?? {}).find(key => !isSupportedLanguage(key));
    if (language !== undefined) throw new Error(`${label}: "${language}" is not a language Tenshi has (${SUPPORTED_LANGUAGES.join(", ")})`);
}

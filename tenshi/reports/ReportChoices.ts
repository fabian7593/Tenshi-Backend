import type { DatasetChoice, ReportPerson } from "tenshi/reports/DatasetDefinition";
import { planCatalog } from "tenshi/billing/Plans";
import { textIn } from "tenshi/i18n/Translations";
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from "tenshi/i18n/Languages";

/*
    The choices of the columns that keep a code with a name people know (a plan, a country, a language): the reports write
    "Costa Rica" and not "CR", and the condition of a report is picked from a list, never typed.
*/

/** Every plan by its name, also the ones no longer sold (somebody may have had them). */
export async function planChoices(person: ReportPerson): Promise<DatasetChoice[]> {
    return (await planCatalog()).plans.map(plan => ({ value: plan.code, label: textIn(plan, person.language).name }));
}

/** The languages of the app, each one by its own name, as a language picker shows it. */
export function languageChoices(): Promise<DatasetChoice[]> {
    return Promise.resolve(SUPPORTED_LANGUAGES.map(code => ({ value: code, label: LANGUAGE_NAMES[code] })));
}

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
/** Codes that are not a country of ISO 3166-1: groups of them (EU), an unknown one (ZZ), and islands that belong to another code */
const NOT_COUNTRIES = new Set(["EU", "EZ", "QO", "UN", "ZZ", "AC", "CP", "CQ", "DG", "EA", "IC", "TA"]);
const countries = new Map<string, DatasetChoice[]>();

/** Every country (ISO 3166-1) by its name in the language of the person, in its alphabetical order. */
export function countryChoices(person: ReportPerson): Promise<DatasetChoice[]> {
    let list = countries.get(person.language);
    if (list === undefined) {
        const names = new Intl.DisplayNames([person.language], { type: "region", fallback: "none" });
        list = LETTERS.flatMap(first => LETTERS.map(second => first + second))
            // X? are for private use (only Kosovo is known), and an old code (SU) is written today as another one
            .filter(code => !NOT_COUNTRIES.has(code) && (!code.startsWith("X") || code === "XK") && Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`)
            .flatMap(code => {
                const label = names.of(code);
                return label === undefined ? [] : [{ value: code, label }];
            })
            .sort((a, b) => a.label.localeCompare(b.label, person.language));
        countries.set(person.language, list);
    }
    return Promise.resolve(list);
}

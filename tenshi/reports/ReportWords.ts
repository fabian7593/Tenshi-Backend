import { Language } from "tenshi/i18n/Languages";
import { formatMoney, formatNumber, localeOf } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";
import { ReportColumn, ReportResult, ReportValue } from "tenshi/reports/ReportRunner";

/*
    3.1.25: an answer of the reports in the words of a person: the titles of its columns, its values and its days. For the
    files (PDF, PowerPoint, Excel) and for what a model reads; the web writes its own.
*/

const say = textsFor("reports");

/** "How many", "Credits", "Credits (average)"... */
export function columnTitle(column: ReportColumn, language: Language): string {
    if (column.role === "currency") return say(language, "words.currency");
    if (column.operation === null) return column.label ?? column.key;
    return say(language, `words.${column.operation}`, { field: column.label ?? "" });
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day or a month as they are written: "Dec 15, 2026", "Dec 2026". */
function dayText(value: string, language: Language): string {
    if (/^\d{4}$/.test(value)) return value;
    const month = /^\d{4}-\d{2}$/.test(value);
    return new Intl.DateTimeFormat(localeOf(language), { timeZone: "UTC", year: "numeric", month: "short", ...(month ? {} : { day: "numeric" }) })
        .format(new Date(`${value}${month ? "-01" : ""}T00:00:00Z`));
}

/** The value of [row] in the column [index] as a person reads it. [display] "code": the currency without its sign (the PDF has no ₡). */
export function valueText(result: Pick<ReportResult, "columns" | "zone">, row: ReportValue[], index: number, language: Language, display: "symbol" | "code" = "symbol"): string {
    const column = result.columns[index];
    const value = row[index];
    if (value === null || value === "") return column.role === "measure" ? "—" : say(language, "words.none");
    if (typeof value === "boolean") return say(language, value ? "words.yes" : "words.no");
    if (column.type === "money") {
        const at = result.columns.findIndex(item => item.role === "currency");
        return formatMoney(Number(value), String(row[at] ?? "USD"), language, display);
    }
    if (typeof value === "number") return formatNumber(Math.round(value * 100) / 100, language);
    if (column.type === "date") {
        if (column.grain !== null || DAY.test(value)) return dayText(value, language);
        return new Intl.DateTimeFormat(localeOf(language), { dateStyle: "medium", timeStyle: "short", timeZone: result.zone }).format(new Date(value));
    }
    return value;
}

/** The days of the answer: "Dec 1, 2026 – Dec 15, 2026", "Until Dec 15, 2026" or "Everything". */
export function rangeText(range: ReportResult["range"], language: Language): string {
    if (range.from === null && range.to === null) return say(language, "words.all_time");
    if (range.from === null) return say(language, "words.until", { day: dayText(range.to as string, language) });
    if (range.to === null) return say(language, "words.since", { day: dayText(range.from, language) });
    return range.from === range.to ? dayText(range.from, language) : `${dayText(range.from, language)} – ${dayText(range.to, language)}`;
}

/** The title of an answer: the one of its query, or what it measures ("Credits, by Person"). */
export function resultTitle(result: ReportResult, language: Language): string {
    if (result.query.title !== "") return result.query.title;
    const what = result.columns.filter(column => column.role === "measure").map(column => (column.operation === "count" ? result.dataset.label : columnTitle(column, language)));
    const by = result.columns.filter(column => column.role === "group").map(column => column.label ?? column.key);
    if (what.length === 0) return result.dataset.label;
    return by.length === 0 ? what.join(", ") : say(language, "words.by", { what: what.join(", "), by: by.join(", ") });
}

/** The most rows of an answer a model reads: it answers with them in words, and the chart has all of them. */
export const MODEL_ROWS = 40;

/** [result] as a model reads it: each row with the names of its columns and its values already written. */
export function answerForModel(result: ReportResult, language: Language): Record<string, unknown> {
    const titles = result.columns.map(column => columnTitle(column, language));
    const shown = result.columns.map((_column, index) => index).filter(index => result.columns[index].role !== "currency");
    const rows = result.rows.slice(0, MODEL_ROWS).map(row => Object.fromEntries(shown.map(index => [titles[index], valueText(result, row, index, language)])));
    const notes = [
        result.rows.length === 0 ? "There is nothing in this period with these filters." : null,
        result.rows.length > MODEL_ROWS || result.truncated ? `These are the first ${rows.length} rows; the person sees the rest in the chart.` : null,
        result.reach === "own" ? "Only what this person did: they may not see the others." : null,
    ].filter(Boolean);
    return {
        title: resultTitle(result, language), about: result.dataset.label, period: rangeText(result.range, language), rows,
        ...(result.previous === null ? {} : { period_before: result.previous.map(row => Object.fromEntries(shown.map(index => [titles[index], valueText(result, row, index, language)]))) }),
        ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
        shown_as: "The person sees this answer drawn as a chart or a table under your words: say the main point, do not repeat every row.",
    };
}

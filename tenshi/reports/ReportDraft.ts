import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import type { DatasetView } from "tenshi/reports/Datasets";
import { ReportGrain, ReportPeriod, RollingUnit, periodOf, rollingOf } from "tenshi/reports/ReportPeriods";
import { ReportQuery, readReportQuery, reportQuerySchema } from "tenshi/reports/ReportQuery";

/**
 * What a model writes for a question in words (the prompt ai.report.query): the query, and first whether the data can answer at all:
 * without a way out a model always asks something. [periods]: the ones this question may need besides the list.
 */
export function draftSchema(datasets: DatasetView[], periods: readonly ReportPeriod[] = []): JsonSchema {
    const query = reportQuerySchema(datasets, periods);
    return {
        ...query,
        // In the order it is written: first what the person wants, in words, then the names that say it
        properties: {
            wants: { type: "string", maxLength: 400, description: "What the person wants to see, in one short sentence" },
            answerable: { type: "boolean", description: "false when the data above does not have what the question asks" },
            ...query.properties,
        },
        // The two days too, null when there are none: a small model that may leave them out always does
        required: ["wants", "answerable", ...(query.required ?? []), "from", "to", "limit", "chart", "title"],
    };
}

/** The periods that are one single day, week, month or year: grouping them by that same step gives one result. */
const ONE_STEP: Partial<Record<ReportPeriod, ReportGrain>> = {
    today: "day", yesterday: "day", this_week: "week", last_week: "week", this_month: "month", last_month: "month", this_year: "year", last_year: "year",
};

/** The step that gives one single result over [period], or undefined. */
function oneStep(period: unknown): ReportGrain | undefined {
    const rolling = rollingOf(String(period ?? ""));
    return rolling === null ? ONE_STEP[period as ReportPeriod] : rolling.count === 1 ? rolling.unit.slice(0, -1) as ReportGrain : undefined;
}

const textsOf = (raw: unknown): string[] => (Array.isArray(raw) ? raw : []).filter((item): item is string => typeof item === "string");

/**
 * A query written by a model, with the slips of a small one put right before it is read: they say what was meant, and asking
 * again costs the person seconds and credits. What is left is checked as any other query (readReportQuery).
 *  - "date:month" when the date of this data has another name: the date of the dataset.
 *  - Fields to show next to a count: what it is counted by; with a date or with three or more, a list of rows.
 *  - One state, role or kind alone as the field to show: how many there are of each one, not the same word repeated.
 *  - "this month" by month: one number, not a line of one point.
 */
export function readWrittenQuery(raw: unknown, datasets: DatasetView[], maxRows: number): ReportQuery {
    const source = { ...(raw as Record<string, unknown>) };
    const dataset = datasets.find(item => item.name === String(source.dataset ?? "").trim().toLowerCase());
    if (dataset === undefined) return readReportQuery(raw, datasets, maxRows);

    const typeOf = (name: string) => dataset.fields.find(field => field.name === name.split(":")[0])?.type;
    let groups = textsOf(source.groups).map(item => (item.startsWith("date:") && typeOf("date") === undefined ? `${dataset.date}${item.slice(4)}` : item));
    let measures = textsOf(source.measures);
    const measured = new Set(measures.map(item => item.split(":")[1]));
    // The field that is added up next to the ones it is added by is not one more to show
    const columns = textsOf(source.columns).filter(item => !measured.has(item));

    if (columns.length > 0 && groups.length === 0) {
        const compares = columns.length <= 2 && columns.every(name => ["text", "choice", "boolean"].includes(typeOf(name) ?? ""));
        if (measures.length > 0 && compares) groups = columns;
        else if (measures.length === 1 && measures[0] === "count") measures = [];
        else if (measures.length === 0 && columns.length === 1 && typeOf(columns[0]) === "choice") [measures, groups] = [["count"], columns];
    }
    const step = oneStep(source.period);
    if (step !== undefined) groups = groups.filter(item => !item.endsWith(`:${step}`));
    return readReportQuery({ ...source, measures: measures.length === 0 && columns.length === 0 ? ["count"] : measures, groups, columns }, datasets, maxRows);
}

/** The words of a text, without accents nor capitals (one letter alone says nothing). */
const wordsOf = (text: string): string[] =>
    (text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => word.length >= 2);

/**
 * Two forms of one word ("fallaron" and "fallido", "errors" and "error"): they begin the same for more than half of the short
 * one. A short word is only itself: the "not" of "Not paid yet" must be in the question.
 */
function sameWord(one: string, other: string): boolean {
    if (one === other) return true;
    const short = Math.min(one.length, other.length);
    let same = 0;
    while (same < short && one[same] === other[same]) same++;
    return same >= Math.max(4, Math.ceil(short * 0.55));
}

/** The languages written without spaces between the words: there the whole label is looked for. */
const WITHOUT_SPACES = /[\u3040-\u30ff\u3400-\u9fff]/;

/** Whether [question] names a text of the data: every word of it, in any of its forms. */
function namesIn(question: string): (text: string) => boolean {
    const asked = wordsOf(question);
    return text => {
        if (WITHOUT_SPACES.test(text)) return question.includes(text);
        const words = wordsOf(text.replace(/_/g, " "));
        return words.length > 0 && words.every(word => asked.some(item => sameWord(item, word)));
    };
}

/**
 * The values of the data that [question] names, such as "status:failed" for "how many payments failed?". A small model writes
 * the question well in words and then forgets the filter: told the value, it uses it.
 */
export function valuesNamed(question: string, datasets: DatasetView[]): string[] {
    const names = namesIn(question);
    return datasets.flatMap(dataset => {
        // "payments by plan" names the field Plan, not the value "A plan" of another one
        const isField = (text: string) => dataset.fields.some(field => wordsOf(text).join(" ") === wordsOf(field.label).join(" "));
        return dataset.fields.flatMap(field => (field.choices ?? [])
            // A code of two letters (a country, a language) is a word of the question: "¿cuál es…?" does not ask about Spain
            .filter(choice => (choice.value.length > 2 && names(choice.value)) || (names(choice.label) && !isField(choice.label)))
            .map(choice => `${dataset.name} has "${field.name}:${choice.value}" (${choice.label})`));
    }).slice(0, 12);
}

/** Numbers as they are said, without accents: from two, since "the last month" is already in the list. */
const NUMBERS: Record<string, number> = {
    two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, thirty: 30, sixty: 60, ninety: 90,
    dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, treinta: 30, sesenta: 60, noventa: 90,
    dois: 2, duas: 2, quatro: 4, sete: 7, oito: 8, nove: 9, dez: 10, doze: 12, trinta: 30, sessenta: 60,
    二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
const UNITS: readonly (readonly [RollingUnit, RegExp])[] = [
    ["days", /^(?:days?|dias?|日間|天)$/], ["weeks", /^(?:weeks?|semanas?|週間?|周|个?星期)$/],
    ["months", /^(?:months?|mes|meses|[かヶヵカケ]月間?|个月)$/], ["years", /^(?:years?|anos?|年間?)$/],
];
/** "45 days", "los 3 últimos meses", "90-day": a number and its unit, with one word between them at most. */
const SPOKEN = /(?<![\p{L}\p{N}])(\d{1,3}|\p{L}+)(?=(?:[\s-]+(?:last|past|ultim[oa]s|pasad[oa]s))?[\s-]+(\p{L}+)(?!\p{L}))/gu;
/** The same without spaces: "過去3か月", "最近45天". A year written with its four figures is not a count. */
const WRITTEN_TOGETHER = /(?<!\d)(\d{1,3}|[二两三四五六七八九十])\s*(日間|天|週間?|周|个?星期|[かヶヵカケ]月間?|个月|年間?)/gu;

/** The periods [question] says with a number: "the last 45 days" is "last_45_days". The model is told the name, it never does the dates. */
export function periodsNamed(question: string): ReportPeriod[] {
    const together = question.normalize("NFKC").toLowerCase();
    const spoken = together.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const found = [...spoken.matchAll(SPOKEN), ...together.matchAll(WRITTEN_TOGETHER)].flatMap(([, number, word]) => {
        const count = NUMBERS[number] ?? Number(number);
        const unit = UNITS.find(([, words]) => words.test(word))?.[0];
        const period = unit === undefined || !(count > 1) ? null : periodOf(`last_${count}_${unit}`);
        return period === null ? [] : [period];
    });
    return [...new Set(found)].slice(0, 4);
}

/** What a model writes as the period when the question says none (the prompt ai.report.query). */
const UNSAID: readonly ReportPeriod[] = ["all", "last_12_months", "last_30_days"];

/**
 * [written] with the days of the question: "since December 1" with its day well written and the period of every day is one slip
 * of a small model. Only when the question has a number that is not "the last 30 days": a period that moves is never frozen.
 */
export function withDaysAsked(written: Record<string, unknown>, question: string): Record<string, unknown> {
    const days = [written.from, written.to].some(day => typeof day === "string" && day !== "");
    const unsaid = UNSAID.includes(written.period as ReportPeriod) && /\p{Nd}/u.test(question) && periodsNamed(question).length === 0;
    return days && unsaid ? { ...written, period: "custom" } : written;
}

/** [query] as a model writes it: its values of a closed list in "only", so changing something else does not lose them. */
function asWritten(query: ReportQuery, datasets: DatasetView[]): Record<string, unknown> {
    const fields = datasets.find(item => item.name === query.dataset)?.fields ?? [];
    const closed = (item: ReportQuery["filters"][number]) => item.op === "is" && (fields.find(field => field.name === item.field)?.choices ?? null) !== null;
    return {
        dataset: query.dataset,
        only: query.filters.filter(closed).flatMap(item => [item.value].flat().map(value => `${item.field}:${value}`)),
        columns: query.columns, measures: query.measures, groups: query.groups, filters: query.filters.filter(item => !closed(item)),
        period: query.period, from: query.from, to: query.to, limit: query.limit, chart: query.chart, title: query.title,
    };
}

/** What the model is asked: the question, what is on the screen, the values the question names and the language of the title. */
export function draftMessage(question: string, current: ReportQuery | null, datasets: DatasetView[], language: string): string {
    const named = valuesNamed(question, datasets);
    const periods = periodsNamed(question);
    const names = namesIn(question);
    // "split it by person", over a query on the screen: the fields of its data that the person names now
    const fields = (datasets.find(item => item.name === current?.dataset)?.fields ?? []).filter(field => names(field.label) || names(field.name));
    return [
        current === null ? `The question:\n${question}`
            : `The query on the screen (JSON):\n${JSON.stringify(asWritten(current, datasets))}\n\nWhat the person asks now (change that query when it talks about it):\n${question}`,
        ...(named.length === 0 ? [] : [`Values the question may name (put in "only" the ones of your dataset when it asks for those alone):\n${named.map(item => `- ${item}`).join("\n")}`]),
        ...(fields.length === 0 ? [] : [`Fields the person names now: ${fields.map(field => `"${field.name}" (${field.label})`).join(", ")}. "By" one of them adds it to "groups".`]),
        ...(periods.length === 0 ? [] : [`The time the question says, up to today, has its own name for "period": ${periods.map(item => `"${item}"`).join(" or ")}.`]),
        `Write "title" in ${language}.`,
    ].join("\n\n");
}

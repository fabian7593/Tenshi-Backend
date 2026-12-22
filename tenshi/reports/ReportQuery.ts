import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { FieldError, FieldErrorCode, fieldError } from "tenshi/errors/FieldErrors";
import type { FieldType } from "tenshi/reports/DatasetDefinition";
import type { DatasetView, FieldView } from "tenshi/reports/Datasets";
import { PERIODS_TEXT, REPORT_GRAINS, REPORT_PERIODS, ReportGrain, ReportPeriod, dayOf, periodOf } from "tenshi/reports/ReportPeriods";

/*
    3.1.25: a question to the data, written with names of the catalog. It is what a person builds by hand, what a model
    writes and what a dashboard keeps:

        { dataset: "ai_usage", measures: ["sum:credits"], groups: ["person"], period: "this_month" }

    readReportQuery turns whatever arrives into a checked query, or says which name is wrong and which ones there are: a
    model corrects itself with that. Nothing of the text of a query ever reaches the SQL except as a value.
*/

export const REPORT_OPERATIONS = ["sum", "avg", "min", "max", "distinct"] as const;
export type ReportOperation = typeof REPORT_OPERATIONS[number];
export const REPORT_FILTERS = ["is", "is_not", "contains", "gt", "gte", "lt", "lte", "empty", "not_empty"] as const;
export type ReportFilterOp = typeof REPORT_FILTERS[number];
export const REPORT_CHARTS = ["auto", "number", "line", "bar", "table"] as const;
export type ReportChart = typeof REPORT_CHARTS[number];

/** The values of a longer list (the countries) are not written one by one to a model: it writes the name, and the code finds it. */
const CLOSED_LIST = 40;

export const QUERY_LIMITS = { measures: 4, groups: 2, columns: 12, filters: 8, values: 50, title: 120, value: 200 } as const;

export interface ReportFilter {
    field: string;
    op: ReportFilterOp;
    /** One value or several (is, is_not); none for empty and not_empty */
    value: string | number | boolean | Array<string | number> | null;
}

/** A checked query, as a dashboard keeps it. */
export interface ReportQuery {
    dataset: string;
    title: string;
    /** "count" or "<operation>:<field>" */
    measures: string[];
    /** "<field>" or, for a date, "<field>:<grain>" */
    groups: string[];
    /** The fields of a list of rows (without measures nor groups) */
    columns: string[];
    filters: ReportFilter[];
    period: ReportPeriod;
    from: string | null;
    to: string | null;
    order: { by: string; dir: "asc" | "desc" } | null;
    limit: number | null;
    chart: ReportChart;
}

/** A query that cannot be run: the part that is wrong ([field]) and, in the message, what there is. */
export class ReportQueryError extends Error {
    /** The stable part of the answer (data.errors) */
    readonly fieldErrors: FieldError[];

    constructor(readonly field: string, message: string, code: FieldErrorCode = "invalid") {
        super(message);
        this.name = "ReportQueryError";
        this.fieldErrors = [fieldError(field, code)];
    }
}

/** What each type may be measured with. */
const OPERATIONS_OF: Record<FieldType, readonly ReportOperation[]> = {
    number: ["sum", "avg", "min", "max", "distinct"], money: ["sum", "avg", "min", "max"],
    text: ["distinct"], choice: ["distinct"], date: ["min", "max"], boolean: [],
};
const FILTERS_OF: Record<FieldType, readonly ReportFilterOp[]> = {
    text: ["is", "is_not", "contains", "empty", "not_empty"], choice: ["is", "is_not", "empty", "not_empty"],
    number: ["is", "is_not", "gt", "gte", "lt", "lte", "empty", "not_empty"], money: ["is", "gt", "gte", "lt", "lte"],
    date: ["is", "gte", "lte", "gt", "lt", "empty", "not_empty"], boolean: ["is"],
};

const plain = (value: unknown) => String(value).trim().toLowerCase();
const namesOf = (items: Array<{ name: string }>) => items.map(item => item.name).join(", ");

/** The one of [items] with this name or label (a model writes either one; both are of the closed list). */
function findNamed<T extends { name: string; label: string }>(items: T[], value: unknown): T | undefined {
    const wanted = plain(value);
    return items.find(item => item.name === wanted) ?? items.find(item => plain(item.label) === wanted);
}

export function fieldOf(dataset: DatasetView, name: unknown, part: string): FieldView {
    const field = findNamed(dataset.fields, name);
    if (field === undefined) throw new ReportQueryError(part, `${part}: "${String(name).slice(0, 60)}" is not a field of ${dataset.name}. Its fields are: ${namesOf(dataset.fields)}`);
    return field;
}

/** "sum:credits", also written "sum(credits)" or "sum credits" by a model. */
export function readMeasure(dataset: DatasetView, raw: unknown): string {
    const text = plain(raw);
    if (text === "count" || text === "count(*)" || text === "count:*") return "count";
    const match = /^([a-z]+)\s*[:( ]\s*([^)]+?)\s*\)?$/.exec(text);
    const operation = match === null ? undefined : REPORT_OPERATIONS.find(item => item === match[1]);
    if (match === null || operation === undefined) {
        throw new ReportQueryError("measures", `measures: "${text.slice(0, 60)}" must be count, or an operation (${REPORT_OPERATIONS.join(", ")}) and a field, such as sum:credits`);
    }
    const field = fieldOf(dataset, match[2], "measures");
    if (!OPERATIONS_OF[field.type].includes(operation)) {
        const numbers = dataset.fields.filter(item => OPERATIONS_OF[item.type].includes(operation));
        throw new ReportQueryError("measures", `measures: ${operation} does not work with "${field.name}" (${field.type}). ${numbers.length === 0 ? "Use count" : `It works with: ${namesOf(numbers)}; or use count`}`);
    }
    return `${operation}:${field.name}`;
}

/** "person" or "date:month". A date without its grain goes by day. */
export function readGroup(dataset: DatasetView, raw: unknown): string {
    const [name, grainText] = plain(raw).split(":").map(part => part.trim());
    const field = fieldOf(dataset, name, "groups");
    if (field.type !== "date") {
        if (field.type === "money") throw new ReportQueryError("groups", `groups: "${field.name}" is an amount: measure it (sum:${field.name}) instead of grouping by it`);
        return field.name;
    }
    const grain = grainText === undefined || grainText === "" ? "day" : REPORT_GRAINS.find(item => item === grainText);
    if (grain === undefined) throw new ReportQueryError("groups", `groups: a date goes by ${REPORT_GRAINS.join(", ")}, such as ${field.name}:month`);
    return `${field.name}:${grain}`;
}

/** The parts of a group: its field and, for a date, its grain. */
export function groupParts(dataset: DatasetView, group: string): { field: FieldView; grain: ReportGrain | null } {
    const [name, grain] = group.split(":");
    return { field: fieldOf(dataset, name, "groups"), grain: (grain as ReportGrain | undefined) ?? null };
}

function listOf(raw: unknown, part: "measures" | "groups" | "columns" | "only", max: number): unknown[] {
    if (raw === undefined || raw === null || raw === "") return [];
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.some(item => typeof item !== "string")) throw new ReportQueryError(part, `${part} must be a list of names`);
    if (list.length > max) throw new ReportQueryError(part, `${part}: at most ${max}`, "out_of_range");
    return list;
}

/**
 * "only": ["status:pending", "status:failed"], the short way to say which values of a choice: one filter per field. It is how a
 * model writes them, from a closed list (a text of its own is where it errs), and it is read as any other filter.
 */
function onlyFilters(raw: unknown): Array<{ field: string; op: "is"; value: string[] }> {
    const byField = new Map<string, string[]>();
    for (const item of listOf(raw, "only", QUERY_LIMITS.values) as string[]) {
        const at = item.indexOf(":");
        if (at < 1) throw new ReportQueryError("only", `only: "${item.slice(0, 60)}" must be a field and its value, such as status:active`);
        const field = item.slice(0, at).trim();
        byField.set(field, [...(byField.get(field) ?? []), item.slice(at + 1).trim()]);
    }
    return [...byField].map(([field, value]) => ({ field, op: "is", value }));
}

/** The value of a filter by the type of its field: a code of its choices (or its label), a number, a day... */
function filterValue(field: FieldView, raw: unknown): string | number | boolean {
    const part = "filters";
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") throw new ReportQueryError(part, `filters: "${field.name}" needs a value`, "required");
    const text = String(raw).trim();
    if (text.length > QUERY_LIMITS.value) throw new ReportQueryError(part, `filters: a value has at most ${QUERY_LIMITS.value} characters`, "too_long");
    if (field.type === "number" || field.type === "money") {
        const value = Number(text);
        if (text === "" || !Number.isFinite(value)) throw new ReportQueryError(part, `filters: "${field.name}" needs a number`);
        return value;
    }
    if (field.type === "boolean") {
        if (text !== "true" && text !== "false") throw new ReportQueryError(part, `filters: "${field.name}" is true or false`);
        return text === "true";
    }
    if (field.type === "date") {
        if (dayOf(text, "UTC") === null) throw new ReportQueryError(part, `filters: "${field.name}" needs a day written YYYY-MM-DD`);
        return text;
    }
    if (field.type === "choice") {
        const choice = field.choices?.find(item => item.value === text) ?? field.choices?.find(item => plain(item.value) === plain(text) || plain(item.label) === plain(text));
        if (choice === undefined) {
            throw new ReportQueryError(part, `filters: "${text.slice(0, 60)}" is not a value of "${field.name}". Its values are: ${(field.choices ?? []).slice(0, 40).map(item => item.value).join(", ")}`);
        }
        return choice.value;
    }
    return text;
}

function readFilter(dataset: DatasetView, raw: unknown): ReportFilter {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new ReportQueryError("filters", "filters must be a list of { field, op, value }");
    const source = raw as Record<string, unknown>;
    const field = fieldOf(dataset, source.field, "filters");
    const op = source.op === undefined || source.op === null ? "is" : REPORT_FILTERS.find(item => item === plain(source.op));
    if (op === undefined || !FILTERS_OF[field.type].includes(op)) {
        throw new ReportQueryError("filters", `filters: "${field.name}" (${field.type}) is compared with: ${FILTERS_OF[field.type].join(", ")}`);
    }
    if (op === "empty" || op === "not_empty") return { field: field.name, op, value: null };
    if (Array.isArray(source.value)) {
        if ((op !== "is" && op !== "is_not") || source.value.length === 0 || source.value.length > QUERY_LIMITS.values) {
            throw new ReportQueryError("filters", `filters: a list of values (1 to ${QUERY_LIMITS.values}) goes with is or is_not`);
        }
        return { field: field.name, op, value: source.value.map(item => filterValue(field, item) as string | number) };
    }
    return { field: field.name, op, value: filterValue(field, source.value) };
}

function readPeriod(source: Record<string, unknown>): Pick<ReportQuery, "period" | "from" | "to"> {
    const dayText = (name: "from" | "to") => {
        const raw = source[name];
        if (raw === undefined || raw === null || raw === "") return null;
        if (typeof raw !== "string" || dayOf(raw, "UTC") === null) throw new ReportQueryError(name, `${name} must be a day written YYYY-MM-DD`);
        return raw.trim();
    };
    const empty = source.period === undefined || source.period === null || source.period === "";
    const raw = empty ? null : periodOf(plain(source.period));
    if (raw === null && !empty) throw new ReportQueryError("period", `period must be one of: ${PERIODS_TEXT}`);
    const [from, to] = [dayText("from"), dayText("to")];
    // Two days written without saying "custom" are a custom period: they are what was asked
    const period = raw === null || raw === "custom" ? (from !== null || to !== null ? "custom" : raw ?? "all") : raw;
    if (period !== "custom") return { period, from: null, to: null };
    if (from === null && to === null) throw new ReportQueryError("from", "A custom period needs from, to or both (YYYY-MM-DD)", "required");
    if (from !== null && to !== null && from > to) throw new ReportQueryError("to", "to must not be before from");
    return { period, from, to };
}

/** The checked query of [raw] with the datasets this person may ask ([datasets]); [maxRows] is the top of limit. */
export function readReportQuery(raw: unknown, datasets: DatasetView[], maxRows: number): ReportQuery {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new ReportQueryError("query", "The query must be an object");
    const source = raw as Record<string, unknown>;
    const dataset = findNamed(datasets, source.dataset ?? "");
    if (dataset === undefined) {
        throw new ReportQueryError("dataset", datasets.length === 0 ? "There is no data this person may ask about"
            : `dataset: "${String(source.dataset ?? "").slice(0, 60)}" is not one of: ${namesOf(datasets)}`, source.dataset === undefined ? "required" : "invalid");
    }
    const measures = [...new Set(listOf(source.measures, "measures", QUERY_LIMITS.measures).map(item => readMeasure(dataset, item)))];
    const groups = [...new Set(listOf(source.groups, "groups", QUERY_LIMITS.groups).map(item => readGroup(dataset, item)))];
    const summary = measures.length > 0 || groups.length > 0;
    const columns = summary ? [] : [...new Set(listOf(source.columns, "columns", QUERY_LIMITS.columns).map(item => fieldOf(dataset, item, "columns").name))];
    // Something to show: groups are counted, and a query that names nothing counts the rows
    if (measures.length === 0 && columns.length === 0) measures.push("count");

    const filters = source.filters === undefined || source.filters === null ? [] : source.filters;
    if (!Array.isArray(filters) || filters.length > QUERY_LIMITS.filters) throw new ReportQueryError("filters", `filters must be a list of at most ${QUERY_LIMITS.filters}`);

    const shown = [...measures, ...groups, ...columns];
    const rawOrder = source.order;
    let order: ReportQuery["order"] = null;
    if (rawOrder !== undefined && rawOrder !== null) {
        const by = plain((rawOrder as Record<string, unknown>).by ?? "");
        const dir = plain((rawOrder as Record<string, unknown>).dir ?? "desc");
        const target = shown.find(item => item === by) ?? shown.find(item => item.split(":")[0] === by || item.split(":")[1] === by);
        if (target === undefined || (dir !== "asc" && dir !== "desc")) throw new ReportQueryError("order", `order: "by" must be one of ${shown.join(", ")}, and "dir" asc or desc`);
        order = { by: target, dir };
    }
    const limit = source.limit === undefined || source.limit === null ? null : Number(source.limit);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > maxRows)) throw new ReportQueryError("limit", `limit must be from 1 to ${maxRows}`, "out_of_range");
    const chart = source.chart === undefined || source.chart === null || source.chart === "" ? "auto" : REPORT_CHARTS.find(item => item === plain(source.chart));
    if (chart === undefined) throw new ReportQueryError("chart", `chart must be one of: ${REPORT_CHARTS.join(", ")}`);
    const title = typeof source.title === "string" ? source.title.replace(/\s+/g, " ").trim() : "";
    if (title.length > QUERY_LIMITS.title) throw new ReportQueryError("title", `title has at most ${QUERY_LIMITS.title} characters`, "too_long");

    return { dataset: dataset.name, title, measures, groups, columns, filters: [...onlyFilters(source.only), ...filters].map(item => readFilter(dataset, item)), ...readPeriod(source), order, limit, chart };
}

/**
 * How [query] is drawn: what was asked when it fits, else by its shape. One number alone, a line along the time, bars by
 * anything else, and a table for what one drawing cannot say: rows, several measures together, or two groups without a date.
 */
export function chartOf(query: Pick<ReportQuery, "chart" | "measures" | "groups" | "columns">): Exclude<ReportChart, "auto"> {
    if (query.columns.length > 0 || query.chart === "table") return "table";
    if (query.groups.length === 0) return "number";
    const dates = query.groups.filter(group => group.includes(":")).length;
    if (query.measures.length > 1 || dates > 1) return "table";
    if (dates === 1) return query.chart === "bar" && query.groups.length === 1 ? "bar" : "line";
    return query.groups.length === 1 || query.chart === "bar" ? "bar" : "table";
}

/**
 * What a model may choose, as the schema of the tool and of the structured answer: the closed lists of [datasets]. [periods]: the
 * ones the question names besides the list ("last_45_days").
 */
export function reportQuerySchema(datasets: DatasetView[], periods: readonly ReportPeriod[] = []): JsonSchema {
    const measures = new Set<string>(["count"]);
    const groups = new Set<string>();
    const fields = new Set<string>();
    const values = new Set<string>();
    for (const dataset of datasets) {
        for (const field of dataset.fields) {
            fields.add(field.name);
            if ((field.choices?.length ?? 0) <= CLOSED_LIST) field.choices?.forEach(choice => values.add(`${field.name}:${choice.value}`));
            for (const operation of OPERATIONS_OF[field.type]) measures.add(`${operation}:${field.name}`);
            if (field.type === "date") REPORT_GRAINS.forEach(grain => groups.add(`${field.name}:${grain}`));
            else if (field.type !== "money") groups.add(field.name);
        }
    }
    return {
        type: "object",
        properties: {
            dataset: { type: "string", enum: datasets.map(dataset => dataset.name), description: "What the question is about" },
            ...(values.size === 0 ? {} : {
                only: { type: "array", maxItems: QUERY_LIMITS.filters, items: { type: "string", enum: [...values] },
                        description: "Every state, kind, role or level the question names. Empty: all the rows" },
            }),
            columns: { type: "array", maxItems: QUERY_LIMITS.columns, items: { type: "string", enum: [...fields] },
                       description: "Only to list rows one by one, without measures nor groups: the fields to show" },
            measures: { type: "array", maxItems: QUERY_LIMITS.measures, items: { type: "string", enum: [...measures] },
                        description: "What is counted or added: count (how many), or sum, avg, min, max or distinct of a field" },
            groups: { type: "array", maxItems: QUERY_LIMITS.groups, items: { type: "string", enum: [...groups] },
                      description: "One result for each...: by person, by state, by month (date:month). Empty: one number in all" },
            filters: {
                type: "array", maxItems: QUERY_LIMITS.filters, description: "Conditions on a text or a number. Never for the dates: use period",
                items: {
                    type: "object", required: ["field", "op", "value"], additionalProperties: false,
                    properties: { field: { type: "string", enum: [...fields] }, op: { type: "string", enum: [...REPORT_FILTERS] }, value: { type: "string" } },
                },
            },
            period: { type: "string", enum: [...new Set<string>([...REPORT_PERIODS, ...periods])], description: "The time the question is about; all when it says none. custom: with from and to" },
            from: { type: ["string", "null"], description: "Only with custom: the first day, YYYY-MM-DD" },
            to: { type: ["string", "null"], description: "Only with custom: the last day, YYYY-MM-DD" },
            limit: { type: ["integer", "null"], minimum: 1, maximum: 100, description: "Only when the question asks for the first few (the top 5)" },
            chart: { type: "string", enum: [...REPORT_CHARTS], description: "auto, unless the person asks for a shape" },
            title: { type: "string", maxLength: QUERY_LIMITS.title, description: "A short title of the answer, in the language of the person" },
        },
        // What a question may say is always written, even empty: a model leaves out what it may leave out
        required: ["dataset", ...(values.size === 0 ? [] : ["only"]), "columns", "measures", "groups", "period"],
        additionalProperties: false,
    };
}

/**
 * The same for a tool of the chat: short (its description already has the names) and forgiving. What a small model writes
 * almost right ("sum(credits)", a label instead of its name) is read by readReportQuery, which answers the names there are.
 */
export function reportToolSchema(datasets: DatasetView[]): JsonSchema {
    const { properties } = reportQuerySchema(datasets) as { properties: Record<string, JsonSchema> };
    const names = (description: string): JsonSchema => ({ type: "array", items: { type: "string" }, description });
    return {
        type: "object",
        properties: {
            ...properties,
            measures: names('"count" for how many, or an operation and a field: "sum:credits", "avg:amount", "distinct:person"'),
            groups: names('What it compares: "person", "status"; along the time, the date with its step: "date:day", "date:week", "date:month". Empty: one number in all'),
            ...(properties.only === undefined ? {} : { only: names('Every state, kind, role or level the question names, as "field:value": "status:pending". Empty: all the rows') }),
            columns: names("Only to list rows one by one: the fields to show, without measures nor groups"),
            period: { type: "string", description: `The time the question is about: ${PERIODS_TEXT}. all when it says none; custom: with from and to` },
            filters: {
                type: "array", description: "Only the rows that fulfil all of these. Never for the dates: use period",
                items: { type: "object", properties: { field: { type: "string" }, op: { type: "string", enum: [...REPORT_FILTERS] }, value: { type: "string" } }, required: ["field", "op"] },
            },
        },
        required: ["dataset"],
        additionalProperties: false,
    };
}

/** The datasets in words, for a model: what each one is, and its fields with the values they take. */
export function describeDatasets(datasets: DatasetView[]): string {
    return datasets.map(dataset => [
        `- ${dataset.name} (${dataset.label}): ${dataset.description}${dataset.reach === "own" ? " Only the rows of this person" : ""}`,
        ...dataset.fields.map(field => {
            const values = field.choices === null || field.choices.length === 0 ? ""
                : field.choices.length > CLOSED_LIST ? `; values: the name or the code, like ${field.choices[0].value} = ${field.choices[0].label}`
                : `; values: ${field.choices.slice(0, 25).map(choice => (choice.label === choice.value ? choice.value : `${choice.value} = ${choice.label}`)).join(", ")}`;
            return `    ${field.name}: ${field.label} (${field.type}${values})`;
        }),
    ].join("\n")).join("\n");
}

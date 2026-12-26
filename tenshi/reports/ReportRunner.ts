import type { DataSource, EntityMetadata } from "typeorm";
import { THREE_DECIMALS, ZERO_DECIMAL } from "tenshi/payments/Money";
import { queryWithin, translatedEngine } from "tenshi/persistance/Dialect/EngineConnection";
import { Database } from "tenshi/persistance/TypeORMConnection";
import type { FieldType, ReportPerson } from "tenshi/reports/DatasetDefinition";
import type { DatasetView, FieldView } from "tenshi/reports/Datasets";
import { ClockShift, DateRange, ReportGrain, bucketOf, bucketsBetween, dayOf, previousRange, rangeOf, shiftOf } from "tenshi/reports/ReportPeriods";
import { ReportChart, ReportFilter, ReportQuery, chartOf, fieldOf, groupParts } from "tenshi/reports/ReportQuery";

/*
    3.1.25: runs a checked query (readReportQuery) and answers its rows ready to draw. It writes one SELECT:

        - the tables and the columns are the ones of the entities of the catalog; whatever came in the query is a value (?)
        - the company of the request (or the person, when they only read their own) is always in the WHERE
        - the database stops it after [timeoutMs], and it answers at most [limit] rows

    In the SQL of MySQL and MariaDB, as the rest of Tenshi: with PostgreSQL and SQL Server the connection translates it.
*/

export interface ReportRunOptions {
    /** The clock of the days of the report */
    zone: string;
    /** The top of rows of one answer */
    maxRows: number;
    timeoutMs: number;
    now?: Date;
    /** The clock of the dates of the database: the one of the server by default */
    serverZone?: string;
}

/** A column of the answer. */
export interface ReportColumn {
    /** "count", "sum:credits", "person", "date:month" or "currency" */
    key: string;
    role: "group" | "measure" | "field" | "currency";
    type: FieldType | "currency";
    /** The label of its field; null for the count and the currency, which each screen writes in its language */
    label: string | null;
    operation: string | null;
    grain: ReportGrain | null;
}

export type ReportValue = string | number | boolean | null;

export interface ReportResult {
    query: ReportQuery;
    dataset: { name: string; label: string };
    /** own: only the rows of the person */
    reach: "all" | "own";
    chart: Exclude<ReportChart, "auto">;
    columns: ReportColumn[];
    /** A choice is its label; an amount is in minor units, with its currency in the column "currency" */
    rows: ReportValue[][];
    /** One number: the same one in the period before (one row per currency), or null */
    previous: ReportValue[][] | null;
    /** The days of the report (null: from the beginning, or without an end) */
    range: { from: string | null; to: string | null };
    zone: string;
    /** There were more rows than these */
    truncated: boolean;
}

/** The database stopped a query that took too long. */
export class ReportTimeoutError extends Error {
    constructor(readonly seconds: number) {
        super(`The query took more than ${seconds} seconds and was stopped`);
        this.name = "ReportTimeoutError";
    }
}

/** A piece of SQL with its values, in order. */
interface Sql {
    text: string;
    values: unknown[];
}

const sql = (text: string, ...values: unknown[]): Sql => ({ text, values });
const joined = (parts: Sql[], separator: string): Sql => ({ text: parts.map(part => part.text).join(separator), values: parts.flatMap(part => part.values) });

/** A name of the catalog as the database quotes it (they come from the entities; this is the second lock). */
function quoted(name: string): string {
    if (!/^[A-Za-z0-9_$]+$/.test(name)) throw new Error(`Not a name of the database: "${name}"`);
    return `\`${name}\``;
}

const listSql = (codes: ReadonlySet<string>) => [...codes].map(code => `'${code}'`).join(",");
/** How many minor units one unit of the currency [column] has: the value of a filter is written as people do (50 = 50.00). */
const unitsSql = (column: string) => `CASE WHEN ${column} IN (${listSql(ZERO_DECIMAL)}) THEN 1 WHEN ${column} IN (${listSql(THREE_DECIMALS)}) THEN 1000 ELSE 100 END`;

const GRAIN_SQL: Record<ReportGrain, (date: string) => string> = {
    day: date => `DATE_FORMAT(${date}, '%Y-%m-%d')`,
    week: date => `DATE_FORMAT(DATE_SUB(${date}, INTERVAL WEEKDAY(${date}) DAY), '%Y-%m-%d')`,
    month: date => `DATE_FORMAT(${date}, '%Y-%m')`,
    year: date => `DATE_FORMAT(${date}, '%Y')`,
};

/** The most points a chart is filled with; with more, the dates without rows are left out. */
const MAX_FILLED = 1000;

/** The SQL of one query. */
class Writer {
    private readonly meta: EntityMetadata;
    private readonly joins = new Map<string, string>();

    constructor(private readonly ds: DataSource, private readonly dataset: DatasetView, private readonly person: ReportPerson, private readonly options: Required<ReportRunOptions>,
                private readonly range: DateRange) {
        this.meta = ds.getMetadata(dataset.definition.entity);
    }

    private columnOf(meta: EntityMetadata, alias: string, property: string): string {
        const column = meta.findColumnWithPropertyName(property);
        if (column === undefined) throw new Error(`The dataset "${this.dataset.name}" names a column that ${meta.name} does not have: "${property}"`);
        return `${alias}.${quoted(column.databaseName)}`;
    }

    private own(property: string): string {
        return this.columnOf(this.meta, "t", property);
    }

    /** The alias and the table of the relation [name], joined once. */
    private relation(name: string): { alias: string; meta: EntityMetadata; key: string } {
        const relation = (this.dataset.definition.relations ?? []).find(item => item.name === name);
        if (relation === undefined) throw new Error(`The dataset "${this.dataset.name}" has no relation "${name}"`);
        const meta = this.ds.getMetadata(relation.entity);
        const alias = quoted(`r_${relation.name}`);
        const key = this.columnOf(meta, alias, relation.key ?? "id");
        this.joins.set(relation.name, `LEFT JOIN ${quoted(meta.tableName)} ${alias} ON ${key} = ${this.own(relation.on)}`);
        return { alias, meta, key };
    }

    /** The value of [field] in the SQL. */
    expression(field: FieldView): string {
        const { definition } = field;
        const from = definition.of === undefined ? { alias: "t", meta: this.meta } : this.relation(definition.of);
        if (definition.columns !== undefined) {
            return `NULLIF(TRIM(CONCAT_WS(' ', ${definition.columns.map(name => this.columnOf(from.meta, from.alias, name)).join(", ")})), '')`;
        }
        const column = this.columnOf(from.meta, from.alias, definition.column as string);
        if (definition.until !== undefined) return `SUBSTRING_INDEX(${column}, '${definition.until}', 1)`;
        return definition.divide === undefined ? column : `(${column} / ${Number(definition.divide)})`;
    }

    /** Two people with the same name are two: a field that names the row of a relation also goes by its key. */
    identity(field: FieldView): string | null {
        return field.definition.identity === true && field.definition.of !== undefined ? this.relation(field.definition.of).key : null;
    }

    currency(field: FieldView): string {
        return this.own(field.definition.currency as string);
    }

    /** [field] on the clock of the report. */
    private onClock(field: FieldView): Sql {
        const column = this.expression(field);
        // The shifts of the period when it is its date; of the whole history for any other one
        const range = field.name === this.dataset.date ? this.range : { from: null, to: null };
        const shifts: ClockShift[] = shiftOf(range, this.options.zone, this.options.serverZone, this.options.now);
        const moved = (minutes: number) => (minutes === 0 ? column : `DATE_ADD(${column}, INTERVAL ${Math.trunc(minutes)} MINUTE)`);
        if (shifts.length === 1) return sql(moved(shifts[0].minutes));
        const last = shifts[shifts.length - 1];
        const cases = shifts.slice(0, -1).map(shift => sql(`WHEN ${column} < ? THEN ${moved(shift.minutes)}`, shift.before));
        const whole = joined(cases, " ");
        return sql(`CASE ${whole.text} ELSE ${moved(last.minutes)} END`, ...whole.values);
    }

    bucket(field: FieldView, grain: ReportGrain): Sql {
        const date = this.onClock(field);
        const text = GRAIN_SQL[grain](date.text);
        // A week names the date twice
        return sql(text, ...Array(grain === "week" ? 2 : 1).fill(date.values).flat());
    }

    measure(measure: string): Sql {
        if (measure === "count") return sql("COUNT(*)");
        const [operation, name] = measure.split(":");
        const field = fieldOf(this.dataset, name, "measures");
        if (operation === "distinct") return sql(`COUNT(DISTINCT ${this.identity(field) ?? this.expression(field)})`);
        return sql(`${operation.toUpperCase()}(${this.expression(field)})`);
    }

    private filter(filter: ReportFilter): Sql {
        const field = fieldOf(this.dataset, filter.field, "filters");
        const value = this.expression(field);
        if (filter.op === "empty") return sql(field.type === "text" ? `(${value} IS NULL OR ${value} = '')` : `${value} IS NULL`);
        if (filter.op === "not_empty") return sql(field.type === "text" ? `(${value} IS NOT NULL AND ${value} <> '')` : `${value} IS NOT NULL`);
        if (filter.op === "contains") return sql(`LOCATE(?, ${value}) > 0`, String(filter.value));
        if (field.type === "boolean") return sql(`${value} = ?`, filter.value === true ? 1 : 0);
        if (field.type === "date") {
            // A day is whole: up to it includes it, after it begins the next day
            const day = dayOf(String(filter.value), this.options.zone) as Date;
            const next = rangeOf("custom", day, this.options.zone, { from: null, to: String(filter.value) }).to as Date;
            if (filter.op === "is") return sql(`(${value} >= ? AND ${value} < ?)`, day, next);
            return filter.op === "gte" ? sql(`${value} >= ?`, day) : filter.op === "lt" ? sql(`${value} < ?`, day)
                : filter.op === "gt" ? sql(`${value} >= ?`, next) : sql(`${value} < ?`, next);
        }
        const values = Array.isArray(filter.value) ? filter.value : [filter.value];
        const one = field.type === "money" ? `? * ${unitsSql(this.currency(field))}` : "?";
        if (filter.op === "is") return sql(`${value} IN (${values.map(() => one).join(", ")})`, ...values);
        if (filter.op === "is_not") return sql(`(${value} NOT IN (${values.map(() => one).join(", ")}) OR ${value} IS NULL)`, ...values);
        const sign = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[filter.op];
        return sql(`${value} ${sign} ${one}`, ...values);
    }

    /** Whose rows, of when, and which ones. The company is here whatever the query says. */
    where(query: ReportQuery, range: DateRange): Sql {
        const { definition, reach } = this.dataset;
        const parts: Sql[] = [];
        if (definition.scope === "company" && this.person.organizationId !== null) {
            parts.push(sql(`${this.own(definition.organizationColumn ?? "organization_id")} = ?`, this.person.organizationId));
        }
        if (reach === "own") {
            if (definition.own === undefined) throw new Error(`The dataset "${definition.name}" has no rows of one person`);
            parts.push(sql(`${this.own(definition.own.column)} = ?`, this.person.userId));
        }
        for (const always of definition.where ?? []) parts.push(sql(`${this.own(always.column)} = ?`, always.is));
        const date = this.expression(fieldOf(this.dataset, definition.date, "period"));
        if (range.from !== null) parts.push(sql(`${date} >= ?`, range.from));
        if (range.to !== null) parts.push(sql(`${date} < ?`, range.to));
        parts.push(...query.filters.map(filter => this.filter(filter)));
        return parts.length === 0 ? sql("1 = 1") : joined(parts, " AND ");
    }

    /** The table with the relations used so far (call it last). */
    from(): string {
        return [`${quoted(this.meta.tableName)} t`, ...this.joins.values()].join(" ");
    }
}

let mariaDb: Promise<boolean> | null = null;

/** Whether the server is MariaDB: each one limits the time of a query in its own way. */
function isMariaDb(ds: DataSource): Promise<boolean> {
    mariaDb ??= ds.query("SELECT VERSION() AS version").then((rows: Array<{ version: string }>) => /mariadb/i.test(String(rows[0]?.version ?? "")));
    return mariaDb.catch(error => {
        mariaDb = null;
        throw error;
    });
}

/** The codes of a query stopped by its time: MariaDB and MySQL. */
const TIMEOUT_ERRORS = new Set([1969, 3024]);

async function select(ds: DataSource, statement: Sql, timeoutMs: number): Promise<Array<Record<string, unknown>>> {
    try {
        if (translatedEngine(ds.options.type) !== null) return await queryWithin(ds, statement.text, statement.values as any[], timeoutMs);
        const text = await isMariaDb(ds)
            ? `SET STATEMENT max_statement_time=${(timeoutMs / 1000).toFixed(3)} FOR ${statement.text}`
            : statement.text.replace(/^SELECT /, `SELECT /*+ MAX_EXECUTION_TIME(${Math.round(timeoutMs)}) */ `);
        return await ds.query(text, statement.values as any[]);
    } catch (error) {
        if (TIMEOUT_ERRORS.has(Number((error as { errno?: number }).errno))) throw new ReportTimeoutError(Math.round(timeoutMs / 1000));
        throw error;
    }
}

/** A value of the database as the answer gives it. */
function valueOf(raw: unknown, column: ReportColumn, field: FieldView | null): ReportValue {
    if (raw === null || raw === undefined) return null;
    if (column.role === "measure" && column.type !== "date") {
        const value = Number(raw);
        // The average of some amounts has a part of a cent
        return column.type === "money" ? Math.round(value) : value;
    }
    if (column.type === "date" && column.grain === null) return raw instanceof Date ? raw.toISOString() : String(raw);
    if (column.type === "number" || column.type === "money") return Number(raw);
    if (column.type === "boolean") return Number(raw) === 1;
    const text = String(raw);
    return column.type === "choice" ? field?.choices?.find(choice => choice.value === text)?.label ?? text : text;
}

/** The days of [range] as they are read: both included. */
function daysOf(range: DateRange, zone: string): { from: string | null; to: string | null } {
    return {
        from: range.from === null ? null : bucketOf(range.from, "day", zone),
        to: range.to === null ? null : bucketOf(new Date(range.to.getTime() - 1), "day", zone),
    };
}

/** The dates without rows, with 0 when it counts or adds (an average of nothing is empty), for each of the other groups. */
function filled(rows: ReportValue[][], columns: ReportColumn[], range: DateRange, zone: string, now: Date): ReportValue[][] {
    const at = columns.findIndex(column => column.role === "group" && column.grain !== null);
    const grain = columns[at].grain as ReportGrain;
    const named = rows.filter(row => row[at] !== null);
    if (named.length === 0) return rows;
    const buckets = named.map(row => String(row[at])).sort();
    const first = range.from === null ? buckets[0] : bucketOf(range.from, grain, zone);
    const end = range.to === null ? now : new Date(Math.min(range.to.getTime() - 1, now.getTime()));
    const last = [bucketOf(end, grain, zone), buckets[buckets.length - 1]].sort()[1];
    const others = columns.map((_column, index) => index).filter(index => index !== at && columns[index].role !== "measure");
    const series = new Map(named.map(row => [JSON.stringify(others.map(index => row[index])), row]));
    const all = bucketsBetween(first, last, grain, Math.floor(MAX_FILLED / series.size));
    if (all === null) return rows;
    const found = new Map(named.map(row => [JSON.stringify([row[at], ...others.map(index => row[index])]), row]));
    const empty = rows.filter(row => row[at] === null);
    return [...empty, ...all.flatMap(bucket => [...series.values()].map(sample => found.get(JSON.stringify([bucket, ...others.map(index => sample[index])]))
        ?? columns.map((column, index): ReportValue => (index === at ? bucket : column.role !== "measure" ? sample[index]
            : column.operation === "count" || column.operation === "sum" || column.operation === "distinct" ? 0 : null))))];
}

/** Runs [query], already checked, over [dataset] (the view of [person]). */
export async function runReportQuery(query: ReportQuery, dataset: DatasetView, person: ReportPerson, given: ReportRunOptions): Promise<ReportResult> {
    const options: Required<ReportRunOptions> = { now: new Date(), serverZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...given };
    const range = rangeOf(query.period, options.now, options.zone, query);
    const ds: DataSource = await Database.getInstance();
    const writer = new Writer(ds, dataset, person, options, range);

    const columns: ReportColumn[] = [];
    const fields: Array<FieldView | null> = [];
    const selected: Sql[] = [];
    const groupBy: string[] = [];
    const add = (column: ReportColumn, field: FieldView | null, value: Sql) => {
        selected.push(sql(`${value.text} AS c${columns.length}`, ...value.values));
        if (column.role === "group" || column.role === "currency") groupBy.push(`c${columns.length}`);
        columns.push(column);
        fields.push(field);
    };

    for (const group of query.groups) {
        const { field, grain } = groupParts(dataset, group);
        const value = grain === null ? sql(writer.expression(field)) : writer.bucket(field, grain);
        add({ key: group, role: "group", type: field.type, label: field.label, operation: null, grain }, field, value);
        const identity = writer.identity(field);
        if (identity !== null) groupBy.push(identity);
    }
    const measured = query.measures.map(measure => {
        const [operation, name] = measure.split(":");
        return { measure, operation, field: name === undefined ? null : fieldOf(dataset, name, "measures") };
    });
    for (const { measure, operation, field } of measured) {
        const type: FieldType = field === null || operation === "distinct" ? "number" : field.type;
        add({ key: measure, role: "measure", type, label: field?.label ?? null, operation, grain: null }, field, writer.measure(measure));
    }
    const rowFields = query.columns.map(name => fieldOf(dataset, name, "columns"));
    for (const field of rowFields) {
        add({ key: field.name, role: "field", type: field.type, label: field.label, operation: null, grain: null }, field, sql(writer.expression(field)));
    }
    // Two currencies never add up: the one of the amounts is one more group
    const amount = [...measured.filter(item => item.operation !== "distinct").map(item => item.field), ...rowFields].find(field => field?.type === "money");
    if (amount) add({ key: "currency", role: "currency", type: "currency", label: null, operation: null, grain: null }, null, sql(writer.currency(amount)));

    const time = columns.findIndex(column => column.role === "group" && column.grain !== null);
    const limit = Math.min(query.limit ?? options.maxRows, options.maxRows);
    const firstMeasure = columns.findIndex(column => column.role === "measure");
    const position = (key: string) => columns.findIndex(column => column.key === key);
    // Along the time the newest are the ones kept, and they are read from the oldest; the rest, from the biggest
    const order = query.order !== null ? `c${position(query.order.by)} ${query.order.dir === "asc" ? "ASC" : "DESC"}`
        : time >= 0 ? `c${time} DESC` : query.columns.length > 0 ? null : `c${firstMeasure} DESC`;
    const orderDate = order === null ? `${writer.expression(fieldOf(dataset, dataset.date, "order"))} DESC` : order;
    const tail = query.columns.length > 0 || groupBy.length > 0 ? ` ORDER BY ${orderDate} LIMIT ${limit + 1}` : "";
    const statementFor = (wanted: DateRange): Sql => {
        const head = joined(selected, ", ");
        const where = writer.where(query, wanted);
        return sql(`SELECT ${head.text} FROM ${writer.from()} WHERE ${where.text}${query.columns.length > 0 || groupBy.length === 0 ? "" : ` GROUP BY ${groupBy.join(", ")}`}${tail}`,
            ...head.values, ...where.values);
    };
    const read = async (wanted: DateRange): Promise<ReportValue[][]> => (await select(ds, statementFor(wanted), options.timeoutMs))
        .map(row => columns.map((column, index) => valueOf(row[`c${index}`], column, fields[index])));

    let rows = await read(range);
    const truncated = rows.length > limit;
    rows = rows.slice(0, limit);
    if (time >= 0 && query.order === null) {
        rows.reverse();
        if (!truncated && query.limit === null) rows = filled(rows, columns, range, options.zone, options.now);
    }
    const before = query.groups.length === 0 && query.columns.length === 0 ? previousRange(query.period, range, options.zone) : null;
    return {
        query, dataset: { name: dataset.name, label: dataset.label }, reach: dataset.reach, chart: chartOf(query), columns, rows,
        previous: before === null ? null : await read(before), range: daysOf(range, options.zone), zone: options.zone, truncated,
    };
}

/** Forgets which database it is (tests). */
export function resetReportRunner(): void {
    mariaDb = null;
}

import { Between, Brackets, FindOptionsOrder, FindOptionsWhere, LessThanOrEqual, Like, MoreThanOrEqual, SelectQueryBuilder } from "typeorm";
import { assertIdentifier } from "tenshi/persistance/MigrationHelpers";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    The convention of the lists (Tenshi 2.1): every get_all answers the same query parameters, next to page and size.

        GET /user/get_all?sort=created_date&order=desc&q=ana&role_code=client&created_date_from=2026-01-01&page=2&size=20

      sort      one column of the list the entity declares (never a free column; another one is ignored and named in a Warning header)
      order     asc or desc (default asc; desc when the entity declares so for its default sort)
      q         a text searched (LIKE %q%) in the columns the entity declares
      filters   the simple ones the entity declares: a column compared for equality (?status=active) or a date range
                (?created_date_from=...&created_date_to=...)

    An entity (or a module) declares what its list allows with defineListSpec(); a route with no spec ignores these
    parameters, as in 2.0. Every value reaches the database as a parameter (a TypeORM operator or a "?" of the SQL
    adapter), and every column name comes from the spec, which only accepts plain identifiers: nothing is built by
    pasting what the client sent. The answer keeps the shape of 2.0: the "pagination" block already has the total.
*/

/** How a filter compares: text or number equality, true / false, or a date range (?col_from=, ?col_to=). */
export type ListFilterKind = "eq" | "number" | "bool" | "date";

/** What the list of an entity allows. */
export interface ListSpec {
    /** The columns the client may sort by */
    sort: string[];
    /** The column and direction used when the client sends no sort (it only changes the order, never the rows) */
    defaultSort?: { column: string; order: "asc" | "desc" };
    /** The columns q searches */
    search?: string[];
    /** The simple filters: column -> how it compares */
    filters?: Record<string, ListFilterKind>;
}

/** One condition of a filter. */
export interface ListCondition {
    column: string;
    op: "eq" | "gte" | "lte";
    value: string | number | boolean | Date;
}

/** What the query of a request asked, already checked against the spec. */
export interface ListQuery {
    sort: { column: string; order: "asc" | "desc" } | null;
    q: string | null;
    search: string[];
    conditions: ListCondition[];
    /** What the request asked that the list does not allow: it was ignored (a minor version never answers 400 for it) */
    warnings: string[];
}

/** The names the query already uses (a filter cannot take them). */
const RESERVED = new Set(["sort", "order", "q", "page", "size", "id"]);

/** The longest text of q or of an equality filter. */
const MAX_TEXT = 200;

/** Checks a spec once, when it is declared: only plain identifiers, no repeated or reserved filter names. Returns it frozen. */
export function defineListSpec(spec: ListSpec): ListSpec {
    spec.sort.forEach(column => assertIdentifier(column));
    (spec.search ?? []).forEach(column => assertIdentifier(column));
    if (spec.defaultSort) {
        assertIdentifier(spec.defaultSort.column);
        if (!spec.sort.includes(spec.defaultSort.column)) {
            throw new Error(`defaultSort ${spec.defaultSort.column} must be one of the columns of sort`);
        }
    }
    for (const [column, kind] of Object.entries(spec.filters ?? {})) {
        assertIdentifier(column);
        if (RESERVED.has(column) || RESERVED.has(`${column}_from`) || RESERVED.has(`${column}_to`)) {
            throw new Error(`The filter ${column} uses a name of the convention of the lists (sort, order, q, page, size, id)`);
        }
        if (!["eq", "number", "bool", "date"].includes(kind)) throw new Error(`The filter ${column} has an unknown kind`);
    }
    return Object.freeze({ ...spec });
}

/** The first value of a query parameter as text (an array or an object answers null), or null when it is missing or empty. */
function textOf(value: unknown): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
}

/** A date of a query: ISO 8601; a date alone as the end of a range covers the whole day. null when it is not a date. */
function dateOf(raw: string, endOfDay: boolean): Date | null {
    const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}${endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z"}` : raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Reads the query of a request (sort, order, q and the filters) against [spec]. It never throws: what the list does not
 * allow (a sort that is not one of its columns, a bad order, a q it cannot search, a filter value that does not fit) is
 * ignored, as in 2.0, and named in [warnings] (announceListWarnings puts it in a Warning header). A value that is not
 * allowed is never used.
 */
export function parseListQuery(query: Record<string, unknown> | undefined, spec: ListSpec): ListQuery {
    const source = query ?? {};
    const result: ListQuery = { sort: null, q: null, search: [...(spec.search ?? [])], conditions: [], warnings: [] };

    const sort = textOf(source.sort);
    let order: "asc" | "desc" | null = null;
    const orderText = textOf(source.order)?.toLowerCase() ?? null;
    if (orderText === "asc" || orderText === "desc") order = orderText;
    else if (orderText !== null) result.warnings.push("invalid order ignored");
    if (sort !== null && spec.sort.includes(sort)) {
        result.sort = { column: sort, order: order ?? "asc" };
    } else {
        if (sort !== null) result.warnings.push("unknown sort ignored");
        if (spec.defaultSort) result.sort = { column: spec.defaultSort.column, order: order ?? spec.defaultSort.order };
    }

    const q = textOf(source.q);
    if (q !== null) {
        if (result.search.length === 0) result.warnings.push("q ignored: this list has no search");
        else if (q.length > MAX_TEXT) result.warnings.push("q ignored: too long");
        else result.q = q;
    }

    for (const [column, kind] of Object.entries(spec.filters ?? {})) {
        if (kind === "date") {
            for (const [suffix, op, endOfDay] of [["_from", "gte", false], ["_to", "lte", true]] as const) {
                const raw = textOf(source[`${column}${suffix}`]);
                if (raw === null) continue;
                const date = dateOf(raw, endOfDay);
                if (date === null) result.warnings.push(`invalid ${column}${suffix} ignored`);
                else result.conditions.push({ column, op, value: date });
            }
            continue;
        }
        const raw = textOf(source[column]);
        if (raw === null) continue;
        if (kind === "number") {
            if (/^-?\d{1,15}(\.\d{1,6})?$/.test(raw)) result.conditions.push({ column, op: "eq", value: Number(raw) });
            else result.warnings.push(`invalid ${column} ignored`);
        } else if (kind === "bool") {
            if (/^(true|false|1|0)$/i.test(raw)) result.conditions.push({ column, op: "eq", value: /^(true|1)$/i.test(raw) });
            else result.warnings.push(`invalid ${column} ignored`);
        } else if (raw.length > MAX_TEXT) {
            result.warnings.push(`invalid ${column} ignored`);
        } else {
            result.conditions.push({ column, op: "eq", value: raw });
        }
    }
    return result;
}

/**
 * Tells the client what was ignored: a header Warning: 299 - "unknown sort ignored" (one value per thing), and a debug line in
 * the log of the server. Does nothing when everything was allowed.
 */
export function announceListWarnings(response: { setHeader?: (name: string, value: string[]) => unknown } | null | undefined, list: ListQuery): void {
    if (list.warnings.length === 0) return;
    debuggingMessage(`List query: ${list.warnings.join("; ")}`);
    response?.setHeader?.("Warning", list.warnings.map(text => `299 - "${text}"`));
}
/** The text of q as a LIKE pattern: its own % _ and \ are not wildcards. */
export function likePattern(text: string): string {
    return `%${text.replace(/[\\%_]/g, character => `\\${character}`)}%`;
}

//*************************************** */
//   TypeORM (the generic repositories)
//*************************************** */

/** The ORDER BY of [list] for TypeORM (undefined when there is none). */
export function listOrder(list: ListQuery): FindOptionsOrder<any> | undefined {
    return list.sort ? { [list.sort.column]: list.sort.order.toUpperCase() } : undefined;
}

/**
 * [base] (the where the route already has: an object, or a list of alternatives) with the filters of [list] in every
 * alternative, and the search as alternatives (any column may match). Only TypeORM operators: values are parameters.
 */
export function listWhere(base: FindOptionsWhere<any> | FindOptionsWhere<any>[] | undefined, list: ListQuery): FindOptionsWhere<any> | FindOptionsWhere<any>[] | undefined {
    // Per column: its equality, or its range (both ends in one Between)
    const byColumn = new Map<string, { eq?: ListCondition["value"]; gte?: Date; lte?: Date }>();
    for (const condition of list.conditions) {
        const entry = byColumn.get(condition.column) ?? {};
        if (condition.op === "eq") entry.eq = condition.value;
        else if (condition.op === "gte") entry.gte = condition.value as Date;
        else entry.lte = condition.value as Date;
        byColumn.set(condition.column, entry);
    }
    const filters: Record<string, any> = {};
    for (const [column, entry] of byColumn) {
        if (entry.eq !== undefined) filters[column] = entry.eq;
        else if (entry.gte !== undefined && entry.lte !== undefined) filters[column] = Between(entry.gte, entry.lte);
        else filters[column] = entry.gte !== undefined ? MoreThanOrEqual(entry.gte) : LessThanOrEqual(entry.lte as Date);
    }
    const bases: FindOptionsWhere<any>[] = base === undefined ? [{}] : (Array.isArray(base) ? (base.length > 0 ? base : [{}]) : [base]);
    const searches: Array<Record<string, any>> = list.q === null ? [{}] : list.search.map(column => ({ [column]: Like(likePattern(list.q as string)) }));
    const merged = bases.flatMap(one => searches.map(search => ({ ...one, ...filters, ...search })));
    const nothing = list.q === null && list.conditions.length === 0;
    if (nothing) return base;
    return merged.length === 1 ? merged[0] : merged;
}

/** FindManyOptions of the route ([options]) with the order and the where of [list]. */
export function withListQuery<T extends { where?: any; order?: any }>(options: T | null | undefined, list: ListQuery): T {
    const merged: any = { ...(options ?? {}) };
    const where = listWhere(merged.where, list);
    if (where !== undefined) merged.where = where;
    const order = listOrder(list);
    if (order !== undefined) merged.order = { ...order };
    return merged;
}

//*************************************** */
//   TypeORM query builders (the lists that build their own query)
//*************************************** */

/**
 * Adds the filters, the search and the order of [list] to [query] (whose main table has the alias [alias]). The values are
 * named parameters; the column names come from the spec. Without a sort in [list] the order of the query stays.
 */
export function applyListQuery<T extends object>(query: SelectQueryBuilder<T>, alias: string, list: ListQuery): SelectQueryBuilder<T> {
    // Every name is checked (plain identifier) and quoted; the SQL texts are made here, before the calls, so each call gets a finished text
    const column = (name: string) => `${assertIdentifier(alias)}.${assertIdentifier(name)}`;
    const operators = { eq: "=", gte: ">=", lte: "<=" };
    list.conditions.forEach((condition, index) => {
        const text = `${column(condition.column)} ${operators[condition.op]} :listValue${index}`;
        query.andWhere(text, { [`listValue${index}`]: condition.value });
    });
    if (list.q !== null && list.search.length > 0) {
        const likes = list.search.map(name => `${column(name)} LIKE :listSearch`);
        query.andWhere(new Brackets(group => likes.forEach(like => group.orWhere(like))));
        query.setParameter("listSearch", likePattern(list.q));
    }
    if (list.sort) {
        const text = column(list.sort.column);
        query.orderBy(text, list.sort.order === "desc" ? "DESC" : "ASC");
    }
    return query;
}
//*************************************** */
//   SQL (the lists that run their own query)

//*************************************** */

/** The pieces of a hand-written query: " AND ..." for its WHERE, its parameters and " ORDER BY ...". Values are "?" parameters. */
export function listSql(list: ListQuery, alias: string = ""): { where: string; params: unknown[]; orderBy: string } {
    const prefix = alias === "" ? "" : `${assertIdentifier(alias)}.`;
    const column = (name: string) => `${prefix}\`${assertIdentifier(name)}\``;
    const parts: string[] = [];
    const params: unknown[] = [];
    for (const condition of list.conditions) {
        parts.push(`${column(condition.column)} ${condition.op === "eq" ? "=" : condition.op === "gte" ? ">=" : "<="} ?`);
        params.push(typeof condition.value === "boolean" ? (condition.value ? 1 : 0) : condition.value);
    }
    if (list.q !== null && list.search.length > 0) {
        parts.push(`(${list.search.map(name => `${column(name)} LIKE ?`).join(" OR ")})`);
        list.search.forEach(() => params.push(likePattern(list.q as string)));
    }
    return {
        where: parts.map(part => ` AND ${part}`).join(""),
        params,
        orderBy: list.sort ? ` ORDER BY ${column(list.sort.column)} ${list.sort.order === "desc" ? "DESC" : "ASC"}` : "",
    };
}

//*************************************** */
//   Rows already in memory (the roles, the catalogs)
//*************************************** */

/** The rows of [rows] that [list] keeps, in its order (a list that is small and already loaded). Values are compared as the row holds them. */
export function listRows<T extends Record<string, any>>(rows: T[], list: ListQuery): T[] {
    const needle = list.q?.toLowerCase() ?? null;
    let kept = rows.filter(row => {
        if (needle !== null && !list.search.some(name => String(row[name] ?? "").toLowerCase().includes(needle))) return false;
        return list.conditions.every(condition => {
            const value = row[condition.column];
            if (condition.op === "eq") return value === condition.value || String(value) === String(condition.value);
            const time = new Date(value).getTime();
            const limit = (condition.value as Date).getTime();
            return Number.isFinite(time) && (condition.op === "gte" ? time >= limit : time <= limit);
        });
    });
    if (list.sort) {
        const { column, order } = list.sort;
        const direction = order === "desc" ? -1 : 1;
        kept = [...kept].sort((a, b) => {
            const left = a[column];
            const right = b[column];
            if (left === right) return 0;
            if (left === null || left === undefined) return 1;
            if (right === null || right === undefined) return -1;
            return (typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right))) * direction;
        });
    }
    return kept;
}

/**
 * The answer of a list that is already in memory (the roles, the plans, the coupons): the rows [list] keeps, in its
 * order, and the pagination block with the total. As in 2.0 every row is answered unless the client sends ?size= (then
 * ?page= and ?size= cut the list, with the same limits of every get_all).
 */
export function pageInMemory<T extends Record<string, any>>(rows: T[], list: ListQuery, query: Record<string, unknown> | undefined,
                                                           maxSize: number): { rows: T[]; pagination: { total: number; page: number; size: number; total_pages: number } } {
    const kept = listRows(rows, list);
    const requestedSize = parseInt(String(query?.size ?? ""), 10);
    if (!Number.isFinite(requestedSize) || requestedSize <= 0) {
        return { rows: kept, pagination: { total: kept.length, page: 1, size: kept.length, total_pages: kept.length > 0 ? 1 : 0 } };
    }
    const size = Math.min(maxSize, requestedSize);
    const requestedPage = parseInt(String(query?.page ?? ""), 10);
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    return { rows: kept.slice((page - 1) * size, page * size), pagination: { total: kept.length, page, size, total_pages: Math.ceil(kept.length / size) } };
}

//*************************************** */
//   The OpenAPI document
//*************************************** */

/** The query parameters [spec] adds to the operation of a list (the OpenAPI document and the clients read them). */
export function listQueryParameters(spec: ListSpec): Record<string, Record<string, any>> {
    const parameters: Record<string, Record<string, any>> = {
        sort: { type: "string", enum: [...spec.sort], description: "The column to sort by" },
        order: { type: "string", enum: ["asc", "desc"], description: "The direction of the sort" },
    };
    if ((spec.search ?? []).length > 0) {
        parameters.q = { type: "string", maxLength: MAX_TEXT, description: `Text searched in: ${(spec.search ?? []).join(", ")}` };
    }
    for (const [column, kind] of Object.entries(spec.filters ?? {})) {
        if (kind === "date") {
            parameters[`${column}_from`] = { type: "string", format: "date-time", description: `${column} from this date (included)` };
            parameters[`${column}_to`] = { type: "string", format: "date-time", description: `${column} up to this date (included)` };
        } else {
            parameters[column] = { type: kind === "number" ? "number" : kind === "bool" ? "boolean" : "string", description: `Only the rows whose ${column} is this value` };
        }
    }
    return parameters;
}

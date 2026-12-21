import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { ConstLogs } from "@TenshiJS/consts/Const";

/*
    Phase 4, step 7: the logs of the platform (table logs) for the Logs screen of the super admin: search by dates, level, text
    and person, the newest first. Each row says its level in one word, the message, who it was about (name and email, never only
    an id) and, apart, its technical details (the method, the class, the status, the address, the device, the data).

    The level comes from the type and the HTTP status of the row (the table has no column for it):
      error    the type ERROR (or an answer that the server could not give: SERVICE_UNAVAILABLE...), or a status 500 or more
      warning  the type WARN, a refusal (UNAUTHORIZED, FORBIDDEN, NOT_FOUND, VALIDATIONS...) or a status from 400 to 499
      info     everything else (a login, a job, a success)
*/

export type LogLevel = "error" | "warning" | "info";
export const LOG_LEVELS: readonly LogLevel[] = ["error", "warning", "info"];

const ERROR_TYPES = ["ERROR", "SERVICE_UNAVAILABLE", "BAD_GATEWAY", "AI_UNAVAILABLE"];
const WARNING_TYPES = ["WARN", "WARNING", "NOT_FOUND", "UNAUTHORIZED", "FORBIDDEN", "CONFLICT", "VALIDATIONS", "TOO_MANY_REQUESTS",
    "REGEX", "UNPROCESSABLE_ENTITY", "PAYMENT_REQUIRED"];

export class LogSearchError extends RuleError<"invalid_date" | "invalid_level"> {}

/** The level of a row (the same rule as the SQL of the filter). */
export function logLevelOf(row: { type?: string | null; https?: number | null }): LogLevel {
    const type = String(row.type ?? "").toUpperCase();
    const status = row.https === null || row.https === undefined ? null : Number(row.https);
    if (ERROR_TYPES.includes(type) || (status !== null && status >= 500)) return "error";
    if (WARNING_TYPES.includes(type) || (status !== null && status >= 400 && status < 500)) return "warning";
    return "info";
}

const isError = "(UPPER(COALESCE(l.type, '')) IN (?) OR COALESCE(l.https, 0) >= 500)";
const isWarning = "(UPPER(COALESCE(l.type, '')) IN (?) OR (COALESCE(l.https, 0) >= 400 AND COALESCE(l.https, 0) < 500))";

/** The SQL of a level, and its values. */
function levelWhere(level: LogLevel): { sql: string; values: unknown[] } {
    if (level === "error") return { sql: isError, values: [ERROR_TYPES] };
    if (level === "warning") return { sql: `NOT ${isError} AND ${isWarning}`, values: [ERROR_TYPES, WARNING_TYPES] };
    return { sql: `NOT ${isError} AND NOT ${isWarning}`, values: [ERROR_TYPES, WARNING_TYPES] };
}

export interface LogFilters {
    from: Date | null;
    to: Date | null;
    level: LogLevel | null;
    /** A text in the message, the method, the class or the action */
    text: string | null;
    /** Beginnings of messages that count as found too: the screen says some messages in the words of the person, who searches those words */
    starts: string[];
    /** An email or a name (or a part of them) or a user id */
    person: string | null;
    /** Also the automatic tasks that ended well: they run every minute and bury everything else */
    routine: boolean;
}

export interface LogRow {
    id: number;
    created_date: Date;
    level: LogLevel;
    message: string;
    person: { id: string; name: string; email: string } | null;
    details: {
        method: string | null;
        class: string | null;
        action: string | null;
        type: string | null;
        status: number | null;
        ip_address: string | null;
        environment: string | null;
        platform: string | null;
        device: string | null;
        data: string | null;
        user_id: string | null;
    };
}

/** "2026-12-20" is the whole day: as a "to" it ends at the end of that day. */
export function readLogDate(value: unknown, end: boolean): Date | null {
    if (typeof value !== "string" || value.trim() === "") return null;
    const raw = value.trim();
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const date = new Date(dayOnly ? `${raw}T${end ? "23:59:59.999" : "00:00:00.000"}Z` : raw);
    if (Number.isNaN(date.getTime())) throw new LogSearchError("invalid_date", "from and to are dates (2026-12-20) or moments (ISO 8601)");
    return date;
}

export function readLogLevel(value: unknown): LogLevel | null {
    if (value === undefined || value === null || value === "") return null;
    if (!(LOG_LEVELS as readonly unknown[]).includes(value)) throw new LogSearchError("invalid_level", "level is error, warning or info");
    return value as LogLevel;
}

const like = (text: string): string => `%${text.replace(/[\\%_]/g, character => `\\${character}`)}%`;

const LOG_FROM = "FROM logs l LEFT JOIN users u ON u.id = l.user_id";

export class LogSearchService {

    async search(filters: LogFilters, page: number, size: number): Promise<{ rows: LogRow[]; total: number }> {
        const where: string[] = [];
        const values: unknown[] = [];
        if (filters.from !== null) { where.push("l.created_date >= ?"); values.push(filters.from); }
        if (filters.to !== null) { where.push("l.created_date <= ?"); values.push(filters.to); }
        if (filters.level !== null) {
            const level = levelWhere(filters.level);
            where.push(level.sql);
            values.push(...level.values);
        }
        if (filters.text !== null) {
            const starts = filters.starts.map(() => " OR l.message LIKE ?").join("");
            where.push(`(l.message LIKE ? OR l.method LIKE ? OR l.class LIKE ? OR l.action LIKE ?${starts})`);
            values.push(...Array(4).fill(like(filters.text)), ...filters.starts.map(start => like(start).slice(1)));
        }
        if (filters.person !== null) {
            // An email or a name (or a part of them) finds the person; anything else is the id the row keeps
            where.push("(l.user_id = ? OR u.email LIKE ? OR CONCAT_WS(' ', u.first_name, u.last_name) LIKE ?)");
            values.push(filters.person, like(filters.person), like(filters.person));
        }
        if (!filters.routine) {
            where.push("NOT (COALESCE(l.type, '') = ? AND COALESCE(l.https, 200) < 400)");
            values.push(ConstLogs.JOB);
        }
        // Every piece of WHERE is fixed text of this method; the values go as parameters
        const WHERE = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
        const dataSource = await Database.getInstance();
        const [counted] = await dataSource.query(`SELECT COUNT(*) AS total ${LOG_FROM}${WHERE}`, values);
        const rows: any[] = await dataSource.query(
            "SELECT l.id, l.created_date, l.type, l.https, l.message, l.method, l.class, l.action, l.ip_address, l.environment, l.platform, " +
            `l.device_information, l.data, l.user_id, u.email AS person_email, u.first_name AS person_first, u.last_name AS person_last ${LOG_FROM}${WHERE} ` +
            "ORDER BY l.id DESC LIMIT ? OFFSET ?",
            [...values, Number(size), (Number(page) - 1) * Number(size)]);
        return { rows: rows.map(rowOf), total: Number(counted?.total ?? 0) };
    }
}

function rowOf(row: any): LogRow {
    const status = row.https === null || row.https === undefined ? null : Number(row.https);
    return {
        id: Number(row.id),
        created_date: row.created_date,
        level: logLevelOf({ type: row.type, https: status }),
        message: String(row.message ?? ""),
        person: row.person_email ? {
            id: String(row.user_id),
            name: [row.person_first, row.person_last].filter(Boolean).join(" "),
            email: String(row.person_email),
        } : null,
        details: {
            method: row.method ?? null, class: row.class ?? null, action: row.action ?? null, type: row.type ?? null, status,
            ip_address: row.ip_address ?? null, environment: row.environment ?? null, platform: row.platform ?? null,
            device: row.device_information ?? null, data: row.data ?? null, user_id: row.user_id ?? null,
        },
    };
}

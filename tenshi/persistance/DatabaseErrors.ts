import { maskSecretsForLog } from "tenshi/utils/httpUtils";

/** The part of the configuration the messages use (never the password). */
export interface DatabaseTarget {
    TYPE: string;
    HOST: string;
    PORT: number;
    USER: string;
    NAME: string;
}

/** An error of the database start with a message a person can act on. */
export class DatabaseStartupError extends Error {
    /** The driver code of the original error (ECONNREFUSED, ER_BAD_DB_ERROR...) */
    public readonly code: string | null;
    /** What happened, in one word: unreachable, missing_database, access_denied, pending_migrations, other */
    public readonly reason: DatabaseFailureReason;

    constructor(message: string, reason: DatabaseFailureReason, code: string | null = null) {
        super(message);
        this.name = "DatabaseStartupError";
        this.reason = reason;
        this.code = code;
    }
}

export type DatabaseFailureReason =
    "unreachable" | "missing_database" | "access_denied" | "pending_migrations" | "vector_unsupported" | "other";

const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "ECONNRESET", "EAI_AGAIN", "PROTOCOL_CONNECTION_LOST"]);

/** Whether the error says the database (schema) does not exist. */
export function isMissingDatabaseError(error: any): boolean {
    return error?.code === "ER_BAD_DB_ERROR" || Number(error?.errno) === 1049;
}

/**
 * Turns a connection error of the driver into a DatabaseStartupError with the next step.
 * Only the host, port, user and database names appear: never the password or the parameters.
 */
export function explainDatabaseError(error: any, db: DatabaseTarget): DatabaseStartupError {
    if (error instanceof DatabaseStartupError) {
        return error;
    }
    const code: string | null = typeof error?.code === "string" ? error.code : null;
    const where = `${db.HOST}:${db.PORT}`;

    if (code !== null && UNREACHABLE_CODES.has(code)) {
        return new DatabaseStartupError(
            `Cannot reach the database server at ${where} (${code}). Is ${db.TYPE} running, and are DB.HOST and DB.PORT right?`,
            "unreachable", code);
    }
    if (isMissingDatabaseError(error)) {
        return new DatabaseStartupError(
            `The database "${db.NAME}" does not exist on ${where}. Run "npm run setup" to create it ` +
            `(the user "${db.USER}" needs the CREATE privilege), or create it yourself: ` +
            `CREATE DATABASE \`${db.NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
            "missing_database", code);
    }
    if (code === "ER_ACCESS_DENIED_ERROR" || Number(error?.errno) === 1045) {
        return new DatabaseStartupError(
            `Access denied for the user "${db.USER}" on ${where}: check DB.USER and DB.PASSWORD (or TENSHI_DB_USER / TENSHI_DB_PASSWORD).`,
            "access_denied", code);
    }
    if (code === "ER_DBACCESS_DENIED_ERROR" || Number(error?.errno) === 1044) {
        // The server gives this answer also when the database does not exist and the user cannot see it
        return new DatabaseStartupError(
            `The user "${db.USER}" cannot open the database "${db.NAME}" on ${where}: it does not exist, or the user has no rights on it. ` +
            `Run "npm run setup" (it creates the database when the user may), or ask an administrator: ` +
            `CREATE DATABASE \`${db.NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL PRIVILEGES ON \`${db.NAME}\`.* TO '${db.USER}'@'%';`,
            "access_denied", code);
    }

    const text = maskSecretsForLog(String(error?.message ?? error));
    return new DatabaseStartupError(`Could not use the database "${db.NAME}" on ${where}${code ? ` (${code})` : ""}: ${text}`, "other", code);
}

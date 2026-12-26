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
    /** The driver code of the original error (ECONNREFUSED, ER_BAD_DB_ERROR, 3D000, ELOGIN...) */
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

/** The last three are the names SQL Server's driver gives to a server that does not answer. */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "ECONNRESET", "EAI_AGAIN", "PROTOCOL_CONNECTION_LOST",
    "ESOCKET", "ETIMEOUT", "EINSTLOOKUP"]);

/** The families of engines of DB.TYPE: MariaDB and MySQL speak the same language. */
export type DatabaseFamily = "mysql" | "postgres" | "mssql";

export function databaseFamily(type: string): DatabaseFamily {
    return type === "postgres" || type === "mssql" ? type : "mysql";
}

/** The SQL that creates the database of [db] and gives it to its user, for the person who administers the server. */
export function createDatabaseAdvice(db: Pick<DatabaseTarget, "TYPE" | "NAME" | "USER">, withRights: boolean = true): string {
    switch (databaseFamily(db.TYPE)) {
        case "postgres":
            return `CREATE DATABASE "${db.NAME}" ${withRights ? `OWNER "${db.USER}" ` : ""}ENCODING 'UTF8' TEMPLATE template0;`;
        case "mssql":
            return `CREATE DATABASE [${db.NAME}]; ALTER DATABASE [${db.NAME}] SET READ_COMMITTED_SNAPSHOT ON;` +
                (withRights ? ` USE [${db.NAME}]; CREATE USER [${db.USER}] FOR LOGIN [${db.USER}]; ALTER ROLE db_owner ADD MEMBER [${db.USER}];` : "");
        default:
            return `CREATE DATABASE \`${db.NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;` +
                (withRights ? ` GRANT ALL PRIVILEGES ON \`${db.NAME}\`.* TO '${db.USER}'@'%';` : "");
    }
}

/** What the user of the database needs to create it, in the words of each engine. */
const CREATE_RIGHT: Record<DatabaseFamily, string> = {
    mysql: "the CREATE privilege", postgres: "the CREATEDB attribute", mssql: "the permission CREATE ANY DATABASE",
};

/** The number SQL Server gives to an error (4060, 18456...), wherever the driver left it. */
function sqlServerNumber(error: any): number {
    return Number(error?.number ?? error?.originalError?.number ?? error?.driverError?.number ?? error?.originalError?.info?.number);
}

/** SQL Server refuses the login of a database that does not exist with the same words as one without rights: "Cannot open database". */
function cannotOpenDatabase(error: any): boolean {
    return sqlServerNumber(error) === 4060 || /Cannot open database/i.test(String(error?.message ?? ""));
}

/** Whether the error says the database (schema) does not exist. */
export function isMissingDatabaseError(error: any): boolean {
    return error?.code === "ER_BAD_DB_ERROR" || Number(error?.errno) === 1049 || error?.code === "3D000";
}

/** Whether the error says the user has no right to create or open the database (not that its password is wrong). */
export function isMissingRightError(error: any): boolean {
    return error?.code === "ER_DBACCESS_DENIED_ERROR" || error?.code === "ER_ACCESS_DENIED_ERROR" || Number(error?.errno) === 1044 ||
        error?.code === "42501" || [262, 916].includes(sqlServerNumber(error));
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
            `(the user "${db.USER}" needs ${CREATE_RIGHT[databaseFamily(db.TYPE)]}), or create it yourself: ${createDatabaseAdvice(db, false)}`,
            "missing_database", code);
    }
    if (cannotOpenDatabase(error)) {
        return new DatabaseStartupError(
            `SQL Server cannot open the database "${db.NAME}" on ${where} for the user "${db.USER}": it does not exist, or the user has no rights on it. ` +
            `Run "npm run setup" (it creates the database when the user may), or ask an administrator: ${createDatabaseAdvice(db)}`,
            "missing_database", code);
    }
    if (code === "28P01" || code === "28000") {
        // 28000 is also "no pg_hba.conf entry": the server does not take this user from this address
        return new DatabaseStartupError(
            `Access denied for the user "${db.USER}" on ${where}: check DB.USER and DB.PASSWORD (or TENSHI_DB_USER / TENSHI_DB_PASSWORD)` +
            `${code === "28000" ? ", that the role may log in (LOGIN), and that pg_hba.conf accepts this computer" : ""}.`,
            "access_denied", code);
    }
    if (code === "ELOGIN" || sqlServerNumber(error) === 18456) {
        // SQL Server never says which one it was: the password, or a database that is not there
        return new DatabaseStartupError(
            `Access denied for the user "${db.USER}" on ${where}: check DB.USER and DB.PASSWORD (or TENSHI_DB_USER / TENSHI_DB_PASSWORD), ` +
            `and that the server accepts SQL Server logins (mixed mode). If they are right, the database "${db.NAME}" may not exist yet: run "npm run setup".`,
            "access_denied", code);
    }
    if (code === "42501") {
        return new DatabaseStartupError(
            `The user "${db.USER}" has no rights in the database "${db.NAME}" on ${where} (since PostgreSQL 15 only its owner creates tables). ` +
            `Ask an administrator: ALTER DATABASE "${db.NAME}" OWNER TO "${db.USER}";`,
            "access_denied", code);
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
            createDatabaseAdvice(db),
            "access_denied", code);
    }

    const text = maskSecretsForLog(String(error?.message ?? error));
    return new DatabaseStartupError(`Could not use the database "${db.NAME}" on ${where}${code ? ` (${code})` : ""}: ${text}`, "other", code);
}

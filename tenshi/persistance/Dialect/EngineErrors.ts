/*
    Gives an error of PostgreSQL or SQL Server the code and the number it has in MySQL (ER_DUP_ENTRY, 1062), so the code that expects a
    repeated value or a deadlock has one way to ask for it. The code of the engine stays in engineCode.
*/
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";

type MySqlError = [code: string, errno: number];

const DUPLICATE: MySqlError = ["ER_DUP_ENTRY", 1062];
const CHILD_ROWS: MySqlError = ["ER_ROW_IS_REFERENCED_2", 1451];
const NO_PARENT: MySqlError = ["ER_NO_REFERENCED_ROW_2", 1452];
const EMPTY_VALUE: MySqlError = ["ER_BAD_NULL_ERROR", 1048];
const TOO_LONG: MySqlError = ["ER_DATA_TOO_LONG", 1406];
const CHECK: MySqlError = ["ER_CHECK_CONSTRAINT_VIOLATED", 3819];
const DEADLOCK: MySqlError = ["ER_LOCK_DEADLOCK", 1213];
const LOCK_WAIT: MySqlError = ["ER_LOCK_WAIT_TIMEOUT", 1205];
const NO_TABLE: MySqlError = ["ER_NO_SUCH_TABLE", 1146];
const NO_COLUMN: MySqlError = ["ER_BAD_FIELD_ERROR", 1054];
const BAD_VALUE: MySqlError = ["ER_TRUNCATED_WRONG_VALUE", 1292];
const TOO_SLOW: MySqlError = ["ER_QUERY_TIMEOUT", 3024];

const POSTGRES: Record<string, MySqlError> = {
    "23505": DUPLICATE, "23502": EMPTY_VALUE, "22001": TOO_LONG, "40P01": DEADLOCK, "40001": DEADLOCK, "55P03": LOCK_WAIT, "42P01": NO_TABLE, "42703": NO_COLUMN,
    "22P02": BAD_VALUE, "22007": BAD_VALUE, "22008": BAD_VALUE, "22003": BAD_VALUE, "57014": TOO_SLOW
};
const SQL_SERVER: Record<number, MySqlError> = {
    2601: DUPLICATE, 2627: DUPLICATE, 515: EMPTY_VALUE, 2628: TOO_LONG, 8152: TOO_LONG, 1205: DEADLOCK, 1222: LOCK_WAIT, 208: NO_TABLE, 4902: NO_TABLE, 207: NO_COLUMN,
    241: BAD_VALUE, 245: BAD_VALUE, 248: BAD_VALUE, 8114: BAD_VALUE, 8115: BAD_VALUE
};

function mysqlErrorOf(engine: TranslatedEngine, driver: any): MySqlError | null {
    const text = String(driver?.message ?? "");
    if (engine === "postgres") {
        if (driver?.code === "23503") return /is not present in table/.test(String(driver?.detail ?? "")) ? NO_PARENT : CHILD_ROWS;
        // The length of a text is a rule of its column (CK_table_column)
        if (driver?.code === "23514") return /^CK_/.test(String(driver?.constraint ?? "")) ? TOO_LONG : CHECK;
        return POSTGRES[driver?.code] ?? null;
    }
    if (driver?.number === 547) return /REFERENCE constraint/.test(text) && !/FOREIGN KEY constraint/.test(text) ? CHILD_ROWS : /FOREIGN KEY/.test(text) ? NO_PARENT : CHECK;
    if (driver?.code === "ETIMEOUT") return TOO_SLOW;
    return SQL_SERVER[driver?.number] ?? null;
}

/** The same error with the code of MySQL. */
export function asMySqlError(engine: TranslatedEngine, error: any): any {
    const driver = error?.driverError ?? error;
    if (driver?.engineCode !== undefined) return error;
    // Only an administrator of the server installs pgvector: the message says what to ask for
    const extension = engine === "postgres" ? /^permission denied to create extension "(\w+)"$/.exec(String(driver?.message ?? ""))?.[1] : undefined;
    if (extension !== undefined) {
        error.message = `${driver.message}. An administrator of the server runs this once in this database, and then you repeat the command: ` +
            `CREATE EXTENSION IF NOT EXISTS ${extension};`;
        return error;
    }
    const found = mysqlErrorOf(engine, driver);
    if (found === null) return error;
    const engineCode = driver.code === "EREQUEST" ? driver.number : driver.code;
    const index = engine === "postgres" ? driver.constraint : /(?:unique index|KEY constraint) '([^']+)'/.exec(String(driver.message))?.[1];
    for (const target of new Set([error, driver])) {
        target.engineCode = engineCode;
        target.code = found[0];
        target.errno = found[1];
        if (found === DUPLICATE) target.sqlMessage = `Duplicate entry for key '${index ?? ""}'`;
    }
    return error;
}

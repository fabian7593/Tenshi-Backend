/*
    What each engine needs before Tenshi can work on it: its version and the settings of the database. The setup stops when the
    version is too old, and `npm run doctor` says what is missing. MariaDB and MySQL need nothing here.
*/
import type { DataSource } from "typeorm";
import { DatabaseFamily, databaseFamily } from "tenshi/persistance/DatabaseErrors";

/** The oldest version Tenshi works on, and how each engine says its own. The name of 16 is "2022". */
export const MINIMUM_VERSION: Readonly<Record<Exclude<DatabaseFamily, "mysql">, { major: number; name: string; sql: string }>> = Object.freeze({
    postgres: { major: 14, name: "PostgreSQL 14", sql: "SELECT current_setting('server_version_num') AS version_number" },
    mssql: { major: 16, name: "SQL Server 2022", sql: "SELECT CAST(SERVERPROPERTY('ProductMajorVersion') AS int) AS [version_number]" },
});

type Query = (sql: string) => Promise<any[]>;

/** The message when the server is older than the minimum of its engine; null when it is fine (or the engine has no minimum here). */
export async function engineVersionProblem(type: string, query: Query): Promise<string | null> {
    const family = databaseFamily(type);
    if (family === "mysql") return null;
    const minimum = MINIMUM_VERSION[family];
    const found = Number((await query(minimum.sql))[0]?.version_number);
    // PostgreSQL counts 140005 for 14.5
    const major = family === "postgres" ? Math.floor(found / 10000) : found;
    return Number.isFinite(major) && major < minimum.major
        ? `the server is too old (version ${major}): Tenshi needs ${minimum.name} or newer` : null;
}

/** What is missing in the database itself, each one with the statement that repairs it. Empty = nothing. */
export async function engineSettingProblems(dataSource: DataSource): Promise<string[]> {
    const query: Query = sql => dataSource.query(sql);
    const family = databaseFamily(String(dataSource.options.type));
    if (family === "postgres") {
        const rows = await query("SELECT extname AS name FROM pg_extension WHERE extname = 'citext'");
        return rows.length > 0 ? [] : [
            "the extension citext is missing, so two emails that only differ in a capital letter would be two accounts. " +
            "The owner of the database runs: CREATE EXTENSION IF NOT EXISTS citext;",
        ];
    }
    if (family === "mssql") {
        const [row] = await query(
            "SELECT name AS database_name, collation_name, CAST(is_read_committed_snapshot_on AS int) AS snapshot_on FROM [sys].[databases] WHERE name = DB_NAME()");
        const problems: string[] = [];
        if (Number(row?.snapshot_on) !== 1) {
            problems.push("READ_COMMITTED_SNAPSHOT is off, so who reads waits for who writes. With the application stopped, run: " +
                `ALTER DATABASE [${row?.database_name}] SET READ_COMMITTED_SNAPSHOT ON;`);
        }
        if (/_(CS|BIN|BIN2)(_|$)/i.test(String(row?.collation_name ?? ""))) {
            problems.push(`its collation (${row.collation_name}) tells capital letters apart, so two emails that only differ in one would be two accounts. ` +
                "Use a database with a collation that ends in CI_AS, like the one npm run setup creates");
        }
        return problems;
    }
    return [];
}

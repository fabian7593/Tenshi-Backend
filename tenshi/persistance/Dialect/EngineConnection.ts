/*
    Puts the translator on the connection of PostgreSQL and SQL Server: every statement written in the dialect of Tenshi (MySQL/MariaDB),
    in a migration, a repository or a project, is written for the engine, and its answer and its errors come back as MySQL gives them
    (affectedRows, insertId, ER_DUP_ENTRY...). What TypeORM builds is already for the engine and goes on as it is.
    With MariaDB and MySQL nothing here runs.
*/
import { DataSource, MssqlParameter, QueryRunner } from "typeorm";
import { DateUtils } from "typeorm/util/DateUtils";
import { NativeSqlError, SqlToken, isSign, isWord, readTokens } from "tenshi/persistance/Dialect/SqlTokens";
import { SqlValues, TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";
import { SqlStatements, TableFacts, TranslatedStatement } from "tenshi/persistance/Dialect/SqlStatements";
import { SqlSchema, TOUCHED } from "tenshi/persistance/Dialect/SqlSchema";
import { asMySqlError } from "tenshi/persistance/Dialect/EngineErrors";

type Run = (sql: string, params?: any[], structured?: boolean) => Promise<any>;

/** The engine when its SQL is translated; null for MariaDB, MySQL and the ones Tenshi does not know. */
export function translatedEngine(type: unknown): TranslatedEngine | null {
    return type === "postgres" || type === "mssql" ? type : null;
}

/** What a driver asks about itself: it is already SQL of the engine. */
const OF_THE_DRIVER = /^\s*(SELECT \* FROM current_(schema|database)\(\)|SELECT version\(\)|SHOW (?!COLUMNS)|START |BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE |EXEC|DECLARE|SET (?!FOREIGN_KEY_CHECKS)|CREATE EXTENSION|COMMENT |DO |DBCC |IF )/i;

const EMPTY: TableFacts = { columns: [], identity: null, touched: [], uniques: [] };
const MAX_REMEMBERED = 3000;

/** The tokens of the statements that were already read. */
const remembered = new Map<string, SqlToken[] | null>();

function tokensOf(sql: string): SqlToken[] | null {
    let tokens = remembered.get(sql);
    if (tokens === undefined) {
        try {
            // A procedure is not made on these engines: its body, in the language of MySQL, is not read
            const text = /^\s*(CREATE|DROP)\s+PROCEDURE\b/i.test(sql) ? "DROP PROCEDURE tenshi" : sql;
            tokens = OF_THE_DRIVER.test(text) ? null : SqlStatements.catalogNames(readTokens(text));
        } catch (error) {
            if (!(error instanceof NativeSqlError)) throw error;
            tokens = null;
        }
        if (remembered.size >= MAX_REMEMBERED) remembered.clear();
        remembered.set(sql, tokens);
    }
    return tokens;
}

/** The statements of the engine for one of MySQL, without running it (also for the tests and to see what the engine gets). */
export function translateSql(engine: TranslatedEngine, sql: string, params: readonly any[] = [], facts: TableFacts = EMPTY): Array<TranslatedStatement & { params: any[] }> {
    const tokens = tokensOf(sql);
    if (tokens === null) return [{ sql, params: [...params], kind: "rows" }];
    const values = new SqlValues(engine, params);
    const writer = new SqlSchema(engine, values);
    const ready = (statement: TranslatedStatement): Array<TranslatedStatement & { params: any[] }> => [{ ...statement, params: values.list }];
    const first = tokens[0]?.upper;
    if (first === "INSERT") return ready(writer.insert(tokens, facts));
    if (first === "UPDATE") return ready(writer.update(tokens, facts));
    if (first === "DELETE") return ready(writer.delete(tokens));
    if (first === "SELECT" || first === "WITH" || isSign(tokens[0], "(")) return ready({ kind: "rows", sql: writer.select(tokens) });
    if (first === "SHOW" && isWord(tokens[1], "COLUMNS")) return ready({ kind: "rows", sql: writer.showColumns(tokens) });
    const schema = writer.schema(tokens);
    if (schema !== null) return schema.map(text => ({ sql: text, params: [], kind: "write" as const }));
    return [{ sql, params: [...params], kind: "rows" }];
}

/** What the translator remembers of one connection to a database. */
class EngineSession {
    private readonly facts = new Map<string, TableFacts>();
    constructor(readonly engine: TranslatedEngine, readonly driver: any) {}

    forget(): void { this.facts.clear(); }

    async hasTable(table: string, run: Run): Promise<boolean> {
        const sql = this.engine === "postgres" ? "SELECT to_regclass(quote_ident($1)) IS NOT NULL AS there" : "SELECT CASE WHEN OBJECT_ID(QUOTENAME(@0), 'U') IS NULL THEN 0 ELSE 1 END AS there";
        return Boolean(Number((await run(sql, [table]))[0].there));
    }

    /** The columns and the unique indexes of a table. */
    async factsOf(table: string, run: Run): Promise<TableFacts> {
        const known = this.facts.get(table);
        if (known) return known;
        const facts = this.engine === "postgres" ? await this.postgresFacts(table, run) : await this.sqlServerFacts(table, run);
        if (facts.columns.length > 0) this.facts.set(table, facts);
        return facts;
    }

    private async postgresFacts(table: string, run: Run): Promise<TableFacts> {
        const [row] = await run(
            "SELECT (SELECT json_agg(json_build_object('name', a.attname, 'identity', a.attidentity <> '' OR COALESCE(pg_get_expr(d.adbin, d.adrelid), '') LIKE 'nextval(%', " +
            `'touched', COALESCE(col_description(a.attrelid, a.attnum), '') = '${TOUCHED}') ORDER BY a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum ` +
            "WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns, (SELECT json_agg(u.names) FROM (SELECT (SELECT json_agg(a.attname ORDER BY k.place) " +
            "FROM unnest(x.indkey::int2[]) WITH ORDINALITY AS k(number, place) JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.number) AS names FROM pg_index x " +
            "WHERE x.indrelid = t.oid AND x.indisunique) u) AS uniques FROM pg_class t WHERE t.oid = to_regclass($1)", [`"${table.replace(/"/g, "\"\"")}"`]);
        return row ? this.collect(row.columns ?? [], row.uniques ?? []) : EMPTY;
    }

    private async sqlServerFacts(table: string, run: Run): Promise<TableFacts> {
        const name = `[${table.replace(/\]/g, "]]")}]`;
        const columns = await run("SELECT c.name AS [name], c.is_identity AS [identity], CASE WHEN d.name LIKE @1 THEN 1 ELSE 0 END AS [touched] FROM sys.columns c " +
            "LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id WHERE c.object_id = OBJECT_ID(@0) ORDER BY c.column_id", [name, `DF_${TOUCHED}%`]);
        const keys = await run("SELECT i.name AS [index], c.name AS [column] FROM sys.indexes i JOIN sys.index_columns k ON k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0 " +
            "JOIN sys.columns c ON c.object_id = k.object_id AND c.column_id = k.column_id WHERE i.object_id = OBJECT_ID(@0) AND i.is_unique = 1 ORDER BY i.index_id, k.key_ordinal", [name]);
        const uniques = new Map<string, string[]>();
        for (const key of keys) uniques.set(key.index, [...(uniques.get(key.index) ?? []), key.column]);
        return this.collect(columns, [...uniques.values()]);
    }

    private collect(columns: any[], uniques: string[][]): TableFacts {
        return {
            columns: columns.map(column => column.name),
            identity: columns.find(column => Boolean(column.identity))?.name ?? null,
            touched: columns.filter(column => Boolean(column.touched)).map(column => column.name),
            uniques
        };
    }
}

/** The locks with a name of one connection (GET_LOCK): pg_try_advisory_lock, or sp_getapplock in a transaction of its own. */
class NamedLocks {
    private readonly held = new Map<string, any>();
    constructor(private readonly session: EngineSession, private readonly run: Run) {}

    async take(name: string, seconds: number): Promise<number> {
        const until = Date.now() + Math.max(0, seconds) * 1000;
        for (;;) {
            if (this.session.engine === "postgres" ? await this.tryPostgres(name) : await this.trySqlServer(name)) return 1;
            if (Date.now() >= until) return 0;
            await new Promise<void>(resolve => setTimeout(resolve, 150));
        }
    }

    private async tryPostgres(name: string): Promise<boolean> {
        const [row] = await this.run("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS got", [name]);
        if (row.got) this.held.set(name, true);
        return Boolean(row.got);
    }

    /** A connection of the pool does not stay with its QueryRunner in SQL Server: the lock lives in an open transaction. */
    private async trySqlServer(name: string): Promise<boolean> {
        if (this.held.has(name)) return true;
        const { mssql, master } = this.session.driver;
        const transaction = new mssql.Transaction(master);
        await transaction.begin();
        try {
            const request = new mssql.Request(transaction);
            request.input("name", name);
            const answer = await request.query("DECLARE @got int; EXEC @got = sp_getapplock @Resource = @name, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @got AS got");
            if (answer.recordset[0].got >= 0) {
                this.held.set(name, transaction);
                return true;
            }
        } catch (error) {
            await transaction.rollback().catch(() => undefined);
            throw error;
        }
        await transaction.rollback();
        return false;
    }

    async leave(name: string): Promise<number> {
        const held = this.held.get(name);
        if (held === undefined) return 0;
        this.held.delete(name);
        if (this.session.engine === "postgres") await this.run("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [name]);
        else await held.commit();
        return 1;
    }

    async leaveAll(): Promise<void> {
        for (const name of [...this.held.keys()]) await this.leave(name).catch(() => undefined);
    }
}

/** SELECT GET_LOCK('name', 10) AS acquired, SELECT RELEASE_LOCK(?) */
function lockCall(tokens: SqlToken[], params: readonly any[]): { take: boolean; name: string; seconds: number; column: string } | null {
    if (!isWord(tokens[0], "SELECT") || !isWord(tokens[1], "GET_LOCK", "RELEASE_LOCK")) return null;
    const value = (token: SqlToken): any => token.kind === "value" ? params[token.index as number] : token.text;
    const take = tokens[1].upper === "GET_LOCK";
    const asAt = tokens.findIndex(token => isWord(token, "AS"));
    return { take, name: String(value(tokens[3])), seconds: take ? Number(value(tokens[5])) : 0, column: asAt === -1 ? "result" : tokens[asAt + 1].text };
}

/** The same parameter, of the same type, with another value. */
const withValue = (parameter: MssqlParameter, value: unknown): MssqlParameter => Object.assign(Object.create(Object.getPrototypeOf(parameter)), parameter, { value });

/** The values as each driver wants them. */
function parametersFor(engine: TranslatedEngine, params: any[]): any[] {
    if (engine === "postgres") return params.map(value => typeof value === "boolean" ? Number(value) : value);
    return params.map(value => {
        if (value instanceof MssqlParameter) {
            const given: any = value.value;
            return typeof given === "boolean" ? withValue(value, Number(given)) : value;
        }
        if (value instanceof Date) return new MssqlParameter(value, "datetime2");
        // A whole number travels as a text, so it can be compared with a column of numbers and with one of texts, as in MySQL
        if (typeof value === "boolean" || typeof value === "bigint" || Number.isSafeInteger(value)) return String(Number(value));
        return value;
    });
}

/**
 * A statement that TypeORM built, with what it does not know: the hour of the server is UTC and, in SQL Server, a LIKE needs its
 * escape character and reads [ as the start of a set. With it "50%" looks for a % and not for anything.
 */
export function finishNative(engine: TranslatedEngine, sql: string, params: any[]): { sql: string; params: any[] } {
    const quoted = sql.replace(/`/g, "\"");
    if (engine === "postgres") return { sql: quoted, params };
    const text = quoted.replace(/\bCURRENT_TIMESTAMP\b|\bGETDATE\(\)/g, "SYSUTCDATETIME()");
    const patterns = new Set<number>();
    const written = text.replace(/\bLIKE\s+@(\d+)\b(?!\s+ESCAPE\b)/gi, (_, index) => {
        patterns.add(Number(index));
        return `LIKE @${index} ESCAPE '\\'`;
    });
    const safe = (value: any): any => typeof value === "string" ? value.replace(/\[/g, "\\[")
        : value instanceof MssqlParameter && typeof value.value === "string" ? withValue(value, safe(value.value)) : value;
    return { sql: written, params: patterns.size === 0 ? params : params.map((value, index) => patterns.has(index) ? safe(value) : value) };
}

/** The parameters SQL Server takes in one statement, with some room. */
const MAX_PARAMETERS = 2000;

/** SQL Server takes 2100 parameters at most: the ones after them are written in the statement, each one as a text that is closed. */
function withinLimit(sql: string, params: any[]): { sql: string; params: any[] } {
    if (params.length <= MAX_PARAMETERS) return { sql, params };
    const literal = (value: any): string => {
        const given = value instanceof MssqlParameter ? value.value as any : value;
        if (given === null || given === undefined) return "NULL";
        if (Buffer.isBuffer(given)) return `0x${given.toString("hex")}`;
        if (given instanceof Date) return `CAST('${given.toISOString().slice(0, -1)}' AS datetime2)`;
        return `N'${String(given).replace(/'/g, "''")}'`;
    };
    // A text and a [name] stay as they are: only what is outside them can be a parameter
    const written = sql.replace(/N?'(?:[^']|'')*'|\[[^\]]*\]|"[^"]*"|@(\d+)\b/g, (found, index) =>
        index !== undefined && Number(index) >= MAX_PARAMETERS ? literal(params[Number(index)]) : found);
    return { sql: written, params: params.slice(0, MAX_PARAMETERS) };
}

/** SQL Server gives a bigint as a text and a date at midnight UTC: here they are as MySQL gives them. */
function sqlServerRows(rows: any, mssql: any): any {
    if (!Array.isArray(rows) || !(rows as any).columns) return rows;
    const columns = Object.values((rows as any).columns) as any[];
    const big = columns.filter(column => column.type === mssql.BigInt).map(column => column.name);
    const days = columns.filter(column => column.type === mssql.Date).map(column => column.name);
    if (big.length === 0 && days.length === 0) return rows;
    for (const row of rows) {
        for (const name of big) if (typeof row[name] === "string" && Number.isSafeInteger(Number(row[name]))) row[name] = Number(row[name]);
        for (const name of days) if (row[name] instanceof Date) row[name] = new Date(row[name].getUTCFullYear(), row[name].getUTCMonth(), row[name].getUTCDate());
    }
    return rows;
}

/** Makes [runner] speak the dialect of Tenshi. */
function translateRunner(runner: QueryRunner, session: EngineSession): QueryRunner {
    const { engine, driver } = session;
    const native = (runner as any).query.bind(runner) as Run;
    const run: Run = async (sql, params = [], structured = false) => {
        try {
            const ready = engine === "mssql" ? withinLimit(sql, parametersFor(engine, params)) : { sql, params: parametersFor(engine, params) };
            const answer = await native(ready.sql, ready.params, structured);
            if (engine === "mssql") sqlServerRows(structured ? answer?.records : answer, driver.mssql);
            return answer;
        } catch (error) {
            throw asMySqlError(engine, error);
        }
    };
    const locks = new NamedLocks(session, run);
    let turn: Promise<unknown> = Promise.resolve();

    /**
     * In PostgreSQL an error leaves the whole transaction useless; in MySQL only the statement fails and the work goes on (a repeated
     * value that the code expects). A savepoint before each write gives the same behaviour.
     */
    const safely = async (writes: boolean, work: () => Promise<any>): Promise<any> => {
        if (engine !== "postgres" || !runner.isTransactionActive) return work();
        const mine = turn.then(async () => {
            if (!writes) return work();
            await run("SAVEPOINT tenshi_write");
            try {
                const answer = await work();
                await run("RELEASE SAVEPOINT tenshi_write");
                return answer;
            } catch (error) {
                await run("ROLLBACK TO SAVEPOINT tenshi_write").catch(() => undefined);
                throw error;
            }
        });
        turn = mine.catch(() => undefined);
        return mine;
    };

    (runner as any).query = async (sql: string, params: any[] = [], structured = false): Promise<any> => {
        const tokens = tokensOf(sql);
        if (tokens === null) {
            const control = /^\s*(START|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql);
            const written = finishNative(engine, sql, params);
            if (/^\s*(CREATE|ALTER|DROP)\b/i.test(sql)) session.forget();
            return control ? run(written.sql, params, structured) : safely(/^\s*(INSERT|UPDATE|DELETE|MERGE)\b|\bFOR (NO KEY )?(UPDATE|SHARE)\b/i.test(sql), () => run(written.sql, written.params, structured));
        }
        const lock = lockCall(tokens, params);
        if (lock) return [{ [lock.column]: lock.take ? await locks.take(lock.name, lock.seconds) : await locks.leave(lock.name) }];

        const target = SqlStatements.targetOf(tokens);
        // A SELECT that locks can fail too: it waited too long, or it did not want to wait
        const writes = target !== null || !isWord(tokens[0], "SELECT", "WITH", "SHOW") || tokens.some(token => isWord(token, "FOR", "LOCK"));
        return safely(writes, async () => {
            // The indexes go in statements of their own there: a table that already exists keeps the ones it has, as in MySQL
            if (isWord(tokens[0], "CREATE") && isWord(tokens[1], "TABLE") && isWord(tokens[2], "IF") && await session.hasTable(tokens[5].text, run)) return emptyAnswer();
            const facts = target === null ? EMPTY : await session.factsOf(target, run);
            const statements = translateSql(engine, sql, params, facts);
            if (/^\s*(CREATE|ALTER|DROP|RENAME)\b/i.test(sql)) {
                session.forget();
                for (const statement of statements) await run(statement.sql, statement.params);
                return emptyAnswer();
            }
            let answer: any = emptyAnswer();
            for (const statement of statements) answer = await answerOf(engine, statement, structured, run);
            return answer;
        });
    };

    const release = runner.release.bind(runner);
    runner.release = async (): Promise<void> => {
        await locks.leaveAll();
        return release();
    };
    return runner;
}

const emptyAnswer = (): any => ({ affectedRows: 0, insertId: 0, changedRows: 0, warningStatus: 0 });

/** Runs a statement and gives the answer mysql2 would give. */
async function answerOf(engine: TranslatedEngine, statement: TranslatedStatement & { params: any[] }, structured: boolean, run: Run): Promise<any> {
    if (statement.kind === "rows") return run(statement.sql, statement.params, structured);
    const answer = await run(statement.sql, statement.params, true);
    if (statement.kind === "write") return { ...emptyAnswer(), affectedRows: answer.affected ?? 0, changedRows: answer.affected ?? 0 };

    const rows: any[] = answer.records ?? [];
    if (engine === "postgres" && statement.ownNumbers && rows.length > 0) {
        const { table, column } = statement.ownNumbers;
        await run(`SELECT setval(pg_get_serial_sequence($1, $2), GREATEST((SELECT COALESCE(MAX("${column}"), 1) FROM "${table}"), 1))`, [`"${table}"`, column]);
    }
    // ON DUPLICATE KEY UPDATE counts 1 for a new row and 2 for one that changed
    const affected = statement.tellsNew ? rows.reduce((total, row) => total + (Number(row.tenshi_new) === 1 ? 1 : 2), 0)
        : rows.length > 0 ? rows.length : answer.affected ?? 0;
    return { ...emptyAnswer(), affectedRows: affected, insertId: Number(rows[0]?.tenshi_id ?? 0) };
}

/**
 * Prepares a DataSource of PostgreSQL or SQL Server, before it connects. With another engine it does nothing. Calling it twice is safe.
 */
export function speakTenshiSql(dataSource: DataSource): DataSource {
    const engine = translatedEngine(dataSource.options.type);
    const driver = dataSource.driver as any;
    if (engine === null || driver.speaksTenshiSql) return dataSource;
    driver.speaksTenshiSql = true;
    // The ids are made here, as with MySQL: the tables have no function in their default
    driver.isUUIDGenerationSupported = (): boolean => false;
    const session = new EngineSession(engine, driver);
    const create = driver.createQueryRunner.bind(driver);
    driver.createQueryRunner = (mode: any): QueryRunner => translateRunner(create(mode), session);
    if (engine === "mssql") {
        // A day is a text, as in MySQL: as a moment it would be the day before in a server to the east of Greenwich
        const prepare = driver.preparePersistentValue.bind(driver);
        driver.preparePersistentValue = (value: any, column: any): any =>
            column.type === "date" && !column.transformer && value !== null && value !== undefined ? DateUtils.mixedDateToDateString(value) : prepare(value, column);
        // Without its size, so a text that is too long is an error and not a text that lost its end
        const parametrize = driver.parametrizeValue.bind(driver);
        driver.parametrizeValue = (column: any, value: any): any => {
            const parameter = parametrize(column, value);
            return parameter?.type === "nvarchar" || parameter?.type === "datetime2" ? new MssqlParameter(parameter.value, parameter.type) : parameter;
        };
    }
    return dataSource;
}

/** Runs one SELECT that may take at most [timeoutMs]; when it takes more, it stops and fails like MySQL does (errno 3024). */
export async function queryWithin(dataSource: DataSource, sql: string, params: any[], timeoutMs: number): Promise<any[]> {
    if (dataSource.options.type === "postgres") {
        return dataSource.transaction(async manager => {
            await manager.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.round(timeoutMs))}`);
            return manager.query(sql, params);
        });
    }
    const driver = dataSource.driver as any;
    const [statement] = translateSql("mssql", sql, params);
    const request = new driver.mssql.Request(driver.master);
    parametersFor("mssql", statement.params).forEach((value, index) => {
        if (value instanceof MssqlParameter) request.input(String(index), driver.mssql.DateTime2, value.value);
        else request.input(String(index), value);
    });
    let late = false;
    const timer = setTimeout(() => { late = true; request.cancel(); }, timeoutMs);
    try {
        return sqlServerRows((await request.query(statement.sql)).recordset, driver.mssql);
    } catch (error: any) {
        throw late ? Object.assign(error, { code: "ER_QUERY_TIMEOUT", errno: 3024 }) : asMySqlError("mssql", error);
    } finally {
        clearTimeout(timer);
    }
}

/** PostgreSQL: the texts that ignore capital letters are an extension that comes with the server. */
export async function prepareEngine(dataSource: DataSource): Promise<void> {
    if (translatedEngine(dataSource.options.type) !== "postgres") return;
    const [found] = await dataSource.query("SELECT 1 AS \"there\" FROM \"pg_extension\" WHERE extname = 'citext'");
    if (!found) await dataSource.query("CREATE EXTENSION IF NOT EXISTS citext");
}

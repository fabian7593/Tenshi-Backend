/*
    Translates SELECT, INSERT, UPDATE and DELETE from the dialect of Tenshi (MySQL/MariaDB) to PostgreSQL and SQL Server.
    The tables (CREATE, ALTER, DROP) are in SqlSchema.ts.
*/
import { SqlToken, closingOf, findWords, isName, isSign, isWord, nameToken, signToken, splitByComma, wordToken } from "tenshi/persistance/Dialect/SqlTokens";
import { SqlWriter } from "tenshi/persistance/Dialect/SqlWriter";
import { catalogTable } from "tenshi/persistance/Dialect/CatalogViews";

/** What the translator needs to know of a table to write into it. */
export interface TableFacts {
    /** Every column, in its order. */
    columns: string[];
    /** The column whose number the engine gives. */
    identity: string | null;
    /** The columns with ON UPDATE CURRENT_TIMESTAMP. */
    touched: string[];
    /** The columns of each unique index (the primary key too). */
    uniques: string[][];
}

export type StatementKind = "rows" | "insert" | "write";

/** A statement ready for the engine. */
export interface TranslatedStatement {
    sql: string;
    kind: StatementKind;
    /** insert: the column with the new number, as the statement returns it. */
    identity?: string | null;
    /** insert: the answer says of each row if it is new ("tenshi_new" = 1). */
    tellsNew?: boolean;
    /** insert: the rows bring their own numbers, so the counter of the table must go on from them. */
    ownNumbers?: { table: string; column: string };
}

const CLAUSES: Array<[name: string, words: string[]]> = [
    ["FROM", ["FROM"]], ["WHERE", ["WHERE"]], ["GROUP", ["GROUP", "BY"]], ["HAVING", ["HAVING"]], ["ORDER", ["ORDER", "BY"]],
    ["LIMIT", ["LIMIT"]], ["OFFSET", ["OFFSET"]], ["LOCK", ["FOR", "UPDATE"]], ["SHARE", ["LOCK", "IN", "SHARE", "MODE"]], ["FORSHARE", ["FOR", "SHARE"]]
];

type Clauses = Record<string, SqlToken[] | undefined>;

/** The clauses of [tokens] (after its first word), by their name; "START" is what comes before the first one. */
function clausesOf(tokens: SqlToken[], names: string[]): Clauses {
    const found = CLAUSES.filter(([name]) => names.includes(name))
        .map(([name, words]) => ({ name, at: findWords(tokens, words), size: words.length })).filter(clause => clause.at !== -1).sort((a, b) => a.at - b.at);
    const clauses: Clauses = { START: tokens.slice(0, found[0]?.at ?? tokens.length) };
    found.forEach((clause, index) => { clauses[clause.name] = tokens.slice(clause.at + clause.size, found[index + 1]?.at ?? tokens.length); });
    return clauses;
}

/** One table of a FROM: its tokens without the ON, its alias, how it joins. */
interface TableReference { join: string; source: SqlToken[]; alias: string | null; on: SqlToken[] | null }

export class SqlStatements extends SqlWriter {
    //*************************************** */
    //      SELECT
    //*************************************** */

    select(tokens: SqlToken[]): string {
        if (isWord(tokens[0], "WITH")) return this.withSelect(tokens);
        const parts = this.unionParts(tokens);
        if (parts.length === 1) return this.oneSelect(parts[0].tokens);

        // The ORDER BY and the LIMIT after the last SELECT belong to the whole union
        const last = parts[parts.length - 1];
        const bare = !isSign(last.tokens[0], "(");
        const end = bare ? clausesOf(last.tokens.slice(1), ["ORDER", "LIMIT", "OFFSET"]) : { START: [] };
        if (bare) last.tokens = [last.tokens[0], ...(end.START ?? [])];
        const body = parts.map(part => `${part.joined}${isSign(part.tokens[0], "(") ? this.oneSelect(part.tokens.slice(1, -1)) : this.oneSelect(part.tokens)}`).join(" ");
        const order = end.ORDER ? ` ORDER BY ${this.orderBy(end.ORDER)}` : "";
        // SQL Server only cuts rows that have an order, and in a UNION it has to be one of its columns
        const any = !this.isPostgres && order === "" && end.LIMIT !== undefined ? " ORDER BY 1" : order;
        return `${body}${any}${this.limit(end, any !== "")}`;
    }

    private unionParts(tokens: SqlToken[]): Array<{ joined: string; tokens: SqlToken[] }> {
        const parts: Array<{ joined: string; tokens: SqlToken[] }> = [];
        let from = 0;
        let joined = "";
        for (;;) {
            const at = findWords(tokens, ["UNION"], from);
            parts.push({ joined, tokens: tokens.slice(from, at === -1 ? undefined : at) });
            if (at === -1) return parts;
            const all = isWord(tokens[at + 1], "ALL");
            joined = all ? "UNION ALL " : "UNION ";
            from = at + (all || isWord(tokens[at + 1], "DISTINCT") ? 2 : 1);
        }
    }

    /** WITH name AS (SELECT ...) SELECT ... */
    private withSelect(tokens: SqlToken[]): string {
        const recursive = isWord(tokens[1], "RECURSIVE");
        const names: string[] = [];
        let at = recursive ? 2 : 1;
        for (;;) {
            let head = this.name(tokens[at++].text);
            if (isSign(tokens[at], "(")) {
                const end = closingOf(tokens, at);
                head += ` ${this.columnList(tokens.slice(at + 1, end))}`;
                at = end + 1;
            }
            const end = closingOf(tokens, ++at);
            names.push(`${head} AS (${this.select(tokens.slice(at + 1, end))})`);
            at = end + 1;
            if (!isSign(tokens[at], ",")) break;
            at++;
        }
        return `WITH ${recursive && this.isPostgres ? "RECURSIVE " : ""}${names.join(", ")} ${this.select(tokens.slice(at))}`;
    }

    private oneSelect(tokens: SqlToken[]): string {
        if (isSign(tokens[0], "(")) return `(${this.select(tokens.slice(1, closingOf(tokens, 0)))})`;
        const clauses = clausesOf(tokens.slice(1), CLAUSES.map(([name]) => name));
        let list = clauses.START ?? [];
        const distinct = isWord(list[0], "DISTINCT");
        if (distinct) list = list.slice(1);

        const items = splitByComma(list).map(item => this.selectItem(item));
        const aliases = new Map(items.filter(item => item.alias !== null).map(item => [item.alias as string, item.tokens]));

        const locked = clauses.LOCK ?? clauses.SHARE ?? clauses.FORSHARE;
        const hint = !locked || this.isPostgres ? "" : this.lockHint(clauses);
        const order = clauses.ORDER ? ` ORDER BY ${this.orderBy(clauses.ORDER, aliases)}` : "";
        const useTop = !this.isPostgres && clauses.LIMIT !== undefined && clauses.OFFSET === undefined && splitByComma(clauses.LIMIT).length === 1;

        // PostgreSQL does not lock the rows it adds up: they are locked in a query inside, and added up outside
        const inside = locked !== undefined && this.isPostgres && (distinct || clauses.GROUP !== undefined || items.some(item => this.isTotal(item.tokens)));
        if (inside && clauses.FROM && !splitByComma(clauses.FROM).slice(1).length && findWords(clauses.FROM, ["JOIN"]) === -1) {
            const table = clauses.FROM[clauses.FROM.length - 1].text;
            const rows: Clauses = { ...clauses, START: [signToken("*")], GROUP: undefined, HAVING: undefined, ORDER: undefined, LIMIT: undefined, OFFSET: undefined };
            const source = this.lockedRows(rows);
            let total = `SELECT ${distinct ? "DISTINCT " : ""}${items.map(item => item.sql).join(", ")} FROM (${source}) AS ${this.name(table)}`;
            if (clauses.GROUP) total += ` GROUP BY ${splitByComma(clauses.GROUP).map(item => this.groupItem(item, aliases)).join(", ")}`;
            if (clauses.HAVING) total += ` HAVING ${this.condition(this.replaceNames(clauses.HAVING, aliases))}`;
            return `${total}${order}${this.limit(clauses, order !== "")}`;
        }

        let sql = `SELECT ${distinct ? "DISTINCT " : ""}${useTop ? `TOP (${this.count(clauses.LIMIT as SqlToken[])}) ` : ""}${items.map(item => item.sql).join(", ")}`;
        if (clauses.FROM && !isWord(clauses.FROM[0], "DUAL")) sql += ` FROM ${this.from(clauses.FROM, hint)}`;
        if (clauses.WHERE) sql += ` WHERE ${this.condition(clauses.WHERE)}`;
        if (clauses.GROUP) sql += ` GROUP BY ${splitByComma(clauses.GROUP).map(item => this.groupItem(item, aliases)).join(", ")}`;
        if (clauses.HAVING) sql += ` HAVING ${this.condition(this.replaceNames(clauses.HAVING, aliases))}`;
        sql += order;
        if (!useTop) sql += this.limit(clauses, order !== "");
        if (locked && this.isPostgres) sql += ` ${clauses.LOCK ? "FOR UPDATE" : "FOR SHARE"}${this.lockOf(clauses.FROM ?? [])}${this.lockWait(clauses.LOCK ?? [])}`;
        return sql;
    }

    /** SELECT * of one table with its WHERE and its lock (PostgreSQL). */
    private lockedRows(clauses: Clauses): string {
        const where = clauses.WHERE ? ` WHERE ${this.condition(clauses.WHERE)}` : "";
        return `SELECT * FROM ${this.from(clauses.FROM ?? [], "")}${where} ${clauses.LOCK ? "FOR UPDATE" : "FOR SHARE"}${this.lockWait(clauses.LOCK ?? [])}`;
    }

    /** Whether [tokens] adds up rows: COUNT, SUM, MIN, MAX or AVG. */
    private isTotal(tokens: SqlToken[]): boolean {
        return tokens.some((token, at) => isWord(token, "COUNT", "SUM", "MIN", "MAX", "AVG") && isSign(tokens[at + 1], "("));
    }

    /** One column of the list: its tokens, its alias and how it is written. */
    private selectItem(item: SqlToken[]): { tokens: SqlToken[]; alias: string | null; sql: string } {
        const asAt = findWords(item, ["AS"]);
        const last = item[item.length - 1];
        const before = item[item.length - 2];
        let tokens = item;
        let alias: string | null = null;
        if (asAt !== -1) {
            tokens = item.slice(0, asAt);
            alias = item[asAt + 1].text;
        } else if (item.length > 1 && isName(last) && !isWord(last, "END", "NULL") && before.kind !== "sign" && !isWord(before, "NOT", "AND", "OR", "IS")) {
            tokens = item.slice(0, -1);
            alias = last.text;
        }
        let sql = isSign(tokens[0], "*") ? "*" : isWord(tokens[0], "EXISTS") || this.isCondition(tokens)
            ? `CASE WHEN ${this.expression(tokens)} THEN 1 ELSE 0 END` : this.expression(tokens);
        // A call without an alias: MySQL names the column after its text
        if (alias === null && tokens.length > 1 && !isSign(tokens[tokens.length - 2], ".")) alias = tokens.map(token => token.kind === "text" ? `'${token.text}'` : token.text).join("");
        if (alias !== null) sql += ` AS ${this.name(alias)}`;
        return { tokens, alias: asAt === -1 && alias !== null && tokens.length === item.length ? null : alias, sql };
    }

    /** Whether [tokens] is a comparison used as a value (a = 1, x IS NULL): only MySQL gives it as 0 or 1. */
    private isCondition(tokens: SqlToken[]): boolean {
        if (isSign(tokens[0], "(") && !isWord(tokens[1], "SELECT") && closingOf(tokens, 0) === tokens.length - 1) return this.isCondition(tokens.slice(1, -1));
        if (isWord(tokens[0], "EXISTS")) return true;
        let depth = 0;
        let cases = 0;
        return tokens.some(token => {
            if (isSign(token, "(")) depth++;
            if (isSign(token, ")")) depth--;
            if (isWord(token, "CASE")) cases++;
            if (isWord(token, "END")) cases--;
            return depth === 0 && cases === 0 && (isWord(token, "IS", "LIKE", "IN", "BETWEEN", "AND", "OR", "NOT") ||
                (token.kind === "sign" && ["=", "<", ">", "<=", ">=", "<>", "!=", "<=>"].includes(token.text)));
        });
    }

    private groupItem(item: SqlToken[], aliases: Map<string, SqlToken[]>): string {
        const change = item.length === 1 && isName(item[0]) ? aliases.get(item[0].text) : undefined;
        // An alias with the name of its own column (d.id AS id) and an alias of an expression: both go by what they are
        return this.expression(change ?? item);
    }

    private orderBy(tokens: SqlToken[], aliases: Map<string, SqlToken[]> = new Map()): string {
        return splitByComma(tokens).map(item => {
            const last = item[item.length - 1];
            const direction = isWord(last, "ASC", "DESC") ? last.upper : "";
            const what = direction ? item.slice(0, -1) : item;
            // PostgreSQL puts the empty values last; MySQL and SQL Server put them first
            // (a column "id" is never empty, and without the words its index serves)
            const nulls = this.isPostgres && what[what.length - 1].text !== "id" ? (direction === "DESC" ? " NULLS LAST" : " NULLS FIRST") : "";
            const suffix = `${direction ? ` ${direction}` : ""}${nulls}`;
            if (what.length === 1) return `${this.expression(what)}${suffix}`;
            const written = this.replaceNames(what, aliases);
            return this.isCondition(written) ? `CASE WHEN ${this.expression(written)} THEN 1 ELSE 0 END${suffix}` : `${this.expression(written)}${suffix}`;
        }).join(", ");
    }

    /** A number of rows. */
    private count(tokens: SqlToken[]): string {
        return this.isPostgres ? this.expression(tokens) : `CAST(${this.expression(tokens)} AS bigint)`;
    }

    private limit(clauses: Clauses, ordered: boolean): string {
        if (!clauses.LIMIT) return "";
        // LIMIT offset, rows
        const parts = splitByComma(clauses.LIMIT);
        const rows = parts.length === 2 ? parts[1] : parts[0];
        const offset = parts.length === 2 ? parts[0] : clauses.OFFSET;
        if (this.isPostgres) return ` LIMIT ${this.count(rows)}${offset ? ` OFFSET ${this.count(offset)}` : ""}`;
        return `${ordered ? "" : " ORDER BY (SELECT NULL)"} OFFSET ${offset ? this.count(offset) : "0"} ROWS FETCH NEXT ${this.count(rows)} ROWS ONLY`;
    }

    private lockHint(clauses: Clauses): string {
        if (clauses.LOCK === undefined) return " WITH (REPEATABLEREAD, ROWLOCK)";
        const wait = clauses.LOCK.map(token => token.upper).join(" ");
        return ` WITH (UPDLOCK, ROWLOCK${wait.includes("SKIP LOCKED") ? ", READPAST" : wait.includes("NOWAIT") ? ", NOWAIT" : ""})`;
    }

    private lockWait(tokens: SqlToken[]): string {
        const wait = tokens.map(token => token.upper).join(" ");
        return wait.includes("SKIP LOCKED") ? " SKIP LOCKED" : wait.includes("NOWAIT") ? " NOWAIT" : "";
    }

    /** PostgreSQL does not lock the empty side of a LEFT JOIN: the lock names the tables that always have a row. */
    private lockOf(from: SqlToken[]): string {
        const references = this.references(from);
        if (!references.some(reference => reference.join.includes("LEFT"))) return "";
        return ` OF ${references.filter(reference => !reference.join.includes("LEFT") && !isSign(reference.source[0], "("))
            .map(reference => this.name(reference.alias ?? reference.source[reference.source.length - 1].text)).join(", ")}`;
    }

    //*************************************** */
    //      FROM
    //*************************************** */

    /** The tables of a FROM, one by one. */
    private references(tokens: SqlToken[]): TableReference[] {
        const starts: Array<{ at: number; from: number; join: string }> = [{ at: 0, from: 0, join: "" }];
        let depth = 0;
        for (let at = 0; at < tokens.length; at++) {
            if (isSign(tokens[at], "(")) depth++;
            if (isSign(tokens[at], ")")) depth--;
            if (depth > 0) continue;
            if (isSign(tokens[at], ",")) starts.push({ at, from: at + 1, join: "CROSS JOIN" });
            if (isWord(tokens[at], "JOIN", "STRAIGHT_JOIN")) {
                let first = at;
                while (isWord(tokens[first - 1], "INNER", "LEFT", "RIGHT", "OUTER", "CROSS")) first--;
                const kind = tokens.slice(first, at).map(token => token.upper).filter(word => word !== "OUTER").join(" ");
                starts.push({ at: first, from: at + 1, join: `${kind === "" || kind === "INNER" ? "INNER" : kind} JOIN` });
            }
        }
        return starts.map((start, index) => {
            const body = tokens.slice(start.from, starts[index + 1]?.at);
            const onAt = findWords(body, ["ON"]);
            let table = onAt === -1 ? body : body.slice(0, onAt);
            const indexAt = table.findIndex((token, at) => isWord(token, "FORCE", "USE", "IGNORE") && isWord(table[at + 1], "INDEX", "KEY"));
            if (indexAt !== -1) table = table.slice(0, indexAt);
            const end = isSign(table[0], "(") ? closingOf(table, 0) : this.tableAt(table, 0).end;
            const alias = table[end + 1] === undefined ? null : table[table.length - 1].text;
            const on = onAt === -1 ? null : body.slice(onAt + 1);
            // MySQL takes INNER JOIN without ON as every pair
            return { join: start.join === "INNER JOIN" && on === null ? "CROSS JOIN" : start.join, source: table.slice(0, end + 1), alias, on };
        });
    }

    private reference(reference: TableReference, hint = ""): string {
        const { source, alias } = reference;
        const as = alias === null ? "" : ` AS ${this.name(alias)}`;
        if (isSign(source[0], "(")) return `(${this.select(source.slice(1, -1))})${as}`;
        const catalog = isName(source[0]) && source[0].text.toLowerCase() === "information_schema" ? catalogTable(this.engine, source[2].text) : null;
        if (catalog) return `${catalog}${alias === null ? ` AS ${this.name(source[2].text.toUpperCase())}` : as}`;
        return `${this.name(source[source.length - 1].text)}${as}${hint}`;
    }

    private from(tokens: SqlToken[], hint = ""): string {
        return this.references(tokens).map(reference =>
            `${reference.join ? `${reference.join} ` : ""}${this.reference(reference, hint)}${reference.on ? ` ON ${this.condition(reference.on)}` : ""}`).join(" ");
    }

    //*************************************** */
    //      INSERT
    //*************************************** */

    private columnList(tokens: SqlToken[]): string {
        return `(${splitByComma(tokens).map(column => this.name(column[0].text)).join(", ")})`;
    }

    /** The table an INSERT, UPDATE or DELETE writes into. */
    static targetOf(tokens: SqlToken[]): string | null {
        const kind = tokens[0]?.upper;
        if (kind !== "INSERT" && kind !== "UPDATE" && kind !== "DELETE" && kind !== "REPLACE") return null;
        let at = 1;
        if (kind === "DELETE" && !isWord(tokens[1], "FROM")) {
            // DELETE alias FROM table alias JOIN ...
            const alias = tokens[1].text;
            const from = findWords(tokens, ["FROM"]);
            const place = tokens.findIndex((token, index) => index > from + 1 && token.text === alias && isName(token) && (isName(tokens[index - 1])) && !isSign(tokens[index + 1], "."));
            return place === -1 ? alias : tokens[isWord(tokens[place - 1], "AS") ? place - 2 : place - 1].text;
        }
        while (isWord(tokens[at], "IGNORE", "INTO", "FROM", "LOW_PRIORITY")) at++;
        while (isSign(tokens[at + 1], ".")) at += 2;
        return tokens[at]?.text ?? null;
    }

    insert(tokens: SqlToken[], facts: TableFacts): TranslatedStatement {
        const ignore = isWord(tokens[1], "IGNORE");
        let at = tokens.findIndex(token => isWord(token, "INTO")) + 1;
        const { table, end } = this.tableAt(tokens, at);
        at = end + 1;
        let columns = facts.columns;
        if (isSign(tokens[at], "(") && !isWord(tokens[at + 1], "SELECT")) {
            const close = closingOf(tokens, at);
            columns = splitByComma(tokens.slice(at + 1, close)).map(column => column[0].text);
            at = close + 1;
        }
        const duplicateAt = findWords(tokens, ["ON", "DUPLICATE", "KEY", "UPDATE"], at);
        const source = tokens.slice(at, duplicateAt === -1 ? undefined : duplicateAt);
        const changes = duplicateAt === -1 ? null : splitByComma(tokens.slice(duplicateAt + 4)).map(item => ({ column: item[item.findIndex(token => isSign(token, "=")) - 1].text, value: item.slice(item.findIndex(token => isSign(token, "=")) + 1) }));
        // ON DUPLICATE KEY UPDATE id = id: leave the row as it is
        const nothing = changes !== null && changes.every(change => change.value.length === 1 && isName(change.value[0]) && change.value[0].text === change.column);
        const identity = facts.identity;
        const own = identity !== null && columns.includes(identity) ? { table, column: identity } : undefined;

        const isSelect = isWord(source[0], "SELECT", "WITH") || isSign(source[0], "(") && isWord(source[1], "SELECT");
        const rows = isSelect ? this.select(isSign(source[0], "(") ? source.slice(1, -1) : source) : this.rows(source.slice(1));
        const statement = this.isPostgres
            ? this.postgresInsert(table, columns, rows, isSelect, facts, ignore || nothing, nothing ? null : changes)
            : this.sqlServerInsert(table, columns, rows, isSelect, facts, ignore || nothing, nothing ? null : changes, own !== undefined);
        return { ...statement, kind: "insert", identity, ownNumbers: own };
    }

    /** (?, ?), (?, ?) of a VALUES, or a ? with the list of rows. */
    private rows(tokens: SqlToken[]): string {
        return splitByComma(tokens).map(row => {
            if (!isSign(row[0], "(")) return this.expression(row);
            const cells = splitByComma(row.slice(1, -1));
            return `(${cells.map(cell => isWord(cell[0], "DEFAULT") ? "DEFAULT" : this.expression(cell)).join(", ")})`;
        }).join(", ");
    }

    private postgresInsert(table: string, columns: string[], rows: string, isSelect: boolean, facts: TableFacts, ignore: boolean,
                           changes: Array<{ column: string; value: SqlToken[] }> | null): Omit<TranslatedStatement, "kind"> {
        const list = columns.length === 0 ? "" : ` (${columns.map(column => this.name(column)).join(", ")})`;
        let sql = `INSERT INTO ${this.name(table)}${list} ${rows === "()" ? "DEFAULT VALUES" : isSelect ? rows : `VALUES ${rows}`}`;
        if (changes !== null) {
            const key = this.keyFor(table, columns, facts)[0];
            const sets = this.duplicateSets(changes, facts, column => `EXCLUDED.${this.name(column)}`, column => `${this.name(table)}.${this.name(column)}`);
            sql += ` ON CONFLICT (${key.map(column => this.name(column)).join(", ")}) DO UPDATE SET ${sets}`;
        } else if (ignore) sql += " ON CONFLICT DO NOTHING";
        const back = [...(facts.identity ? [`${this.name(facts.identity)} AS "tenshi_id"`] : []), ...(changes ? ["CASE WHEN xmax = 0 THEN 1 ELSE 0 END AS \"tenshi_new\""] : [])];
        return { sql: back.length > 0 ? `${sql} RETURNING ${back.join(", ")}` : sql, tellsNew: changes !== null };
    }

    private sqlServerInsert(table: string, columns: string[], rows: string, isSelect: boolean, facts: TableFacts, ignore: boolean,
                            changes: Array<{ column: string; value: SqlToken[] }> | null, own: boolean): Omit<TranslatedStatement, "kind"> {
        const target = this.name(table);
        const list = columns.map(column => this.name(column)).join(", ");
        const back = facts.identity ? ` OUTPUT INSERTED.${this.name(facts.identity)} AS [tenshi_id]` : "";
        let sql: string;
        if (!ignore && changes === null) {
            sql = `INSERT INTO ${target}${list && rows !== "()" ? ` (${list})` : ""}${back} ${rows === "()" ? "DEFAULT VALUES" : isSelect ? rows : `VALUES ${rows}`}`;
        } else {
            // MERGE: the rows that are not there go in, the ones that are there change (or stay)
            const keys = this.keyFor(table, columns, facts);
            const same = (key: string[]): string => key.map(column => `t.${this.name(column)} = s.${this.name(column)}`).join(" AND ");
            const match = (changes === null ? keys : keys.slice(0, 1)).map(key => `(${same(key)})`).join(" OR ");
            const source = isSelect ? rows : `SELECT * FROM (VALUES ${rows}) AS v (${list})`;
            // Two equal rows in the same INSERT: only the first one counts
            const once = `SELECT * FROM (SELECT x.*, ROW_NUMBER() OVER (PARTITION BY ${keys[0].map(column => `x.${this.name(column)}`).join(", ")} ORDER BY (SELECT NULL)) AS [tenshi_row] ` +
                `FROM (${source}) AS x (${list})) AS y WHERE y.[tenshi_row] = 1`;
            sql = `MERGE INTO ${target} WITH (HOLDLOCK) AS t USING (${once}) AS s ON ${match}`;
            if (changes !== null) sql += ` WHEN MATCHED THEN UPDATE SET ${this.duplicateSets(changes, facts, column => `s.${this.name(column)}`, column => `t.${this.name(column)}`)}`;
            sql += ` WHEN NOT MATCHED THEN INSERT (${list}) VALUES (${columns.map(column => `s.${this.name(column)}`).join(", ")})`;
            sql += ` OUTPUT ${facts.identity ? `INSERTED.${this.name(facts.identity)} AS [tenshi_id], ` : ""}CASE WHEN $action = 'INSERT' THEN 1 ELSE 0 END AS [tenshi_new];`;
        }
        if (own) sql = `SET IDENTITY_INSERT ${target} ON; ${sql.replace(/;$/, "")}; SET IDENTITY_INSERT ${target} OFF;`;
        return { sql, tellsNew: ignore || changes !== null };
    }

    /** The unique indexes an INSERT with [columns] can meet: the ones it fills, before the ones it fills in part (a generated column). */
    private keyFor(table: string, columns: string[], facts: TableFacts): string[][] {
        const full = facts.uniques.filter(key => key.every(column => columns.includes(column)));
        const partial = this.isPostgres ? facts.uniques.filter(key => !full.includes(key) && key.some(column => columns.includes(column))) : [];
        const keys = [...full, ...partial];
        if (keys.length === 0) this.fail(`An INSERT into ${table} that depends on a unique index the table does not have`);
        // The key of the row before the number of the table
        return keys.sort((a, b) => Number(a.includes(facts.identity ?? "")) - Number(b.includes(facts.identity ?? "")));
    }

    /** The SET of ON DUPLICATE KEY UPDATE: VALUES(column) is the new value and a bare column is the one of the row. */
    private duplicateSets(changes: Array<{ column: string; value: SqlToken[] }>, facts: TableFacts, fresh: (column: string) => string, current: (column: string) => string): string {
        const writer = new DuplicateWriter(this, fresh, current, facts);
        const sets = changes.map(change => `${this.name(change.column)} = ${writer.expression(change.value)}`);
        for (const column of facts.touched) {
            if (!changes.some(change => change.column === column)) sets.push(`${this.name(column)} = ${this.now()}`);
        }
        return sets.join(", ");
    }

    //*************************************** */
    //      UPDATE and DELETE
    //*************************************** */

    update(tokens: SqlToken[], facts: TableFacts): TranslatedStatement {
        const setAt = findWords(tokens, ["SET"]);
        const references = this.references(tokens.slice(isWord(tokens[1], "IGNORE") ? 2 : 1, setAt));
        const clauses = clausesOf(tokens.slice(setAt + 1), ["WHERE", "ORDER", "LIMIT"]);
        const target = references[0];
        const table = target.source[target.source.length - 1].text;
        const alias = target.alias ?? table;

        // MySQL gives each SET the values that the ones before it left
        const left = new Map<string, SqlToken[]>();
        const written: string[] = [];
        const columns: string[] = [];
        for (const item of splitByComma(clauses.START ?? [])) {
            const equal = item.findIndex(token => isSign(token, "="));
            const column = item[equal - 1].text;
            const value = this.replaceNames(item.slice(equal + 1), left);
            columns.push(column);
            written.push(`${this.name(column)} = ${this.isCondition(value) ? `CASE WHEN ${this.expression(value)} THEN 1 ELSE 0 END` : this.expression(value)}`);
            left.set(column, value);
        }
        for (const column of facts.touched) if (!columns.includes(column)) written.push(`${this.name(column)} = ${this.now()}`);
        const sets = written.join(", ");
        // Written once: each value it has goes once in the parameters
        const condition = clauses.WHERE ? this.condition(clauses.WHERE) : null;
        const where = condition ? ` WHERE ${condition}` : "";

        if (references.length > 1) {
            const from = references.map(reference => `${reference.join ? `${reference.join} ` : ""}${this.reference(reference)}${reference.on ? ` ON ${this.condition(reference.on)}` : ""}`).join(" ");
            return { kind: "write", sql: this.isPostgres
                ? `UPDATE ${this.name(table)} AS "tenshi_target" SET ${sets} FROM ${from} WHERE "tenshi_target".ctid = ${this.name(alias)}.ctid${condition ? ` AND (${condition})` : ""}`
                : `UPDATE ${this.name(alias)} SET ${sets} FROM ${from}${where}` };
        }
        if (clauses.LIMIT) {
            const chosen = `${where}${clauses.ORDER ? ` ORDER BY ${this.orderBy(clauses.ORDER)}` : ""}`;
            return { kind: "write", sql: this.isPostgres
                ? `UPDATE ${this.name(table)} SET ${sets} WHERE ctid IN (SELECT ctid FROM ${this.reference(target)}${chosen} LIMIT ${this.count(clauses.LIMIT)} FOR UPDATE)`
                : `WITH tenshi_rows AS (SELECT TOP (${this.count(clauses.LIMIT)}) * FROM ${this.reference(target)}${chosen}) UPDATE tenshi_rows SET ${sets}` };
        }
        if (this.isPostgres || target.alias === null) return { kind: "write", sql: `UPDATE ${this.reference(target)} SET ${sets}${where}` };
        return { kind: "write", sql: `UPDATE ${this.name(alias)} SET ${sets} FROM ${this.reference(target)}${where}` };
    }

    delete(tokens: SqlToken[]): TranslatedStatement {
        const fromAt = findWords(tokens, ["FROM"]);
        const clauses = clausesOf(tokens.slice(fromAt + 1), ["WHERE", "ORDER", "LIMIT"]);
        const references = this.references(clauses.START ?? []);
        const where = clauses.WHERE ? ` WHERE ${this.condition(clauses.WHERE)}` : "";
        const order = clauses.ORDER ? ` ORDER BY ${this.orderBy(clauses.ORDER)}` : "";
        if (fromAt > 1 || references.length > 1) {
            const alias = fromAt > 1 ? tokens[1].text : references[0].alias ?? references[0].source[references[0].source.length - 1].text;
            const target = references.find(reference => (reference.alias ?? reference.source[reference.source.length - 1].text) === alias) as TableReference;
            const from = this.from(clauses.START ?? []);
            return { kind: "write", sql: this.isPostgres
                ? `DELETE FROM ${this.name(target.source[target.source.length - 1].text)} WHERE ctid IN (SELECT ${this.name(alias)}.ctid FROM ${from}${where})`
                : `DELETE ${this.name(alias)} FROM ${from}${where}` };
        }
        const target = references[0];
        if (clauses.LIMIT) {
            return { kind: "write", sql: this.isPostgres
                ? `DELETE FROM ${this.name(target.source[target.source.length - 1].text)} WHERE ctid IN (SELECT ctid FROM ${this.reference(target)}${where}${order} LIMIT ${this.count(clauses.LIMIT)})`
                : `WITH tenshi_rows AS (SELECT TOP (${this.count(clauses.LIMIT)}) * FROM ${this.reference(target)}${where}${order}) DELETE FROM tenshi_rows` };
        }
        if (this.isPostgres || target.alias === null) return { kind: "write", sql: `DELETE FROM ${this.reference(target)}${where}` };
        return { kind: "write", sql: `DELETE ${this.name(target.alias)} FROM ${this.reference(target)}${where}` };
    }

    /** SHOW COLUMNS FROM table [LIKE 'name'] */
    showColumns(tokens: SqlToken[]): string {
        const { table, end } = this.tableAt(tokens, 3);
        const like = isWord(tokens[end + 1], "LIKE") ? [wordToken("AND"), nameToken("COLUMN_NAME"), wordToken("LIKE"), tokens[end + 2]] : [];
        const word = wordToken;
        return this.select([word("SELECT"), nameToken("COLUMN_NAME"), word("AS"), nameToken("Field"), signToken(","), nameToken("COLUMN_TYPE"), word("AS"), nameToken("Type"),
            signToken(","), nameToken("IS_NULLABLE"), word("AS"), nameToken("Null"), word("FROM"), word("information_schema"), signToken("."), word("COLUMNS"),
            word("WHERE"), nameToken("TABLE_NAME"), signToken("="), { kind: "text", text: table, upper: "" }, ...like]);
    }

    /** In a statement about information_schema the columns are in upper case, as MySQL names them. */
    static catalogNames(tokens: SqlToken[]): SqlToken[] {
        if (!tokens.some(token => isName(token) && token.text.toLowerCase() === "information_schema")) return tokens;
        const columns = new Set(["TABLE_SCHEMA", "TABLE_NAME", "TABLE_TYPE", "TABLE_ROWS", "COLUMN_NAME", "ORDINAL_POSITION", "COLUMN_DEFAULT", "IS_NULLABLE", "DATA_TYPE", "CHARACTER_MAXIMUM_LENGTH",
            "COLUMN_TYPE", "EXTRA", "INDEX_NAME", "SEQ_IN_INDEX", "NON_UNIQUE", "INDEX_TYPE", "CONSTRAINT_NAME", "REFERENCED_TABLE_NAME", "REFERENCED_COLUMN_NAME",
            "CONSTRAINT_SCHEMA", "DELETE_RULE", "UPDATE_RULE"]);
        return tokens.map((token, at) => token.kind === "word" && columns.has(token.upper) && !isWord(tokens[at - 1], "AS") ? nameToken(token.upper) : token);
    }
}

/** Writes the values of ON DUPLICATE KEY UPDATE with the marks of [parent]. */
class DuplicateWriter extends SqlStatements {
    constructor(private readonly parent: SqlStatements, private readonly fresh: (column: string) => string, private readonly current: (column: string) => string,
                private readonly facts: TableFacts) {
        super(parent.engine, (parent as any).values);
    }

    protected pieces(tokens: SqlToken[]): string[] {
        const out: string[] = [];
        let rest: SqlToken[] = [];
        const flush = (): void => { if (rest.length > 0) out.push(...super.pieces(rest)); rest = []; };
        for (let at = 0; at < tokens.length; at++) {
            if (isWord(tokens[at], "VALUES") && isSign(tokens[at + 1], "(")) {
                flush();
                out.push(this.fresh(tokens[at + 2].text));
                at += 3;
            } else if (isName(tokens[at]) && !isSign(tokens[at + 1], "(") && !isSign(tokens[at - 1], ".") && !isSign(tokens[at + 1], ".") && this.facts.columns.includes(tokens[at].text)) {
                flush();
                out.push(this.current(tokens[at].text));
            } else if (isName(tokens[at]) && isSign(tokens[at + 1], "(")) {
                const end = closingOf(tokens, at + 1);
                rest.push(...tokens.slice(at, end + 1));
                at = end;
            } else rest.push(tokens[at]);
        }
        flush();
        return out;
    }
}

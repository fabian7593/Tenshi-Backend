/*
    Writes the pieces of a statement for one engine: names, texts, values, functions and expressions.
    The statements (SELECT, INSERT...) are in SqlStatements.ts and the tables in SqlSchema.ts.
*/
import { SqlToken, closingOf, findWords, grouped, isName, isSign, isWord, splitByComma } from "tenshi/persistance/Dialect/SqlTokens";

/** The engines whose SQL Tenshi writes from its own. */
export type TranslatedEngine = "postgres" | "mssql";

/** A statement the translator does not know how to write for the engine: it stops with a clear message, never a silent change. */
export class UntranslatableSqlError extends Error {
    constructor(what: string, engine: TranslatedEngine) {
        super(`${what} has no translation for ${engine === "postgres" ? "PostgreSQL" : "SQL Server"}: write it in another way, or for this engine only.`);
        this.name = "UntranslatableSqlError";
    }
}

/** Words of SQL that are written as they are; any other bare word is a name. */
const WORDS = new Set(("SELECT FROM WHERE AND OR NOT IN IS NULL AS ON JOIN INNER LEFT RIGHT OUTER CROSS FULL UNION ALL DISTINCT GROUP BY HAVING ORDER ASC DESC " +
    "CASE WHEN THEN ELSE END BETWEEN LIKE ESCAPE EXISTS ANY SOME WITH RECURSIVE INSERT INTO VALUES UPDATE SET DELETE USING OVER PARTITION ROWS RANGE " +
    "PRECEDING FOLLOWING UNBOUNDED ROW INTERSECT EXCEPT DEFAULT").split(" "));

const UNITS: Record<string, { seconds: number; postgres: string; part: string }> = {
    MICROSECOND: { seconds: 0.000001, postgres: "secs", part: "microsecond" }, SECOND: { seconds: 1, postgres: "secs", part: "second" },
    MINUTE: { seconds: 60, postgres: "mins", part: "minute" }, HOUR: { seconds: 3600, postgres: "hours", part: "hour" },
    DAY: { seconds: 86400, postgres: "days", part: "day" }, WEEK: { seconds: 604800, postgres: "weeks", part: "week" },
    MONTH: { seconds: 0, postgres: "months", part: "month" }, QUARTER: { seconds: 0, postgres: "months", part: "quarter" }, YEAR: { seconds: 0, postgres: "years", part: "year" }
};

const DATE_PARTS: Record<string, [postgres: string, mssql: string]> = {
    "%Y": ["YYYY", "yyyy"], "%y": ["YY", "yy"], "%m": ["MM", "MM"], "%d": ["DD", "dd"], "%H": ["HH24", "HH"], "%i": ["MI", "mm"], "%s": ["SS", "ss"],
    "%S": ["SS", "ss"], "%M": ["FMMonth", "MMMM"], "%b": ["Mon", "MMM"], "%T": ["HH24:MI:SS", "HH:mm:ss"]
};

/** The values of the statement: the lists open up (IN (?) with [1, 2, 3]) and each one gets the mark of the engine. */
export class SqlValues {
    readonly list: any[] = [];
    private readonly places = new Map<string, string>();

    constructor(private readonly engine: TranslatedEngine, private readonly given: readonly any[]) {}

    /** The mark of one value of the statement ($1, @0), or the marks of a list. */
    mark(index: number, change?: (value: any) => any): string {
        const value = this.given[index];
        if (Array.isArray(value)) return this.marksOf(value);
        const key = `${index}${change ? "*" : ""}`;
        const known = this.places.get(key);
        if (known) return known;
        const mark = this.add(change ? change(value) : value);
        this.places.set(key, mark);
        return mark;
    }

    valueAt(index: number): any { return this.given[index]; }

    /** Adds a value of the translator. */
    add(value: any): string {
        this.list.push(value === undefined ? null : typeof value === "boolean" ? Number(value)
            : value !== null && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value) ? JSON.stringify(value) : value);
        return this.engine === "postgres" ? `$${this.list.length}` : `@${this.list.length - 1}`;
    }

    private marksOf(values: any[]): string {
        if (values.length === 0) return "NULL";
        return values.map(value => Array.isArray(value) ? `(${this.marksOf(value)})` : this.add(value)).join(", ");
    }
}

/** Translates the pieces of a statement for [engine]. SqlStatements adds the statements themselves. */
export abstract class SqlWriter {
    constructor(public readonly engine: TranslatedEngine, protected readonly values: SqlValues) {}

    /** A SELECT between parentheses, or the whole statement. */
    abstract select(tokens: SqlToken[]): string;

    protected get isPostgres(): boolean { return this.engine === "postgres"; }

    /** A name with the quotes of the engine. */
    name(text: string): string {
        return this.isPostgres ? `"${text.replace(/"/g, "\"\"")}"` : `[${text.replace(/\]/g, "]]")}]`;
    }

    /** A text with its quotes. */
    text(value: string): string {
        const safe = value.replace(/'/g, "''");
        return this.isPostgres ? `'${safe}'` : `N'${safe}'`;
    }

    /** The moment of now, as the columns of dates keep it (UTC in SQL Server). */
    now(): string { return this.isPostgres ? "statement_timestamp()" : "SYSUTCDATETIME()"; }

    protected fail(what: string): never { throw new UntranslatableSqlError(what, this.engine); }

    /** An expression or a condition. */
    expression(tokens: SqlToken[]): string { return this.pieces(tokens).join(" "); }

    /** The pieces of an expression: each operand (a column, a call, a group) is one piece, so an operator can take the one before it. */
    protected pieces(tokens: SqlToken[]): string[] {
        const out: string[] = [];
        for (let at = 0; at < tokens.length; at++) {
            const token = tokens[at];
            const next = tokens[at + 1];
            if (token.kind === "text") { out.push(this.text(token.text)); continue; }
            if (token.kind === "number") { out.push(token.text); continue; }
            if (token.kind === "value") {
                const mark = this.values.mark(token.index as number);
                // PostgreSQL cannot tell the type of a value that is only compared with NULL
                out.push(this.isPostgres && isWord(next, "IS") ? `${mark}::text` : mark);
                continue;
            }
            if (isSign(token, "(")) {
                const end = closingOf(tokens, at);
                const inside = tokens.slice(at + 1, end);
                out.push(isWord(inside[0], "SELECT", "WITH") || (isSign(inside[0], "(") && findWords(inside, ["UNION"]) !== -1)
                    ? `(${this.select(inside)})` : `(${splitByComma(inside).map(part => this.expression(part)).join(", ")})`);
                at = end;
                continue;
            }
            if (token.kind === "sign") { at = this.sign(tokens, at, out); continue; }
            at = this.wordOrName(tokens, at, out);
        }
        return out;
    }

    private sign(tokens: SqlToken[], at: number, out: string[]): number {
        const sign = tokens[at].text;
        if ((sign === "+" || sign === "-") && isWord(tokens[at + 1], "INTERVAL") && out.length > 0) {
            const { amount, unit, end } = this.interval(tokens, at + 1);
            out.push(this.moved(out.pop() as string, sign, amount, unit));
            return end;
        }
        const written: Record<string, string> = { "<=>": "IS NOT DISTINCT FROM", "!=": "<>", "&&": "AND", "||": "OR" };
        // A division of whole numbers keeps its decimals in MySQL
        if (sign === "/") out.push("* 1.0 /");
        else out.push(written[sign] ?? sign);
        return at;
    }

    /** INTERVAL <amount> <UNIT> from [at]. */
    private interval(tokens: SqlToken[], at: number): { amount: string; unit: string; end: number } {
        let end = at + 1;
        while (end < tokens.length && !(tokens[end].kind === "word" && UNITS[tokens[end].upper] !== undefined)) {
            end = isSign(tokens[end], "(") ? closingOf(tokens, end) + 1 : end + 1;
        }
        if (end >= tokens.length) this.fail("This INTERVAL");
        return { amount: this.expression(tokens.slice(at + 1, end)), unit: tokens[end].upper, end };
    }

    /** A date moved by an amount of time. */
    private moved(date: string, sign: string, amount: string, unit: string): string {
        const { postgres, part } = UNITS[unit];
        if (this.isPostgres) {
            const times = unit === "QUARTER" ? " * 3" : unit === "MICROSECOND" ? " / 1000000.0" : "";
            const typed = postgres === "secs" ? `CAST(${amount} AS double precision)${times}` : `CAST(${amount} AS integer)${times}`;
            return `(${/^\$\d+$/.test(date) ? `${date}::timestamptz` : date} ${sign} make_interval(${postgres} => ${typed}))`;
        }
        const typed = /^@\d+$/.test(date) ? `CAST(${date} AS datetime2)` : date;
        return `DATEADD(${part}, ${sign === "-" ? "-" : ""}CAST(${amount} AS int), ${typed})`;
    }

    private wordOrName(tokens: SqlToken[], at: number, out: string[]): number {
        const token = tokens[at];
        const next = tokens[at + 1];
        if (isSign(next, ".")) {
            // table.column, table.*
            let end = at;
            let text = this.name(token.text);
            while (isSign(tokens[end + 1], ".")) {
                const part = tokens[end + 2];
                text += "." + (isSign(part, "*") ? "*" : this.name(part.text));
                end += 2;
            }
            out.push(text);
            return end;
        }
        if (token.kind === "word" && isSign(next, "(") && !WORDS.has(token.upper)) {
            const end = closingOf(tokens, at + 1);
            out.push(this.call(token.upper, tokens.slice(at + 2, end)));
            return end;
        }
        if (token.kind === "word") {
            const last = out[out.length - 1];
            switch (token.upper) {
                case "CURRENT_TIMESTAMP": case "LOCALTIMESTAMP": out.push(this.now()); return at;
                case "TRUE": out.push("1"); return at;
                case "FALSE": out.push("0"); return at;
                case "DIV": out.push("/"); return at;
                case "BINARY": return at;
                case "REGEXP": case "RLIKE":
                    if (!this.isPostgres) this.fail("REGEXP");
                    out.push("~*");
                    return at;
                case "LIKE": return this.like(tokens, at, out);
                case "COLLATE": {
                    const exact = /_bin$/i.test(tokens[at + 1].text);
                    out[out.length - 1] = this.isPostgres ? `(${last})::${exact ? "text" : "citext"}`
                        : `${last} COLLATE ${exact ? "Latin1_General_100_BIN2" : "Latin1_General_100_CI_AS"}`;
                    return at + 1;
                }
                case "SEPARATOR": this.fail("SEPARATOR outside GROUP_CONCAT");
            }
            if (WORDS.has(token.upper)) { out.push(token.upper); return at; }
        }
        out.push(this.name(token.text));
        return at;
    }

    /** LIKE: SQL Server has no escape character of its own, and it reads [ as the start of a set. */
    private like(tokens: SqlToken[], at: number, out: string[]): number {
        out.push("LIKE");
        if (this.isPostgres) return at;
        const pattern = tokens[at + 1];
        let end = at + 1;
        const safe = (value: string): string => value.replace(/\[/g, "\\[");
        if (pattern.kind === "value") out.push(this.values.mark(pattern.index as number, value => typeof value === "string" ? safe(value) : value));
        else if (pattern.kind === "text") out.push(this.text(safe(pattern.text)));
        else {
            const call = isSign(tokens[at + 2], "(");
            const start = at + 1;
            if (call || isSign(pattern, "(")) end = closingOf(tokens, call ? at + 2 : at + 1);
            else while (isSign(tokens[end + 1], ".")) end += 2;
            out.push(this.expression(tokens.slice(start, end + 1)));
        }
        if (!isWord(tokens[end + 1], "ESCAPE")) out.push("ESCAPE '\\'");
        return end;
    }

    /** A call to a function of MySQL. */
    protected call(name: string, inside: SqlToken[]): string {
        const parts = splitByComma(inside);
        const args = (): string[] => parts.map(part => this.expression(part));
        const pg = this.isPostgres;
        switch (name) {
            case "NOW": case "CURRENT_TIMESTAMP": case "UTC_TIMESTAMP": case "SYSDATE": case "LOCALTIMESTAMP": return this.now();
            case "CURDATE": case "CURRENT_DATE": case "UTC_DATE": return pg ? "CURRENT_DATE" : "CAST(SYSUTCDATETIME() AS date)";
            case "IFNULL": return `COALESCE(${args().join(", ")})`;
            case "IF": return `CASE WHEN ${this.condition(parts[0])} THEN ${this.expression(parts[1])} ELSE ${this.expression(parts[2])} END`;
            case "ISNULL": return `CASE WHEN ${args()[0]} IS NULL THEN 1 ELSE 0 END`;
            case "DATABASE": case "SCHEMA": return pg ? "current_schema()" : "SCHEMA_NAME()";
            case "UUID": return pg ? "gen_random_uuid()" : "LOWER(CONVERT(varchar(36), NEWID()))";
            case "RAND": return pg ? "random()" : "RAND()";
            case "CEIL": return pg ? `CEIL(${args()[0]})` : `CEILING(${args()[0]})`;
            case "ROUND": return pg && parts.length === 2 ? `ROUND(CAST(${args()[0]} AS numeric), ${args()[1]})` : `ROUND(${args()[0]}, ${parts[1] ? args()[1] : "0"})`;
            case "LENGTH": return pg ? `octet_length(${args()[0]}::text)` : `DATALENGTH(${args()[0]})`;
            case "CHAR_LENGTH": case "CHARACTER_LENGTH": return pg ? `char_length(${args()[0]})` : `LEN(${args()[0]})`;
            case "SUBSTR": case "SUBSTRING": case "MID": {
                const [text, from, length] = args();
                return `SUBSTRING(${text}, ${from}${length === undefined ? (pg ? "" : ", 2147483647") : `, ${length}`})`;
            }
            case "SUBSTRING_INDEX": {
                // What is before the first separator: the only form that has a short equivalent
                if (parts[2]?.length !== 1 || parts[2][0].text !== "1") this.fail("SUBSTRING_INDEX with a number other than 1");
                const [text, separator] = args();
                return pg ? `split_part(${text}, ${separator}, 1)` : `LEFT(${text}, CHARINDEX(${separator}, ${text} + ${separator}) - 1)`;
            }
            case "WEEKDAY": return pg ? `(EXTRACT(ISODOW FROM ${args()[0]})::int - 1)` : `(DATEDIFF(day, '19000101', ${args()[0]}) % 7)`;
            case "LOCATE": return pg ? `strpos(${args()[1]}, ${args()[0]})` : `CHARINDEX(${args()[0]}, ${args()[1]})`;
            case "MOD": { const [a, b] = args(); return `(${a} % ${b})`; }
            case "SUM": case "AVG": return pg ? `${name}(${this.expression(inside)})` : this.total(name, inside);
            case "COUNT": return isWord(inside[0], "DISTINCT") ? `COUNT(DISTINCT ${this.expression(inside.slice(1))})` : `COUNT(${this.expression(inside)})`;
            case "DATE": return pg ? `(${args()[0]})::date` : `CAST(${args()[0]} AS date)`;
            case "YEAR": case "MONTH": case "DAY": case "HOUR": case "MINUTE":
                return pg ? `EXTRACT(${name} FROM ${args()[0]})::int` : `DATEPART(${name}, ${args()[0]})`;
            case "UNIX_TIMESTAMP": {
                const moment = parts.length === 0 ? this.now() : args()[0];
                return pg ? `FLOOR(EXTRACT(EPOCH FROM ${moment}))::bigint` : `DATEDIFF_BIG(second, '1970-01-01', ${moment})`;
            }
            case "DATE_ADD": case "DATE_SUB": case "ADDDATE": case "SUBDATE": {
                const { amount, unit } = this.interval(parts[1], 0);
                return this.moved(this.expression(parts[0]), name.endsWith("ADD") || name === "ADDDATE" ? "+" : "-", amount, unit);
            }
            case "DATEDIFF": { const [to, from] = args(); return pg ? `((${to})::date - (${from})::date)` : `DATEDIFF(day, ${from}, ${to})`; }
            case "TIMESTAMPDIFF": return this.difference(parts[0][0].upper, this.expression(parts[1]), this.expression(parts[2]));
            case "DATE_FORMAT": return this.dateFormat(this.expression(parts[0]), parts[1][0]);
            case "GROUP_CONCAT": return this.groupConcat(inside);
            case "CAST": case "CONVERT": return this.cast(name, inside, parts);
            case "JSON_EXTRACT": case "JSON_VALUE": case "JSON_UNQUOTE": return this.json(name, parts);
            case "VEC_FROMTEXT": return pg ? `CAST(${args()[0]} AS vector)` : this.fail("The search by meaning (VECTOR)");
            case "VEC_TOTEXT": return pg ? `CAST(${args()[0]} AS text)` : this.fail("The search by meaning (VECTOR)");
            case "VEC_DISTANCE_COSINE": return pg ? `(${args().join(" <=> ")})` : this.fail("The search by meaning (VECTOR)");
            case "VEC_DISTANCE_EUCLIDEAN": return pg ? `(${args().join(" <-> ")})` : this.fail("The search by meaning (VECTOR)");
            case "MATCH": return this.fail("MATCH ... AGAINST");
            case "LAST_INSERT_ID": return this.fail("LAST_INSERT_ID()");
            case "FIELD": {
                const [value, ...list] = args();
                return `CASE ${value} ${list.map((item, index) => `WHEN ${item} THEN ${index + 1}`).join(" ")} ELSE 0 END`;
            }
            case "VERSION": return pg ? "version()" : "@@VERSION";
        }
        if (/^(JSON_|GET_LOCK|RELEASE_LOCK|FROM_UNIXTIME|INET|STR_TO_DATE|FIND_IN_SET|REGEXP_)/.test(name)) this.fail(name);
        return `${name}(${args().join(", ")})`;
    }

    /** A condition: a bare 0/1 column is true when it is not 0. */
    condition(tokens: SqlToken[]): string {
        const pieces = this.pieces(tokens);
        return pieces.length === 1 && !pieces[0].startsWith("(") ? `${pieces[0]} <> 0` : pieces.join(" ");
    }

    /** SQL Server adds whole numbers as int (it overflows) and rounds their average down. */
    private total(name: string, inside: SqlToken[]): string {
        const distinct = isWord(inside[0], "DISTINCT");
        return `${name}(${distinct ? "DISTINCT " : ""}CAST(${this.expression(distinct ? inside.slice(1) : inside)} AS decimal(38, 6)))`;
    }

    private difference(unit: string, from: string, to: string): string {
        const seconds = UNITS[unit]?.seconds;
        if (seconds === undefined) this.fail(`TIMESTAMPDIFF(${unit})`);
        if (seconds === 0) {
            const months = unit === "YEAR" ? 12 : unit === "QUARTER" ? 3 : 1;
            return this.isPostgres
                ? `((EXTRACT(YEAR FROM age(${to}, ${from})) * 12 + EXTRACT(MONTH FROM age(${to}, ${from})))::int / ${months})`
                : `((DATEDIFF(month, ${from}, ${to}) - CASE WHEN DATEADD(month, DATEDIFF(month, ${from}, ${to}), ${from}) > ${to} THEN 1 ELSE 0 END) / ${months})`;
        }
        return this.isPostgres ? `TRUNC(EXTRACT(EPOCH FROM (${to} - ${from})) / ${seconds})::bigint` : `(DATEDIFF_BIG(second, ${from}, ${to}) / ${seconds})`;
    }

    private dateFormat(date: string, format: SqlToken): string {
        if (format.kind !== "text") this.fail("DATE_FORMAT with a format that is not a text");
        const place = this.isPostgres ? 0 : 1;
        const written = format.text.replace(/%[a-zA-Z]/g, part => DATE_PARTS[part]?.[place] ?? this.fail(`DATE_FORMAT ${part}`));
        return this.isPostgres ? `to_char(${date}, ${this.text(written)})` : `FORMAT(${date}, ${this.text(written)}, 'en-US')`;
    }

    private groupConcat(inside: SqlToken[]): string {
        const separatorAt = findWords(inside, ["SEPARATOR"]);
        const separator = this.text(separatorAt === -1 ? "," : inside[separatorAt + 1].text);
        const body = separatorAt === -1 ? inside : inside.slice(0, separatorAt);
        const orderAt = findWords(body, ["ORDER", "BY"]);
        const distinct = isWord(body[0], "DISTINCT");
        const what = this.expression(body.slice(distinct ? 1 : 0, orderAt === -1 ? undefined : orderAt));
        const order = orderAt === -1 ? "" : `ORDER BY ${splitByComma(body.slice(orderAt + 2)).map(part => this.expression(part)).join(", ")}`;
        if (this.isPostgres) return `string_agg(${distinct ? "DISTINCT " : ""}CAST(${what} AS text), ${separator}${distinct ? "" : ` ${order}`})`;
        if (distinct) this.fail("GROUP_CONCAT(DISTINCT ...)");
        return `STRING_AGG(CAST(${what} AS nvarchar(max)), ${separator})${order ? ` WITHIN GROUP (${order})` : ""}`;
    }

    private cast(name: string, inside: SqlToken[], parts: SqlToken[][]): string {
        const asAt = findWords(inside, ["AS"]);
        if (name === "CONVERT" && asAt === -1) return this.expression(parts[0]);
        const type = inside.slice(asAt + 1);
        const what = this.expression(inside.slice(0, asAt));
        const size = isSign(type[1], "(") ? `(${type.slice(2, closingOf(type, 1)).map(token => token.text).join("")})` : "";
        const pg = this.isPostgres;
        switch (type[0].upper) {
            case "CHAR": case "NCHAR": return `CAST(${what} AS ${pg ? "text" : size ? `nvarchar${size}` : "nvarchar(4000)"})`;
            case "UNSIGNED": case "SIGNED": case "INT": case "INTEGER": return `CAST(${what} AS bigint)`;
            case "DECIMAL": return `CAST(${what} AS decimal${size || "(38, 6)"})`;
            case "DATE": return `CAST(${what} AS date)`;
            case "DATETIME": return `CAST(${what} AS ${pg ? "timestamptz" : "datetime2"})`;
            case "DOUBLE": case "FLOAT": return `CAST(${what} AS ${pg ? "double precision" : "float"})`;
            case "BINARY": return what;
            case "JSON": return pg ? `CAST(${what} AS jsonb)` : what;
        }
        return this.fail(`CAST(... AS ${type[0].text})`);
    }

    private json(name: string, parts: SqlToken[][]): string {
        if (name === "JSON_UNQUOTE") return this.expression(parts[0]);
        const path = parts[1]?.[0];
        if (path?.kind !== "text" || !/^\$(\.\w+|\[\d+\])*$/.test(path.text)) this.fail(`${name} with this path`);
        const keys = [...path.text.matchAll(/\.(\w+)|\[(\d+)\]/g)].map(match => match[1] ?? match[2]);
        return this.isPostgres ? `(${this.expression(parts[0])}::jsonb #>> '{${keys.join(",")}}')` : `JSON_VALUE(${this.expression(parts[0])}, '${path.text}')`;
    }

    /** Reads `name`, or name, or db.name from [at]: the last part, and where it ends. */
    protected tableAt(tokens: SqlToken[], at: number): { table: string; end: number } {
        if (!isName(tokens[at])) this.fail("This name of a table");
        let end = at;
        while (isSign(tokens[end + 1], ".")) end += 2;
        return { table: tokens[end].text, end };
    }

    /** [tokens] with each bare name of [changes] replaced by its tokens, between parentheses. */
    protected replaceNames(tokens: SqlToken[], changes: Map<string, SqlToken[]>): SqlToken[] {
        if (changes.size === 0) return tokens;
        return tokens.flatMap((token, at) => {
            const change = isName(token) && !isSign(tokens[at - 1], ".") && !isSign(tokens[at + 1], ".") && !isSign(tokens[at + 1], "(") ? changes.get(token.text) : undefined;
            return change ? grouped(change) : [token];
        });
    }
}

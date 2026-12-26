/*
    Translates the statements that create and change tables (the migrations) from the dialect of Tenshi (MySQL/MariaDB) to
    PostgreSQL and SQL Server. One statement can give several (the table, its indexes, a comment).

    - texts: citext in PostgreSQL and nvarchar in SQL Server, so "Ana" and "ana" are the same value, as in MySQL; the length is a
      CHECK in PostgreSQL. A column with COLLATE utf8mb4_bin is exact.
    - 0/1 columns (tinyint) stay numbers (smallint) on every engine.
    - dates are UTC: timestamptz in PostgreSQL, datetime2 in SQL Server. A datetime keeps its milliseconds: both would round
      it to the next second (MySQL cuts it), and what was saved "now" would be in the future.
    - ON UPDATE CURRENT_TIMESTAMP is written on the column (a comment, or the name of its default) and the translator adds it to each UPDATE.
*/
import { createHash } from "crypto";
import { SqlToken, closingOf, findWords, isName, isSign, isWord, splitByComma } from "tenshi/persistance/Dialect/SqlTokens";
import { VECTORS_IN_BYTES } from "tenshi/persistance/Dialect/EntityTypes";
import { SqlStatements } from "tenshi/persistance/Dialect/SqlStatements";
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";

/** The mark of a column with ON UPDATE CURRENT_TIMESTAMP. */
export const TOUCHED = "tenshi_on_update";

const short = (text: string, max: number): string =>
    text.length <= max ? text : `${text.slice(0, max - 9)}~${createHash("sha1").update(text).digest("hex").slice(0, 8)}`;

/** The name of an index in the engine: in PostgreSQL it is unique in the whole schema, so it takes the one of its table. */
export function indexNameOf(engine: TranslatedEngine, table: string, index: string): string {
    return engine === "postgres" ? short(`${table}.${index}`, 63) : index;
}

/** The name of a rule of a column (its length, its list of values, its default). */
const ruleName = (kind: string, table: string, column: string): string => short(`${kind}_${table}_${column}`, 63);

/** The types of MySQL in each engine; the texts are apart. */
const TYPES: Record<string, [postgres: string, mssql: string]> = {
    TINYINT: ["smallint", "smallint"], SMALLINT: ["smallint", "smallint"], MEDIUMINT: ["integer", "int"], INT: ["integer", "int"], INTEGER: ["integer", "int"],
    BIGINT: ["bigint", "bigint"], BOOLEAN: ["smallint", "smallint"], BOOL: ["smallint", "smallint"], DOUBLE: ["double precision", "float"], FLOAT: ["real", "real"],
    DATE: ["date", "date"], YEAR: ["integer", "int"], BLOB: ["bytea", "varbinary(max)"], MEDIUMBLOB: ["bytea", "varbinary(max)"], LONGBLOB: ["bytea", "varbinary(max)"],
    TINYBLOB: ["bytea", "varbinary(max)"], VARBINARY: ["bytea", "varbinary(max)"], BINARY: ["bytea", "varbinary(max)"], JSON: ["text", "nvarchar(max)"], UUID: ["uuid", "uniqueidentifier"]
};

interface ColumnDefinition {
    name: string;
    /** The type in the engine, with its size. */
    type: string;
    /** NOT NULL; undefined when the statement says nothing. */
    required?: boolean;
    /** The default, written for the engine; null = it has none. */
    default: string | null;
    identity: boolean;
    touched: boolean;
    primary: boolean;
    unique: boolean;
    /** The condition of the values (the length of a text, the list of an enum). */
    check: string | null;
    /** The expression of a generated column. */
    generated: string | null;
}

export class SqlSchema extends SqlStatements {
    /** The statements of the engine for one of MySQL that changes the schema; null when [tokens] is not one. */
    schema(tokens: SqlToken[]): string[] | null {
        const first = tokens[0]?.upper;
        const second = tokens[1]?.upper;
        if (first === "SET" && second === "FOREIGN_KEY_CHECKS") return [];
        // The procedures of MySQL are not made: the framework asks for the same rows with a SELECT
        if (first === "CREATE") {
            if (second === "TABLE") return this.createTable(tokens);
            if (second === "PROCEDURE") return [];
            if (second === "TRIGGER" || second === "FUNCTION") this.fail(`CREATE ${second}`);
            if (second === "INDEX" || tokens[2]?.upper === "INDEX") return this.createIndex(tokens);
            this.fail(`CREATE ${second}`);
        }
        if (first === "ALTER" && second === "TABLE") return this.alterTable(tokens);
        if (first === "RENAME" && second === "TABLE") {
            return splitByComma(tokens.slice(2)).map(item => this.rename(item[0].text, item[item.length - 1].text));
        }
        if (first === "DROP") {
            if (second === "TABLE") return this.dropTables(tokens);
            if (second === "INDEX") return [this.dropIndex(tokens[tokens.findIndex(token => isWord(token, "ON")) + 1].text, tokens[2].text)];
            if (second === "PROCEDURE" || second === "TRIGGER" || second === "FUNCTION") return [];
            this.fail(`DROP ${second}`);
        }
        if (first === "TRUNCATE") {
            const table = this.name(tokens[tokens.length - 1].text);
            return this.isPostgres ? [`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`] : [`DELETE FROM ${table}`, `DBCC CHECKIDENT (${this.text(table)}, RESEED, 0) WITH NO_INFOMSGS`];
        }
        if (first === "OPTIMIZE" || first === "ANALYZE") {
            const table = this.name(tokens[tokens.length - 1].text);
            return [this.isPostgres ? `ANALYZE ${table}` : `UPDATE STATISTICS ${table}`];
        }
        return null;
    }

    //*************************************** */
    //      Tables
    //*************************************** */

    private createTable(tokens: SqlToken[]): string[] {
        const optional = isWord(tokens[2], "IF");
        const { table, end } = this.tableAt(tokens, optional ? 5 : 2);
        if (!isSign(tokens[end + 1], "(")) this.fail("CREATE TABLE ... AS or LIKE");
        const items = splitByComma(tokens.slice(end + 2, closingOf(tokens, end + 1)));
        const lines: string[] = [];
        const after: string[] = [];
        const columns: ColumnDefinition[] = [];
        let primary: string[] = [];
        for (const item of items) {
            const key = this.tableItem(table, item);
            if (key === null) columns.push(this.column(table, item));
            else if (key.kind === "primary") primary = key.columns;
            else if (key.kind === "inside") lines.push(key.sql);
            else after.push(...key.sql);
        }
        for (const column of columns) {
            if (column.primary) primary = [column.name];
            if (column.unique) after.push(...this.index(table, column.name, [column.name], true));
        }
        const written = columns.map(column => this.columnLine(table, column, primary.includes(column.name)));
        if (primary.length > 0) lines.unshift(`CONSTRAINT ${this.name(ruleName("PK", table, "id"))} PRIMARY KEY (${primary.map(column => this.name(column)).join(", ")})`);
        const body = `${this.name(table)} (${[...written, ...lines].join(", ")})`;
        after.push(...columns.filter(column => column.touched).flatMap(column => this.touch(table, column.name)));
        const extension = columns.some(column => /^vector\b/.test(column.type)) ? ["CREATE EXTENSION IF NOT EXISTS vector"] : [];

        if (this.isPostgres) return [...extension, `CREATE TABLE ${optional ? "IF NOT EXISTS " : ""}${body}`, ...after];
        if (!optional) return [`CREATE TABLE ${body}`, ...after];
        // One batch: the indexes only when the table is new
        const quoted = (sql: string): string => `EXEC(N'${sql.replace(/'/g, "''")}')`;
        return [`IF OBJECT_ID(${this.text(this.name(table))}, 'U') IS NULL BEGIN ${[`CREATE TABLE ${body}`, ...after].map(quoted).join("; ")}; END`];
    }

    /** A line of a CREATE TABLE (or what follows an ADD) that is not a column; null when it is one. */
    private tableItem(table: string, item: SqlToken[]): { kind: "primary"; columns: string[] } | { kind: "inside"; sql: string } | { kind: "after"; sql: string[] } | null {
        let rest = item;
        let constraint: string | null = null;
        if (isWord(rest[0], "CONSTRAINT")) {
            constraint = rest[1].text;
            rest = rest.slice(2);
        }
        const named = (open: number): string => constraint ?? (open > 0 && isName(rest[open - 1]) && !isWord(rest[open - 1], "KEY", "INDEX", "UNIQUE") ? rest[open - 1].text : "");
        const open = rest.findIndex(token => isSign(token, "("));
        const list = (at: number): string[] => splitByComma(rest.slice(at + 1, closingOf(rest, at))).map(column => column[0].text);
        if (isWord(rest[0], "PRIMARY")) return { kind: "primary", columns: list(open) };
        if (isWord(rest[0], "FOREIGN")) return { kind: "inside", sql: this.foreignKey(table, constraint, rest) };
        if (isWord(rest[0], "CHECK")) return { kind: "inside", sql: `${constraint ? `CONSTRAINT ${this.name(constraint)} ` : ""}CHECK (${this.condition(rest.slice(2, closingOf(rest, 1)))})` };
        if (isWord(rest[0], "UNIQUE")) return { kind: "after", sql: this.index(table, named(open) || list(open).join("_"), list(open), true) };
        if (isWord(rest[0], "INDEX", "KEY")) return { kind: "after", sql: this.index(table, named(open) || list(open).join("_"), list(open), false) };
        if (isWord(rest[0], "FULLTEXT")) return { kind: "after", sql: this.fullText(table, named(open) || "fulltext", list(open)) };
        if (isWord(rest[0], "VECTOR") && isWord(rest[1], "INDEX", "KEY")) return { kind: "after", sql: this.vectorIndex(table, named(open), list(open)[0], rest) };
        return null;
    }

    private foreignKey(table: string, constraint: string | null, item: SqlToken[]): string {
        const own = item.findIndex(token => isSign(token, "("));
        const ownEnd = closingOf(item, own);
        const { table: other, end } = this.tableAt(item, ownEnd + 2);
        const otherEnd = closingOf(item, end + 1);
        const names = (from: number, to: number): string => splitByComma(item.slice(from + 1, to)).map(column => this.name(column[0].text)).join(", ");
        const words = item.slice(otherEnd + 1).map(token => token.upper).join(" ").replace(/RESTRICT/g, "NO ACTION");
        const name = constraint ?? ruleName("FK", table, item[own + 1].text);
        return `CONSTRAINT ${this.name(name)} FOREIGN KEY (${names(own, ownEnd)}) REFERENCES ${this.name(other)} (${names(end + 1, otherEnd)}) ${words}`.trim();
    }

    private dropTables(tokens: SqlToken[]): string[] {
        const optional = isWord(tokens[2], "IF");
        const tables = splitByComma(tokens.slice(optional ? 4 : 2)).map(item => item[0].text);
        if (this.isPostgres) return [`DROP TABLE ${optional ? "IF EXISTS " : ""}${tables.map(table => this.name(table)).join(", ")} CASCADE`];
        return tables.flatMap(table => [
            // The foreign keys of other tables that point at this one would stop the DROP
            "DECLARE @drop nvarchar(max) = N''; SELECT @drop = @drop + N'ALTER TABLE ' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' " +
            `FROM sys.foreign_keys WHERE referenced_object_id = OBJECT_ID(${this.text(this.name(table))}); EXEC sp_executesql @drop;`,
            `DROP TABLE ${optional ? "IF EXISTS " : ""}${this.name(table)}`
        ]);
    }

    private rename(from: string, to: string): string {
        return this.isPostgres ? `ALTER TABLE ${this.name(from)} RENAME TO ${this.name(to)}` : `EXEC sp_rename ${this.text(from)}, ${this.text(to)}`;
    }

    //*************************************** */
    //      Columns
    //*************************************** */

    /** Reads `name` type [size] [options] */
    private column(table: string, item: SqlToken[]): ColumnDefinition {
        const name = item[0].text;
        const kind = item[1].upper;
        let at = 2;
        let size: SqlToken[] = [];
        if (isSign(item[2], "(")) {
            const end = closingOf(item, 2);
            size = item.slice(3, end);
            at = end + 1;
        }
        const definition: ColumnDefinition = { name, type: "", default: null, identity: false, touched: false, primary: false, unique: false, check: null, generated: null };
        let unsigned = false;
        let exact = false;
        while (at < item.length) {
            const word = item[at].upper;
            if (word === "UNSIGNED") { unsigned = true; at++; }
            else if (word === "ZEROFILL" || word === "SIGNED" || word === "FIRST" || word === "STORED" || word === "VIRTUAL" || word === "PERSISTENT") at++;
            else if (word === "NOT") { definition.required = true; at += 2; }
            else if (word === "NULL") { definition.required = false; at++; }
            else if (word === "AUTO_INCREMENT") { definition.identity = true; at++; }
            else if (word === "PRIMARY") { definition.primary = true; at += 2; }
            else if (word === "UNIQUE") { definition.unique = true; at += isWord(item[at + 1], "KEY") ? 2 : 1; }
            else if (word === "COMMENT" || word === "AFTER") at += 2;
            else if (word === "CHARACTER") at += 3;
            else if (word === "CHARSET") at += 2;
            else if (word === "COLLATE") { exact = /_bin$/i.test(item[at + 1].text); at += 2; }
            else if (word === "ON" && isWord(item[at + 1], "UPDATE")) { definition.touched = true; at += isSign(item[at + 3], "(") ? closingOf(item, at + 3) - at + 1 : 3; }
            else if (word === "DEFAULT") {
                let end = at + 1;
                if (isSign(item[end], "(")) end = closingOf(item, end);
                else if (isSign(item[end], "-")) end++;
                else if (isSign(item[end + 1], "(")) end = closingOf(item, end + 1);
                definition.default = isWord(item[at + 1], "NULL") ? null : this.expression(item.slice(at + 1, end + 1));
                at = end + 1;
            } else if (word === "GENERATED" || word === "AS") {
                const open = item.findIndex((token, index) => index > at && isSign(token, "("));
                const end = closingOf(item, open);
                definition.generated = this.generated(item.slice(open + 1, end));
                at = end + 1;
            } else if (word === "CHECK") {
                const end = closingOf(item, at + 1);
                definition.check = this.condition(item.slice(at + 2, end));
                at = end + 1;
            } else this.fail(`"${item.slice(at).map(token => token.text).join(" ")}" in the column ${table}.${name}`);
        }
        this.typeOf(definition, kind, size, unsigned, exact);
        if (this.isPostgres && VECTORS_IN_BYTES.has(`${table}.${definition.name}`)) definition.type = "vector";
        return definition;
    }

    private typeOf(definition: ColumnDefinition, kind: string, size: SqlToken[], unsigned: boolean, exact: boolean): void {
        const pg = this.isPostgres;
        const sizeText = size.map(token => token.text).join("");
        const limit = (length: number): void => { definition.check ??= `char_length(${this.name(definition.name)}) <= ${length}`; };
        if (kind === "ENUM") {
            const items = size.filter(token => token.kind === "text");
            definition.type = pg ? "citext" : `nvarchar(${Math.max(20, ...items.map(token => token.text.length))})`;
            definition.check = `${this.name(definition.name)} IN (${items.map(token => this.text(token.text)).join(", ")})`;
        } else if (kind === "VARCHAR" || kind === "CHAR") {
            if (pg) {
                definition.type = exact ? `varchar(${sizeText || 1})` : "citext";
                if (!exact) limit(Number(sizeText || 1));
            } else definition.type = `nvarchar(${Number(sizeText || 1) > 4000 ? "max" : sizeText || 1})${exact ? " COLLATE Latin1_General_100_BIN2" : ""}`;
        } else if (kind === "TEXT" || kind === "TINYTEXT" || kind === "MEDIUMTEXT" || kind === "LONGTEXT") {
            definition.type = pg ? (exact ? "text" : "citext") : `nvarchar(max)${exact ? " COLLATE Latin1_General_100_BIN2" : ""}`;
        } else if (kind === "DATETIME" || kind === "TIMESTAMP") definition.type = pg ? `timestamptz(${sizeText || 3})` : `datetime2(${sizeText || 3})`;
        else if (kind === "TIME") definition.type = `time(${sizeText || 0})`;
        else if (kind === "DECIMAL" || kind === "NUMERIC") definition.type = `decimal(${sizeText || "10,0"})`;
        else if (kind === "VECTOR") definition.type = pg ? `vector(${sizeText})` : this.fail("A column of type VECTOR");
        else if (TYPES[kind]) definition.type = unsigned && (kind === "INT" || kind === "INTEGER") ? "bigint" : TYPES[kind][pg ? 0 : 1];
        else this.fail(`The type ${kind}`);
        // A number written as a text ('0'), or a text written as a number, takes the type of the column in both engines
    }

    /** A generated column: PostgreSQL only takes functions that always answer the same (|| instead of concat). */
    private generated(tokens: SqlToken[]): string {
        return this.isPostgres ? new GeneratedWriter(this.engine, this.values).expression(tokens) : this.expression(tokens);
    }

    private columnLine(table: string, column: ColumnDefinition, primary = false): string {
        const name = this.name(column.name);
        if (column.generated !== null) {
            return this.isPostgres ? `${name} ${column.type} GENERATED ALWAYS AS ((${column.generated})::${column.type}) STORED`
                : `${name} AS (CAST(${column.generated} AS ${column.type})) PERSISTED`;
        }
        let line = `${name} ${column.type}`;
        if (column.identity) line += this.isPostgres ? " GENERATED BY DEFAULT AS IDENTITY" : " IDENTITY(1, 1)";
        line += column.required || primary ? " NOT NULL" : " NULL";
        if (column.default !== null) {
            line += this.isPostgres ? ` DEFAULT ${column.default}`
                : ` CONSTRAINT ${this.name(ruleName(column.touched ? `DF_${TOUCHED}` : "DF", table, column.name))} DEFAULT ${column.default}`;
        }
        if (column.check !== null) line += ` CONSTRAINT ${this.name(ruleName("CK", table, column.name))} CHECK (${column.check})`;
        return line;
    }

    /** Remembers that the column changes with each UPDATE (in SQL Server the name of its default says it). */
    private touch(table: string, column: string): string[] {
        return this.isPostgres ? [`COMMENT ON COLUMN ${this.name(table)}.${this.name(column)} IS '${TOUCHED}'`] : [];
    }

    //*************************************** */
    //      ALTER TABLE
    //*************************************** */

    private alterTable(tokens: SqlToken[]): string[] {
        const { table, end } = this.tableAt(tokens, 2);
        return splitByComma(tokens.slice(end + 1)).flatMap(item => this.alterItem(table, item));
    }

    private alterItem(table: string, item: SqlToken[]): string[] {
        const target = `ALTER TABLE ${this.name(table)}`;
        const verb = item[0].upper;
        let rest = item.slice(1);
        const isKey = (token: SqlToken | undefined): boolean => isWord(token, "INDEX", "KEY");
        if (verb === "ADD") {
            if (isWord(rest[0], "COLUMN")) rest = rest.slice(1);
            const optional = isWord(rest[0], "IF");
            if (optional) rest = rest.slice(3);
            if (isSign(rest[0], "(")) return splitByComma(rest.slice(1, closingOf(rest, 0))).flatMap(column => this.addColumn(table, column, optional));
            const key = this.tableItem(table, rest);
            if (key === null) return this.addColumn(table, rest, optional);
            if (key.kind === "after") return key.sql;
            return [`${target} ADD ${key.kind === "primary" ? `CONSTRAINT ${this.name(ruleName("PK", table, "id"))} PRIMARY KEY (${key.columns.map(column => this.name(column)).join(", ")})` : key.sql}`];
        }
        if (verb === "DROP") {
            if (isWord(rest[0], "FOREIGN")) return [`${target} DROP CONSTRAINT ${this.name(rest[2].text)}`];
            if (isWord(rest[0], "CONSTRAINT")) return [`${target} DROP CONSTRAINT ${this.name(rest[1].text)}`];
            if (isWord(rest[0], "PRIMARY")) return [`${target} DROP CONSTRAINT ${this.name(ruleName("PK", table, "id"))}`];
            if (isKey(rest[0])) return [this.dropIndex(table, rest[rest.length - 1].text)];
            if (isWord(rest[0], "COLUMN")) rest = rest.slice(1);
            const optional = isWord(rest[0], "IF");
            const column = rest[rest.length - 1].text;
            if (this.isPostgres) return [`${target} DROP COLUMN ${optional ? "IF EXISTS " : ""}${this.name(column)} CASCADE`];
            return [this.dropRules(table, column, true), `${target} DROP COLUMN ${optional ? "IF EXISTS " : ""}${this.name(column)}`];
        }
        if (verb === "MODIFY" || verb === "CHANGE") {
            if (isWord(rest[0], "COLUMN")) rest = rest.slice(1);
            const before = rest[0].text;
            const column = this.column(table, verb === "CHANGE" ? rest.slice(1) : rest);
            const renamed = before === column.name ? []
                : [this.renameColumn(table, before, column.name)];
            return [...this.dropRulesOf(table, before), ...renamed, ...this.changeColumn(table, column)];
        }
        if (verb === "RENAME") {
            if (isKey(rest[0])) return [this.renameIndex(table, rest[1].text, rest[3].text)];
            if (isWord(rest[0], "COLUMN")) return [this.renameColumn(table, rest[1].text, rest[3].text)];
            return [this.rename(table, rest[rest.length - 1].text)];
        }
        if (verb === "ALTER") {
            const column = rest[isWord(rest[0], "COLUMN") ? 1 : 0].text;
            const defaultAt = findWords(rest, ["DEFAULT"]);
            if (isWord(rest[rest.length - 1], "DEFAULT")) return this.isPostgres ? [`${target} ALTER COLUMN ${this.name(column)} DROP DEFAULT`] : [this.dropRules(table, column, false)];
            const value = this.expression(rest.slice(defaultAt + 1));
            return this.isPostgres ? [`${target} ALTER COLUMN ${this.name(column)} SET DEFAULT ${value}`]
                : [this.dropRules(table, column, false), `${target} ADD CONSTRAINT ${this.name(ruleName("DF", table, column))} DEFAULT ${value} FOR ${this.name(column)}`];
        }
        if (["ENGINE", "CONVERT", "DEFAULT", "COLLATE", "CHARACTER", "ROW_FORMAT", "COMMENT", "AUTO_INCREMENT"].includes(verb)) return [];
        return this.fail(`ALTER TABLE ... ${item.map(token => token.text).join(" ")}`);
    }

    private addColumn(table: string, item: SqlToken[], optional: boolean): string[] {
        const column = this.column(table, item);
        const line = this.columnLine(table, column);
        // SQL Server gives the default to the rows that are there only when the column cannot be empty, as MySQL does with both
        const values = !this.isPostgres && column.default !== null && !column.required ? " WITH VALUES" : "";
        const add = this.isPostgres ? `ALTER TABLE ${this.name(table)} ADD COLUMN ${optional ? "IF NOT EXISTS " : ""}${line}`
            : `${optional ? `IF COL_LENGTH(${this.text(this.name(table))}, ${this.text(column.name)}) IS NULL ` : ""}ALTER TABLE ${this.name(table)} ADD ${line}${values}`;
        return [add, ...(column.touched ? this.touch(table, column.name) : []), ...(column.unique ? this.index(table, column.name, [column.name], true) : [])];
    }

    private changeColumn(table: string, column: ColumnDefinition): string[] {
        const target = `ALTER TABLE ${this.name(table)}`;
        const name = this.name(column.name);
        const check = column.check === null ? [] : [`${target} ADD CONSTRAINT ${this.name(ruleName("CK", table, column.name))} CHECK (${column.check})`];
        if (this.isPostgres) {
            return [`${target} ALTER COLUMN ${name} DROP DEFAULT`, `${target} ALTER COLUMN ${name} TYPE ${column.type} USING ${name}::${column.type}`,
                `${target} ALTER COLUMN ${name} ${column.required ? "SET" : "DROP"} NOT NULL`,
                ...(column.default === null ? [] : [`${target} ALTER COLUMN ${name} SET DEFAULT ${column.default}`]), ...check, ...(column.touched ? this.touch(table, column.name) : [])];
        }
        return [this.withoutIndexes(table, column.name, `ALTER TABLE ${this.name(table)} ALTER COLUMN ${name} ${column.type} ${column.required ? "NOT NULL" : "NULL"}`), ...(column.default === null ? []
            : [`${target} ADD CONSTRAINT ${this.name(ruleName(column.touched ? `DF_${TOUCHED}` : "DF", table, column.name))} DEFAULT ${column.default} FOR ${name}`]), ...check];
    }

    private renameColumn(table: string, from: string, to: string): string {
        if (this.isPostgres) return `ALTER TABLE ${this.name(table)} RENAME COLUMN ${this.name(from)} TO ${this.name(to)}`;
        return this.withoutIndexes(table, from, `EXEC sp_rename ${this.text(`${this.name(table)}.${this.name(from)}`)}, ${this.text(to)}, 'COLUMN'`, to);
    }

    /** SQL Server does not change a column that an index uses: the indexes go away and come back in the same batch (with [renamed], on the new name). */
    private withoutIndexes(table: string, column: string, change: string, renamed: string | null = null): string {
        const object = this.text(this.name(table));
        return "DECLARE @off nvarchar(max) = N'', @on nvarchar(max) = N''; " +
            "SELECT @off = @off + N'DROP INDEX ' + QUOTENAME(i.name) + N' ON ' + QUOTENAME(OBJECT_NAME(i.object_id)) + N';', " +
            "@on = @on + N'CREATE ' + CASE WHEN i.is_unique = 1 THEN N'UNIQUE ' ELSE N'' END + N'INDEX ' + QUOTENAME(i.name) + N' ON ' + QUOTENAME(OBJECT_NAME(i.object_id)) + N' (' + " +
            "(SELECT STRING_AGG(QUOTENAME(c.name), N', ') WITHIN GROUP (ORDER BY k.key_ordinal) FROM sys.index_columns k JOIN sys.columns c ON c.object_id = k.object_id AND c.column_id = k.column_id " +
            "WHERE k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0) + N')' + COALESCE(N' WHERE ' + i.filter_definition, N'') + N';' " +
            `FROM sys.indexes i WHERE i.object_id = OBJECT_ID(${object}) AND i.is_primary_key = 0 AND i.type = 2 AND (EXISTS (SELECT 1 FROM sys.index_columns k JOIN sys.columns c ` +
            `ON c.object_id = k.object_id AND c.column_id = k.column_id WHERE k.object_id = i.object_id AND k.index_id = i.index_id AND c.name = ${this.text(column)}) ` +
            `OR i.filter_definition LIKE ${this.text(`%\\[${column}\\]%`)} ESCAPE '\\'); EXEC sp_executesql @off; ${change}; ` +
            (renamed === null ? "" : `SET @on = REPLACE(@on, ${this.text(this.name(column))}, ${this.text(this.name(renamed))}); `) + "EXEC sp_executesql @on;";
    }

    private dropRulesOf(table: string, column: string): string[] {
        return this.isPostgres ? [`ALTER TABLE ${this.name(table)} DROP CONSTRAINT IF EXISTS ${this.name(ruleName("CK", table, column))}`] : [this.dropRules(table, column, false)];
    }

    /** SQL Server: takes the default and the conditions off a column (and its indexes when the column goes away). */
    private dropRules(table: string, column: string, indexes: boolean): string {
        const object = `OBJECT_ID(${this.text(this.name(table))})`;
        const where = `parent_object_id = ${object} AND parent_column_id = COLUMNPROPERTY(${object}, ${this.text(column)}, 'ColumnId')`;
        const drop = `N'ALTER TABLE ${this.name(table)} DROP CONSTRAINT ' + QUOTENAME(name) + N';'`;
        return `DECLARE @rules nvarchar(max) = N''; SELECT @rules = @rules + ${drop} FROM sys.default_constraints WHERE ${where}; ` +
            `SELECT @rules = @rules + ${drop} FROM sys.check_constraints WHERE ${where}; ` +
            (indexes ? `SELECT @rules = @rules + N'DROP INDEX ' + QUOTENAME(i.name) + N' ON ${this.name(table)};' FROM sys.indexes i WHERE i.object_id = ${object} AND i.is_primary_key = 0 AND i.type = 2 AND ` +
                `EXISTS (SELECT 1 FROM sys.index_columns k WHERE k.object_id = i.object_id AND k.index_id = i.index_id AND k.column_id = COLUMNPROPERTY(${object}, ${this.text(column)}, 'ColumnId')); ` : "") +
            "EXEC sp_executesql @rules;";
    }

    //*************************************** */
    //      Indexes
    //*************************************** */

    private createIndex(tokens: SqlToken[]): string[] {
        const at = tokens.findIndex(token => isWord(token, "INDEX"));
        const name = tokens[at + 1].text;
        const { table, end } = this.tableAt(tokens, at + 3);
        const columns = splitByComma(tokens.slice(end + 2, closingOf(tokens, end + 1))).map(column => column[0].text);
        if (isWord(tokens[1], "FULLTEXT")) return this.fullText(table, name, columns);
        if (isWord(tokens[1], "VECTOR")) return this.vectorIndex(table, name, columns[0], tokens);
        return this.index(table, name, columns, isWord(tokens[1], "UNIQUE"));
    }

    private index(table: string, name: string, columns: string[], unique: boolean): string[] {
        const physical = indexNameOf(this.engine, table, name);
        if (this.isPostgres) {
            // The empty values go first, as MySQL orders them, so ORDER BY can use the index
            const sql = [`CREATE ${unique ? "UNIQUE " : ""}INDEX ${this.name(physical)} ON ${this.name(table)} (${columns.map(column => `${this.name(column)} NULLS FIRST`).join(", ")})`];
            return physical === `${table}.${name}` ? sql : [...sql, `COMMENT ON INDEX ${this.name(physical)} IS ${this.text(name)}`];
        }
        const create = `CREATE ${unique ? "UNIQUE " : ""}INDEX ${this.name(physical)} ON ${this.name(table)} (${columns.map(column => this.name(column)).join(", ")})`;
        if (!unique) return [create];
        // SQL Server takes two empty values as equal: the rule only looks at the rows that have every value. scope_key is generated
        // (a filter cannot use it) and it is empty in a deleted row.
        const object = this.text(this.name(table));
        return [`DECLARE @filter nvarchar(max); SELECT @filter = STRING_AGG(CASE WHEN c.is_computed = 1 THEN N'[is_deleted] = 0' ELSE QUOTENAME(c.name) + N' IS NOT NULL' END, N' AND ') ` +
            `FROM sys.columns c WHERE c.object_id = OBJECT_ID(${object}) AND c.name IN (${columns.map(column => this.text(column)).join(", ")}) AND (c.is_nullable = 1 OR c.is_computed = 1) ` +
            `AND (c.is_computed = 0 OR COL_LENGTH(${object}, 'is_deleted') IS NOT NULL); ` +
            `DECLARE @index nvarchar(max) = ${this.text(create)} + COALESCE(N' WHERE ' + @filter, N''); EXEC sp_executesql @index;`];
    }

    private dropIndex(table: string, name: string): string {
        return this.isPostgres ? `DROP INDEX ${this.name(indexNameOf(this.engine, table, name))}` : `DROP INDEX ${this.name(name)} ON ${this.name(table)}`;
    }

    private renameIndex(table: string, from: string, to: string): string {
        return this.isPostgres ? `ALTER INDEX ${this.name(indexNameOf(this.engine, table, from))} RENAME TO ${this.name(indexNameOf(this.engine, table, to))}`
            : `EXEC sp_rename ${this.text(`${this.name(table)}.${this.name(from)}`)}, ${this.text(to)}, 'INDEX'`;
    }

    /** FULLTEXT: a GIN index in PostgreSQL; SQL Server needs a component that is not always there, so it goes without it. */
    private fullText(table: string, name: string, columns: string[]): string[] {
        if (!this.isPostgres) return [];
        return [`CREATE INDEX ${this.name(indexNameOf(this.engine, table, name))} ON ${this.name(table)} USING gin (${fullTextOf(columns.map(column => this.name(column)))})`];
    }

    private vectorIndex(table: string, name: string, column: string, item: SqlToken[]): string[] {
        if (!this.isPostgres) this.fail("VECTOR INDEX");
        const euclidean = item.some(token => isWord(token, "EUCLIDEAN"));
        return [`CREATE INDEX ${this.name(indexNameOf(this.engine, table, name || column))} ON ${this.name(table)} USING hnsw (${this.name(column)} ${euclidean ? "vector_l2_ops" : "vector_cosine_ops"})`];
    }
}

/** The words of some columns, as the full text index of PostgreSQL keeps them. */
export const fullTextOf = (columns: string[]): string => `to_tsvector('simple'::regconfig, ${columns.map(column => `coalesce(${column}::text, '')`).join(" || ' ' || ")})`;

/** The expression of a generated column for PostgreSQL. */
class GeneratedWriter extends SqlStatements {
    protected call(name: string, inside: SqlToken[]): string {
        if (name === "CONCAT") return `(${splitByComma(inside).map(part => `${this.expression(part)}::text`).join(" || ")})`;
        return super.call(name, inside);
    }
}

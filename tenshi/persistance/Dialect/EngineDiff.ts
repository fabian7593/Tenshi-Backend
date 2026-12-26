/*
    What the database of PostgreSQL or SQL Server lacks to match the entities, for npm run migration:generate and for the tests of the
    migrations. The answer is written in the SQL of Tenshi (MySQL), as every migration, so it runs on the four engines.

    It compares the tables, the columns (their type and whether they can be empty), the indexes and the foreign keys. A table that no
    entity has stays as it is. In PostgreSQL a text has no length in its type, so a change of length alone is not seen.
*/
import type { DataSource, EntityMetadata } from "typeorm";
import type { ColumnMetadata } from "typeorm/metadata/ColumnMetadata";
import { originalOptionsOf } from "tenshi/persistance/Dialect/EntityTypes";
import { translateSql } from "tenshi/persistance/Dialect/EngineConnection";
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";

export interface SchemaChanges { up: string[]; down: string[] }

const name = (text: string): string => `\`${text}\``;
const names = (columns: string[]): string => columns.map(name).join(", ");
const literal = (value: unknown): string => typeof value === "number" ? String(value) : typeof value === "boolean" ? (value ? "1" : "0") : `'${String(value).replace(/'/g, "''")}'`;

/** The other names that the catalog gives to a type. */
const SAME_TYPE: Record<string, string> = {
    varchar: "character varying", char: "character", bpchar: "character", timestamptz: "timestamp with time zone", int: "integer", int4: "integer", int8: "bigint",
    int2: "smallint", decimal: "numeric", "double precision": "float", bool: "boolean"
};
const typeName = (type: string): string => {
    const base = type.toLowerCase().replace(/\s*\(.*$/, "").trim();
    return SAME_TYPE[base] ?? base;
};

/** The options of a column. The one of a relation has the type of the column it points at. */
function optionsOf(column: ColumnMetadata): any {
    const own = originalOptionsOf(column);
    if (own?.type !== undefined || !column.referencedColumn) return own ?? {};
    const { type, length, unsigned } = optionsOf(column.referencedColumn);
    return { ...own, type, length, unsigned };
}

/** `name` type options, as a migration writes it. */
export function columnDefinition(column: ColumnMetadata): string {
    const options: any = optionsOf(column);
    const given = options.type;
    let type = given === String || given === undefined ? "varchar" : given === Number ? "int" : given === Boolean || given === "boolean" ? "tinyint" : given === Date ? "datetime" : String(given);
    if (given === undefined) {
        const own = column.type as any;
        if (column.isCreateDate || column.isUpdateDate || column.isDeleteDate || own === Date) type = "datetime";
        else if (own === Number || column.isGenerated && column.generationStrategy === "increment") type = "int";
        else if (own === Boolean) type = "tinyint";
    }
    if (type === "uuid") type = "varchar(36)";
    else if (type === "tinyint" && (given === Boolean || given === "boolean")) type += "(1)";
    else if (type === "varchar" || type === "char" || type === "vector") type += `(${options.length || 255})`;
    else if (type === "decimal") type += `(${options.precision ?? 10}, ${options.scale ?? 0})`;
    else if (type === "enum") type += `(${(Array.isArray(options.enum) ? options.enum : Object.values(options.enum ?? {})).map(literal).join(", ")})`;
    else if (/^(datetime|timestamp)$/.test(type)) {
        const precision = options.precision ?? (column.isCreateDate || column.isUpdateDate ? 6 : undefined);
        if (precision) type += `(${precision})`;
    }
    if (options.unsigned) type += " UNSIGNED";

    let line = `${name(column.databaseName)} ${type}`;
    if (column.asExpression) return `${line} AS (${column.asExpression}) ${column.generatedType ?? "VIRTUAL"}`;
    line += column.isNullable ? " NULL" : " NOT NULL";
    if (column.isGenerated && column.generationStrategy === "increment") return `${line} AUTO_INCREMENT`;
    const now = `CURRENT_TIMESTAMP${/\(6\)/.test(type) ? "(6)" : ""}`;
    if (typeof options.default === "function") line += ` DEFAULT ${options.default()}`;
    else if (options.default !== undefined && options.default !== null) line += ` DEFAULT ${literal(options.default)}`;
    else if (column.isCreateDate || column.isUpdateDate) line += ` DEFAULT ${now}`;
    if (options.onUpdate || column.isUpdateDate && options.onUpdate === undefined && options.default === undefined) line += ` ON UPDATE ${options.onUpdate ?? now}`;
    return line;
}

/** The type that a migration with [definition] gives to the column in [engine]. */
function expectedType(engine: TranslatedEngine, table: string, definition: string): { type: string; length: number | null } {
    const create = translateSql(engine, `CREATE TABLE ${name(table)} (${definition})`).find(statement => statement.sql.startsWith("CREATE TABLE"))!;
    const written = /^\s*(?:"[^"]*"|\[[^\]]*\])\s+(.*)$/s.exec(create.sql.slice(create.sql.indexOf("(") + 1))?.[1] ?? "";
    const type = /^(timestamptz|double precision|[a-z0-9]+)\s*(\((\w+)\))?/i.exec(written);
    return { type: typeName(type?.[1] ?? written), length: type?.[3] && /^\d+$/.test(type[3]) ? Number(type[3]) : null };
}

interface IndexFacts { name: string; unique: boolean; columns: string[] }
const keyOf = (index: IndexFacts): string => `${index.unique}:${index.columns.join(",")}`;

/** The indexes the entity asks for (a FULLTEXT and a VECTOR one are made by hand in their migration). */
function indexesOf(metadata: EntityMetadata): IndexFacts[] {
    const own = metadata.ownIndices.filter(index => !index.isFulltext && !index.isSpatial && index.synchronize !== false)
        .map(index => ({ name: index.name, unique: index.isUnique, columns: index.columns.map(column => column.databaseName) }));
    const unique = metadata.ownUniques.map(item => ({ name: item.name, unique: true, columns: item.columns.map(column => column.databaseName) }));
    return [...own, ...unique];
}

export async function engineDiff(dataSource: DataSource, engine: TranslatedEngine): Promise<SchemaChanges> {
    const up: string[] = [];
    const down: string[] = [];
    const change = (forward: string, back: string): void => { up.push(forward); down.unshift(back); };
    const all = async (sql: string): Promise<any[]> => dataSource.query(sql);
    const columns = await all("SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, DATA_TYPE AS type, IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()");
    const indexes = await all("SELECT TABLE_NAME AS tableName, INDEX_NAME AS name, COLUMN_NAME AS columnName, NON_UNIQUE AS repeats, INDEX_TYPE AS kind FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX");
    const links = await all("SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, REFERENCED_TABLE_NAME AS other FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL");

    const seen = new Set<string>();
    const foreignKeys: Array<() => void> = [];
    for (const metadata of dataSource.entityMetadatas) {
        if (metadata.tableType !== "regular" && metadata.tableType !== "junction" || seen.has(metadata.tableName)) continue;
        seen.add(metadata.tableName);
        const table = metadata.tableName;
        const existing = new Map(columns.filter(column => column.tableName === table).map(column => [column.name, column]));
        const wanted = indexesOf(metadata);
        const isNew = existing.size === 0;
        if (isNew) {
            const lines = metadata.columns.map(columnDefinition);
            for (const index of wanted) lines.push(`${index.unique ? "UNIQUE " : ""}INDEX ${name(index.name)} (${names(index.columns)})`);
            if (metadata.primaryColumns.length > 0) lines.push(`PRIMARY KEY (${names(metadata.primaryColumns.map(column => column.databaseName))})`);
            change(`CREATE TABLE ${name(table)} (${lines.join(", ")}) ENGINE=InnoDB`, `DROP TABLE ${name(table)}`);
        } else {
            for (const column of metadata.columns) {
                const definition = columnDefinition(column);
                const there = existing.get(column.databaseName);
                existing.delete(column.databaseName);
                if (!there) { change(`ALTER TABLE ${name(table)} ADD ${definition}`, `ALTER TABLE ${name(table)} DROP COLUMN ${name(column.databaseName)}`); continue; }
                if (column.asExpression) continue;
                const expected = expectedType(engine, table, definition);
                const sameLength = expected.length === null || there.length === null || Number(there.length) === expected.length;
                const sameEmpty = column.isPrimary || (there.nullable === "YES") === column.isNullable;
                if (typeName(there.type) === expected.type && sameLength && sameEmpty) continue;
                change(`ALTER TABLE ${name(table)} MODIFY ${definition}`, `-- ${table}.${column.databaseName} was ${there.type}${there.length ? `(${there.length})` : ""}${there.nullable === "YES" ? " NULL" : " NOT NULL"}: write here how it goes back`);
            }
            for (const gone of existing.values()) {
                change(`ALTER TABLE ${name(table)} DROP COLUMN ${name(gone.name)}`, `-- ${table}.${gone.name} was ${gone.type}${gone.length ? `(${gone.length})` : ""}: write here how it goes back`);
            }
            const found = new Map<string, IndexFacts>();
            for (const row of indexes) {
                if (row.tableName !== table || row.name === "PRIMARY" || !/^(BTREE|CLUSTERED|NONCLUSTERED)$/.test(row.kind)) continue;
                const index: IndexFacts = found.get(row.name) ?? { name: row.name, unique: Number(row.repeats) === 0, columns: [] };
                index.columns.push(row.columnName);
                found.set(row.name, index);
            }
            const present = [...found.values()].filter(index => index.columns.every(column => column !== null));
            for (const index of wanted) {
                if (present.some(item => keyOf(item) === keyOf(index))) continue;
                change(`CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${name(index.name)} ON ${name(table)} (${names(index.columns)})`, `DROP INDEX ${name(index.name)} ON ${name(table)}`);
            }
            for (const index of present) {
                if (wanted.some(item => keyOf(item) === keyOf(index)) || index.columns.some(column => existing.has(column))) continue;
                change(`DROP INDEX ${name(index.name)} ON ${name(table)}`, `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${name(index.name)} ON ${name(table)} (${names(index.columns)})`);
            }
        }
        for (const key of metadata.foreignKeys) {
            const other = key.referencedEntityMetadata.tableName;
            if (links.some(link => link.tableName === table && link.name === key.columnNames[0] && link.other === other)) continue;
            // After every new table: the one it points at may come later
            foreignKeys.push(() => change(`ALTER TABLE ${name(table)} ADD CONSTRAINT ${name(key.name)} FOREIGN KEY (${names(key.columnNames)}) REFERENCES ${name(other)} (${names(key.referencedColumnNames)})` +
                `${key.onDelete ? ` ON DELETE ${key.onDelete}` : ""}${key.onUpdate ? ` ON UPDATE ${key.onUpdate}` : ""}`, `ALTER TABLE ${name(table)} DROP FOREIGN KEY ${name(key.name)}`));
        }
    }
    foreignKeys.forEach(add => add());
    return { up, down };
}

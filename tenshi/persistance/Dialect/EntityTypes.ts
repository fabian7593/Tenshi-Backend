/*
    The columns of the entities say their type in MySQL ("datetime", "tinyint", "mediumtext"). For PostgreSQL and SQL Server each one gets
    the type of that engine, the same that SqlSchema.ts gives to the tables, and the values arrive as MySQL gives them:
    a bigint as a text, a decimal as a text with its decimals, a JSON as an object, a 0/1 as a number.
*/
import { ColumnOptions, getMetadataArgsStorage, ValueTransformer } from "typeorm";
import type { ColumnMetadataArgs } from "typeorm/metadata-args/ColumnMetadataArgs";
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";
import { fromVectorValue } from "tenshi/persistance/Vector/VectorSupport";

const originals = new WeakMap<object, { mode: string; options: any }>();

const jsonText: ValueTransformer = {
    to: value => value === null || value === undefined ? value : JSON.stringify(value),
    from: value => typeof value === "string" ? JSON.parse(value) : value
};
const bigText: ValueTransformer = { to: value => value, from: value => value === null || value === undefined ? value : String(value) };
const truth: ValueTransformer = { to: value => typeof value === "boolean" ? Number(value) : value, from: value => value === null || value === undefined ? value : Boolean(Number(value)) };
const decimalText = (scale: number): ValueTransformer => ({ to: value => value, from: value => typeof value === "number" ? value.toFixed(scale) : value });

/** The columns that keep the bytes of a vector (they accept any number of dimensions): in PostgreSQL they are a column of pgvector. */
export const VECTORS_IN_BYTES: ReadonlySet<string> = new Set(["embedding_vectors.embedding", "EmbeddingVector.embedding"]);
const vectorText: ValueTransformer = {
    to: value => Buffer.isBuffer(value) || Array.isArray(value) ? JSON.stringify(fromVectorValue(value)) : value,
    from: value => fromVectorValue(value)
};

const TEXTS = new Set(["text", "tinytext", "mediumtext", "longtext"]);
const BYTES = new Set(["blob", "tinyblob", "mediumblob", "longblob", "binary", "varbinary"]);

/** The transformer of the column first when it writes, and last when it reads. */
function withTransformer(options: any, extra: ValueTransformer): void {
    const own = options.transformer === undefined ? [] : Array.isArray(options.transformer) ? options.transformer : [options.transformer];
    options.transformer = [...own, extra];
}

/** The options of a column of an entity for [engine]. */
export function columnFor(engine: TranslatedEngine, given: any, name: string = ""): any {
    const options = { ...given };
    const pg = engine === "postgres";
    const type = typeof options.type === "string" ? options.type.toLowerCase() : options.type;
    for (const name of ["unsigned", "zerofill", "width", "charset", "collation"]) delete options[name];

    if (pg && (type === "vector" || VECTORS_IN_BYTES.has(name))) {
        options.type = "vector";
        options.transformer = vectorText;
    } else if (type === "datetime" || type === "timestamp" || type === Date) options.type = pg ? "timestamptz" : "datetime2";
    else if (type === "tinyint" || type === "mediumint") options.type = type === "tinyint" ? "smallint" : "int";
    else if (type === "boolean" || type === "bool" || type === Boolean) { options.type = "smallint"; withTransformer(options, truth); }
    else if (type === "bigint") withTransformer(options, bigText);
    else if (type === "decimal" || type === "numeric") withTransformer(options, decimalText(Number(options.scale ?? 0)));
    else if (type === "double") options.type = pg ? "double precision" : "float";
    else if (type === "json") { options.type = pg ? "text" : "nvarchar"; if (!pg) options.length = "max"; withTransformer(options, jsonText); }
    else if (type === "enum") {
        options.type = pg ? "varchar" : "nvarchar";
        for (const name of ["enum", "enumName"]) delete options[name];
    } else if (type === "varchar" || type === "char" || type === "uuid" || type === String) options.type = pg ? "varchar" : "nvarchar";
    else if (TEXTS.has(type)) {
        options.type = pg ? "text" : "nvarchar";
        options.length = pg ? undefined : "max";
    } else if (BYTES.has(type)) {
        options.type = pg ? "bytea" : "varbinary";
        options.length = pg ? undefined : "max";
    }
    return options;
}

/** The options that the decorator of [column] has in the code (the contract of the API is the same on every engine). */
export const writtenOptionsOf = (column: ColumnMetadataArgs): ColumnOptions => (originals.get(column) ?? column).options;

/** The options of a column as its entity writes them, whatever the engine of this process. */
export function originalOptionsOf(column: { target: any; propertyName: string }): any {
    const found = getMetadataArgsStorage().columns.filter(item => item.propertyName === column.propertyName)
        .find(item => item.target === column.target || typeof column.target === "function" && typeof item.target === "function" && column.target.prototype instanceof item.target);
    return found ? writtenOptionsOf(found) : undefined;
}

/** Gives the columns of every entity their type in [engine]; with null they go back to the ones of MySQL. */
export function adaptEntities(engine: TranslatedEngine | null): void {
    for (const column of getMetadataArgsStorage().columns) {
        const original = originals.get(column) ?? { mode: column.mode, options: column.options };
        if (engine === null) {
            if (originals.has(column)) Object.assign(column, original);
            continue;
        }
        originals.set(column, original);
        const mutable = column as any;
        const owner = typeof column.target === "function" ? column.target.name : String(column.target);
        mutable.options = columnFor(engine, original.options, `${owner}.${column.propertyName}`);
        // ON UPDATE CURRENT_TIMESTAMP does not exist there: TypeORM writes the date in each of its updates
        if (mutable.options.onUpdate !== undefined) {
            delete mutable.options.onUpdate;
            if (original.mode === "regular") mutable.mode = "updateDate";
        }
    }
}

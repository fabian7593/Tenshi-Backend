import { QueryRunner } from "typeorm";

/*
    Helpers for writing migrations that work on MySQL 8+ and MariaDB 10.6+ (the officially supported
    engines) and that can run again without failing (the tables of a 1.x database created by
    synchronize are kept).

    Table, column and index names are code of the migration, never data: they are checked against
    a strict pattern before they are written into the SQL text.
*/

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Throws when [name] is not a plain SQL identifier (letters, digits, underscore). */
export function assertIdentifier(name: string): string {
    if (typeof name !== "string" || !IDENTIFIER.test(name)) {
        throw new Error(`Invalid SQL identifier: ${JSON.stringify(name)}`);
    }
    return name;
}

/** `name` with backticks, after checking it. */
export function quoteIdentifier(name: string): string {
    return "`" + assertIdentifier(name) + "`";
}

/** Throws when the migration runs on an engine its SQL was not written for. */
export function assertMySqlFamily(queryRunner: QueryRunner, migrationName: string): void {
    const type = queryRunner.connection.options.type;
    if (type !== "mysql" && type !== "mariadb") {
        throw new Error(
            `${migrationName} is written for MySQL/MariaDB (DB.TYPE is "${type}"). PostgreSQL and SQL Server are ` +
            `experimental: use DB.SYNCHRONIZE=true in development or write migrations for that engine.`);
    }
}

/**
 * The column type of a UUID primary key, the same TypeORM uses for @PrimaryGeneratedColumn("uuid"):
 * the native "uuid" type on MariaDB 10.7+, "varchar(36)" on MySQL and older MariaDB.
 * Foreign keys to that column must use the same type.
 */
export function uuidColumnType(queryRunner: QueryRunner): string {
    return (queryRunner.connection.driver as any).uuidColumnTypeSuported === true ? "uuid" : "varchar(36)";
}

/** Adds a column when the table does not have it yet. [definition] is the SQL after the name. */
export async function addColumnIfMissing(queryRunner: QueryRunner, table: string, column: string, definition: string): Promise<boolean> {
    if (await queryRunner.hasColumn(assertIdentifier(table), assertIdentifier(column))) {
        return false;
    }
    await queryRunner.query(`ALTER TABLE ${quoteIdentifier(table)} ADD ${quoteIdentifier(column)} ${definition}`);
    return true;
}

/** Drops a column when the table has it. */
export async function dropColumnIfExists(queryRunner: QueryRunner, table: string, column: string): Promise<boolean> {
    if (!(await queryRunner.hasColumn(assertIdentifier(table), assertIdentifier(column)))) {
        return false;
    }
    await queryRunner.query(`ALTER TABLE ${quoteIdentifier(table)} DROP COLUMN ${quoteIdentifier(column)}`);
    return true;
}

/** Whether the table has an index with that name. */
export async function hasIndex(queryRunner: QueryRunner, table: string, index: string): Promise<boolean> {
    const rows = await queryRunner.query(
        "SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        [assertIdentifier(table), assertIdentifier(index)]);
    return Number(rows?.[0]?.n) > 0;
}

/** Creates an index when it does not exist. [columns] are column names. */
export async function createIndexIfMissing(queryRunner: QueryRunner, table: string, index: string,
                                           columns: string[], unique: boolean = false): Promise<boolean> {
    if (await hasIndex(queryRunner, table, index)) {
        return false;
    }
    const list = columns.map(quoteIdentifier).join(", ");
    await queryRunner.query(`CREATE ${unique ? "UNIQUE " : ""}INDEX ${quoteIdentifier(index)} ON ${quoteIdentifier(table)} (${list})`);
    return true;
}

//*************************************** */
//      Vectors (MariaDB 11.7 and later)
//*************************************** */

export type VectorDistance = "cosine" | "euclidean";

export interface VectorColumnOptions {
    table: string;
    column: string;
    /** Number of dimensions of the vectors (the output size of the embedding model) */
    dimensions: number;
    /** Distance of the index; the searches must use the same one to use it. Default cosine */
    distance?: VectorDistance;
    /** M of the index (3..200). Default 8 */
    m?: number;
    /** Name of the index. Default idx_<table>_<column> */
    indexName?: string;
    /** false = only the column, no vector index */
    index?: boolean;
}

/** The default name of the vector index of a column. */
export function vectorIndexName(table: string, column: string): string {
    return assertIdentifier(`idx_${table}_${column}`.slice(0, 64));
}

function checkedDimensions(dimensions: number): number {
    if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16383) {
        throw new Error(`Invalid vector dimensions: ${dimensions} (1..16383)`);
    }
    return dimensions;
}

function checkedM(m: number | undefined): number {
    const value = m ?? 8;
    if (!Number.isInteger(value) || value < 3 || value > 200) {
        throw new Error(`Invalid vector index M: ${value} (3..200)`);
    }
    return value;
}

function checkedDistance(distance: VectorDistance | undefined): VectorDistance {
    const value = distance ?? "cosine";
    if (value !== "cosine" && value !== "euclidean") {
        throw new Error(`Invalid vector distance: ${value} (cosine or euclidean)`);
    }
    return value;
}

/** `embedding VECTOR(384) NOT NULL`, for a CREATE TABLE (a vector index needs NOT NULL). */
export function vectorColumnDefinition(column: string, dimensions: number): string {
    return `${quoteIdentifier(column)} VECTOR(${checkedDimensions(dimensions)}) NOT NULL`;
}

/** `VECTOR INDEX idx (embedding) M=8 DISTANCE=cosine`, for a CREATE TABLE. */
export function vectorIndexDefinition(options: Omit<VectorColumnOptions, "dimensions">): string {
    const name = options.indexName ? assertIdentifier(options.indexName) : vectorIndexName(options.table, options.column);
    return `VECTOR INDEX ${quoteIdentifier(name)} (${quoteIdentifier(options.column)}) ` +
           `M=${checkedM(options.m)} DISTANCE=${checkedDistance(options.distance)}`;
}

/**
 * Adds a VECTOR(n) column and its vector index to an existing table (MariaDB 11.7+).
 * The column is NOT NULL (the index needs it): add it to empty tables, or give every row a vector
 * in the same migration before the index is created (set index: false and add it later).
 */
export async function addVectorColumn(queryRunner: QueryRunner, options: VectorColumnOptions): Promise<void> {
    const table = quoteIdentifier(options.table);
    if (!(await queryRunner.hasColumn(options.table, options.column))) {
        await queryRunner.query(`ALTER TABLE ${table} ADD ${vectorColumnDefinition(options.column, options.dimensions)}`);
    }
    if (options.index !== false) {
        const name = options.indexName ?? vectorIndexName(options.table, options.column);
        if (!(await hasIndex(queryRunner, options.table, name))) {
            await queryRunner.query(`ALTER TABLE ${table} ADD ${vectorIndexDefinition(options)}`);
        }
    }
}

/** Drops the vector index and the column added by addVectorColumn. */
export async function dropVectorColumn(queryRunner: QueryRunner, options: Pick<VectorColumnOptions, "table" | "column" | "indexName">): Promise<void> {
    const name = options.indexName ?? vectorIndexName(options.table, options.column);
    if (await hasIndex(queryRunner, options.table, name)) {
        await queryRunner.query(`ALTER TABLE ${quoteIdentifier(options.table)} DROP INDEX ${quoteIdentifier(name)}`);
    }
    await dropColumnIfExists(queryRunner, options.table, options.column);
}

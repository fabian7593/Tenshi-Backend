import { QueryRunner } from "typeorm";

/*
    Helpers for writing migrations, in the SQL of MySQL/MariaDB: with PostgreSQL and SQL Server the connection translates it
    (tenshi/persistance/Dialect). They can run again without failing (the tables of a 1.x database created by synchronize are kept).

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

/** The engines the SQL of a migration works on. */
const ENGINES = ["mariadb", "mysql", "postgres", "mssql"];

/**
 * Throws when the migration runs on an engine that Tenshi does not know. The name is from when only MySQL and MariaDB worked; the
 * migrations of the projects call it.
 */
export function assertMySqlFamily(queryRunner: QueryRunner, migrationName: string): void {
    const type = queryRunner.connection.options.type;
    if (!ENGINES.includes(type)) {
        throw new Error(`${migrationName} cannot run on "${type}": DB.TYPE must be one of ${ENGINES.join(", ")}.`);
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

/** Whose the rows of a table are: of the whole application, of an organization, of a person, or of a person inside an organization. */
export type RowOwner = "app" | "organization" | "person" | "organization_person";

/**
 * The expression of the generated column scope_key: whose the row is, and NULL when it was deleted. A unique index that starts with it
 * is unique inside each owner (two organizations can have the same name) and a deleted row gives its value back: MariaDB and MySQL
 * take every NULL as different. The entity has the same text in asExpression.
 */
export function scopeKeyExpression(owner: RowOwner): string {
    const organization = "coalesce(`tenant_id`,'')";
    const person = "coalesce(`user_id`,'')";
    const key = { app: "''", organization, person, organization_person: `concat(${organization},':',${person})` }[owner];
    return `if(\`is_deleted\`,null,${key})`;
}

/** The definition of scope_key in a CREATE TABLE or an ALTER TABLE. */
export const scopeKeyDefinition = (owner: RowOwner): string => `varchar(140) GENERATED ALWAYS AS (${scopeKeyExpression(owner)}) STORED`;

/** The columns of an index in their order; none when it does not exist. */
async function indexColumns(queryRunner: QueryRunner, table: string, index: string): Promise<string[]> {
    const rows = await queryRunner.query(
        "SELECT COLUMN_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? ORDER BY SEQ_IN_INDEX",
        [assertIdentifier(table), assertIdentifier(index)]);
    return rows.map((row: any) => String(row.name));
}

/**
 * Makes [columns] unique inside each owner of [table], among the rows that are not deleted. It adds scope_key when the table does not
 * have it, and replaces an index with the same name that has other columns: it also moves a table whose value was unique in the whole
 * application. It can run again.
 */
export async function uniquePerOwner(queryRunner: QueryRunner, table: string, owner: RowOwner, index: string, columns: string[]): Promise<void> {
    await addColumnIfMissing(queryRunner, table, "scope_key", scopeKeyDefinition(owner));
    await rememberGeneratedColumn(queryRunner, table, "scope_key", scopeKeyExpression(owner));
    const wanted = ["scope_key", ...columns];
    const now = await indexColumns(queryRunner, table, index);
    if (now.join() === wanted.join()) return;
    if (now.length > 0) await queryRunner.query(`ALTER TABLE ${quoteIdentifier(table)} DROP INDEX ${quoteIdentifier(index)}`);
    await createIndexIfMissing(queryRunner, table, index, wanted, true);
}

/**
 * TypeORM keeps the expression of a generated column in its own table (typeorm_metadata) and compares the entity with it: a column
 * that a migration adds needs its row there, or migration:generate sees a difference that is not one.
 */
export async function rememberGeneratedColumn(queryRunner: QueryRunner, table: string, column: string, expression: string): Promise<void> {
    await queryRunner.query(
        "CREATE TABLE IF NOT EXISTS `typeorm_metadata` (`type` varchar(255) NOT NULL, `database` varchar(255) NULL, `schema` varchar(255) NULL, " +
        "`table` varchar(255) NULL, `name` varchar(255) NULL, `value` text NULL) ENGINE=InnoDB");
    await forgetGeneratedColumn(queryRunner, table, column);
    await queryRunner.query(
        "INSERT INTO `typeorm_metadata` (`type`, `database`, `schema`, `table`, `name`, `value`) VALUES ('GENERATED_COLUMN', NULL, DATABASE(), ?, ?, ?)",
        [assertIdentifier(table), assertIdentifier(column), expression]);
}

/** Removes what rememberGeneratedColumn wrote (for the down of a migration). */
export async function forgetGeneratedColumn(queryRunner: QueryRunner, table: string, column: string): Promise<void> {
    await queryRunner.query("DELETE FROM `typeorm_metadata` WHERE `type` = 'GENERATED_COLUMN' AND `schema` = DATABASE() AND `table` = ? AND `name` = ?",
        [assertIdentifier(table), assertIdentifier(column)]);
}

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

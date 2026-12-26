/*
    The tables of information_schema that Tenshi reads, with the columns MySQL gives them, for PostgreSQL and SQL Server.
    A key without an action is RESTRICT, the word of MySQL for the same thing.
*/
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";

/** In PostgreSQL the name of an index is unique in the whole schema: Tenshi writes "table.index" (see indexNameOf). */
const POSTGRES_INDEX = "CASE WHEN x.indisprimary THEN 'PRIMARY' ELSE COALESCE(obj_description(i.oid, 'pg_class'), CASE WHEN i.relname LIKE t.relname || '.%' " +
    "THEN substr(i.relname, length(t.relname) + 2) ELSE i.relname END) END";

const POSTGRES: Record<string, string> = {
    TABLES: "(SELECT current_schema()::text AS \"TABLE_SCHEMA\", relname::text AS \"TABLE_NAME\", 'BASE TABLE' AS \"TABLE_TYPE\", GREATEST(reltuples, 0)::bigint AS \"TABLE_ROWS\" " +
        "FROM pg_class WHERE relkind IN ('r', 'p') AND relnamespace = current_schema()::regnamespace)",
    COLUMNS: "(SELECT table_schema::text AS \"TABLE_SCHEMA\", table_name::text AS \"TABLE_NAME\", column_name::text AS \"COLUMN_NAME\", ordinal_position::int AS \"ORDINAL_POSITION\", " +
        "column_default::text AS \"COLUMN_DEFAULT\", is_nullable::text AS \"IS_NULLABLE\", CASE WHEN data_type = 'USER-DEFINED' THEN udt_name::text ELSE data_type::text END AS \"DATA_TYPE\", " +
        "character_maximum_length::int AS \"CHARACTER_MAXIMUM_LENGTH\", CASE WHEN data_type = 'USER-DEFINED' THEN udt_name::text ELSE data_type::text END AS \"COLUMN_TYPE\", " +
        "CASE WHEN is_identity = 'YES' THEN 'auto_increment' WHEN is_generated = 'ALWAYS' THEN 'STORED GENERATED' ELSE '' END AS \"EXTRA\" " +
        "FROM information_schema.columns WHERE table_schema = current_schema())",
    STATISTICS: `(SELECT current_schema()::text AS "TABLE_SCHEMA", t.relname::text AS "TABLE_NAME", ${POSTGRES_INDEX}::text AS "INDEX_NAME", a.attname::text AS "COLUMN_NAME", ` +
        "k.place::int AS \"SEQ_IN_INDEX\", CASE WHEN x.indisunique THEN 0 ELSE 1 END AS \"NON_UNIQUE\", upper(m.amname::text) AS \"INDEX_TYPE\" " +
        "FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_am m ON m.oid = i.relam " +
        "CROSS JOIN LATERAL unnest(x.indkey::int2[]) WITH ORDINALITY AS k(number, place) LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.number " +
        "WHERE t.relnamespace = current_schema()::regnamespace)",
    REFERENTIAL_CONSTRAINTS: "(SELECT current_schema()::text AS \"CONSTRAINT_SCHEMA\", c.conname::text AS \"CONSTRAINT_NAME\", t.relname::text AS \"TABLE_NAME\", f.relname::text AS \"REFERENCED_TABLE_NAME\", " +
        "CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' ELSE 'RESTRICT' END AS \"DELETE_RULE\", " +
        "CASE c.confupdtype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' ELSE 'RESTRICT' END AS \"UPDATE_RULE\" " +
        "FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_class f ON f.oid = c.confrelid WHERE t.relnamespace = current_schema()::regnamespace AND c.contype = 'f')",
    KEY_COLUMN_USAGE: "(SELECT current_schema()::text AS \"TABLE_SCHEMA\", current_schema()::text AS \"CONSTRAINT_SCHEMA\", t.relname::text AS \"TABLE_NAME\", a.attname::text AS \"COLUMN_NAME\", c.conname::text AS \"CONSTRAINT_NAME\", " +
        "f.relname::text AS \"REFERENCED_TABLE_NAME\", b.attname::text AS \"REFERENCED_COLUMN_NAME\" FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid " +
        "LEFT JOIN pg_class f ON f.oid = c.confrelid CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(number, place) JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.number " +
        "LEFT JOIN pg_attribute b ON b.attrelid = f.oid AND b.attnum = c.confkey[k.place] WHERE t.relnamespace = current_schema()::regnamespace AND c.contype IN ('f', 'p', 'u'))"
};

const SQL_SERVER: Record<string, string> = {
    TABLES: "(SELECT SCHEMA_NAME(t.schema_id) AS TABLE_SCHEMA, t.name AS TABLE_NAME, 'BASE TABLE' AS TABLE_TYPE, " +
        "(SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS TABLE_ROWS FROM sys.tables t WHERE t.schema_id = SCHEMA_ID())",
    COLUMNS: "(SELECT c.TABLE_SCHEMA, c.TABLE_NAME, c.COLUMN_NAME, c.ORDINAL_POSITION, c.COLUMN_DEFAULT, c.IS_NULLABLE, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH, c.DATA_TYPE AS COLUMN_TYPE, " +
        "CASE WHEN COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsIdentity') = 1 THEN 'auto_increment' " +
        "WHEN COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsComputed') = 1 THEN 'STORED GENERATED' ELSE '' END AS EXTRA " +
        "FROM INFORMATION_SCHEMA.COLUMNS c WHERE c.TABLE_SCHEMA = SCHEMA_NAME())",
    STATISTICS: "(SELECT SCHEMA_NAME() AS TABLE_SCHEMA, t.name AS TABLE_NAME, CASE WHEN i.is_primary_key = 1 THEN 'PRIMARY' ELSE i.name END AS INDEX_NAME, c.name AS COLUMN_NAME, " +
        "CAST(k.key_ordinal AS int) AS SEQ_IN_INDEX, CASE WHEN i.is_unique = 1 THEN 0 ELSE 1 END AS NON_UNIQUE, i.type_desc AS INDEX_TYPE FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id " +
        "JOIN sys.index_columns k ON k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0 JOIN sys.columns c ON c.object_id = k.object_id AND c.column_id = k.column_id WHERE t.schema_id = SCHEMA_ID())",
    REFERENTIAL_CONSTRAINTS: "(SELECT SCHEMA_NAME() AS CONSTRAINT_SCHEMA, f.name AS CONSTRAINT_NAME, t.name AS TABLE_NAME, r.name AS REFERENCED_TABLE_NAME, " +
        "REPLACE(REPLACE(f.delete_referential_action_desc, 'NO_ACTION', 'RESTRICT'), '_', ' ') AS DELETE_RULE, REPLACE(REPLACE(f.update_referential_action_desc, 'NO_ACTION', 'RESTRICT'), '_', ' ') AS UPDATE_RULE " +
        "FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id = f.parent_object_id JOIN sys.tables r ON r.object_id = f.referenced_object_id WHERE t.schema_id = SCHEMA_ID())",
    KEY_COLUMN_USAGE: "(SELECT SCHEMA_NAME() AS TABLE_SCHEMA, SCHEMA_NAME() AS CONSTRAINT_SCHEMA, t.name AS TABLE_NAME, c.name AS COLUMN_NAME, f.name AS CONSTRAINT_NAME, r.name AS REFERENCED_TABLE_NAME, d.name AS REFERENCED_COLUMN_NAME " +
        "FROM sys.foreign_key_columns k JOIN sys.foreign_keys f ON f.object_id = k.constraint_object_id JOIN sys.tables t ON t.object_id = k.parent_object_id " +
        "JOIN sys.columns c ON c.object_id = k.parent_object_id AND c.column_id = k.parent_column_id JOIN sys.tables r ON r.object_id = k.referenced_object_id " +
        "JOIN sys.columns d ON d.object_id = k.referenced_object_id AND d.column_id = k.referenced_column_id WHERE t.schema_id = SCHEMA_ID())"
};

/** The table [name] of information_schema for [engine], as a subquery without its alias; null when Tenshi does not have it. */
export function catalogTable(engine: TranslatedEngine, name: string): string | null {
    return (engine === "postgres" ? POSTGRES : SQL_SERVER)[name.toUpperCase()] ?? null;
}

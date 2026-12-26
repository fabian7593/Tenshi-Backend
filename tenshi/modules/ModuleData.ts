import fs from "fs";
import path from "path";
import { DataSource } from "typeorm";
import { AppConfig } from "tenshi/config/ConfigManager";
import { MIGRATIONS_TABLE } from "tenshi/persistance/MigrationRunner";
import { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { migrationNamesOf, tableExists, tablesOf } from "tenshi/modules/ModuleStateRepository";
import { translatedEngine } from "tenshi/persistance/Dialect/EngineConnection";
import type { TranslatedEngine } from "tenshi/persistance/Dialect/SqlWriter";

/*
    Deleting the data of a module: a separate command, never part of turning a module off.

        npm run module:purge -- payments

      1. it refuses when the module is a core one, when it is still on (MODULES), when another
         module that is on or installed depends on it, or when a table of another module points to
         its tables (a foreign key);
      2. it asks for a written confirmation: "delete <module>";
      3. it writes a backup first: one .sql file with the INSERTs of every table, written for the engine of the
         project (restore it with its client: mysql / mariadb, psql or sqlcmd). MariaDB and MySQL also have the
         CREATE TABLE there; with the other engines, turn the module on and run its migrations before restoring;
      4. it drops the tables of the module, forgets its migrations (a new install creates the tables
         again) and marks it as not installed in tenshi_modules.
*/

/** Why the data of a module cannot be deleted (each text says what to do). */
export class ModulePurgeError extends Error {
    constructor(public readonly problems: string[]) {
        super(`The data of the module cannot be deleted: ${problems.join("; ")}.`);
        this.name = "ModulePurgeError";
    }
}

/** What the command would delete, and what stops it. */
export interface ModulePurgePlan {
    module: string;
    /** The tables of the module that exist, with their rows */
    tables: Array<{ name: string; rows: number }>;
    /** Empty = it can be deleted */
    problems: string[];
}

/** What the command did. */
export interface ModulePurgeResult {
    module: string;
    tables: Array<{ name: string; rows: number }>;
    backupFile: string;
    forgottenMigrations: string[];
}

/** The exact text the person must write to confirm. */
export function purgeConfirmationText(moduleName: string): string {
    return `delete ${moduleName}`;
}

/** A SQL literal of a value read from MySQL/MariaDB (for the backup file). */
export function sqlLiteral(value: unknown): string {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "boolean") return value ? "1" : "0";
    if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
    if (value instanceof Date) {
        const pad = (n: number, size: number = 2) => String(n).padStart(size, "0");
        return `'${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ` +
               `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}.${pad(value.getMilliseconds(), 3)}'`;
    }
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    // The escapes of the mysql client: backslash, quotes, NUL, new lines and Ctrl+Z
    const escaped = text.replace(/[\0\n\r\b\t\\'"\x1a]/g, (char) => {
        switch (char) {
            case "\0": return "\\0";
            case "\n": return "\\n";
            case "\r": return "\\r";
            case "\b": return "\\b";
            case "\t": return "\\t";
            case "\x1a": return "\\Z";
            default: return `\\${char}`;
        }
    });
    return `'${escaped}'`;
}

/** The same literal for PostgreSQL or SQL Server. */
export function nativeLiteral(engine: TranslatedEngine, value: unknown): string {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "number" || typeof value === "bigint") return Number.isFinite(Number(value)) ? String(value) : "NULL";
    if (typeof value === "boolean") return engine === "postgres" ? String(value) : value ? "1" : "0";
    if (Buffer.isBuffer(value)) return engine === "postgres" ? `'\\x${value.toString("hex")}'` : `0x${value.toString("hex")}`;
    const text = value instanceof Date ? value.toISOString().slice(0, -1) : typeof value === "object" ? JSON.stringify(value) : String(value);
    // Without backslashes to escape: both take the text as it is
    return `${engine === "mssql" ? "N" : ""}'${text.replace(/'/g, "''")}'`;
}

/** `name` with backticks (the names come from the definitions and the database, never from a request). */
function quoted(name: string): string {
    return `\`${String(name).replace(/`/g, "")}\``;
}

/** The modules (other than [name]) that depend on it and are on or installed. */
function dependents(registry: ModuleRegistry, config: AppConfig, name: string, installed: Set<string>): string[] {
    return registry.list()
        .filter(definition => definition.name !== name && (definition.dependsOn ?? []).includes(name))
        .filter(definition => registry.enabledIn(config, definition.name) || installed.has(definition.name))
        .map(definition => definition.name);
}

/** The foreign keys of tables outside [tables] that point to one of them: "orders.payment_id -> payments". */
async function foreignReferences(dataSource: DataSource, tables: string[]): Promise<string[]> {
    if (tables.length === 0) return [];
    const rows = await dataSource.query(
        "SELECT TABLE_NAME AS fromTable, COLUMN_NAME AS fromColumn, REFERENCED_TABLE_NAME AS toTable " +
        "FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IN (?) " +
        "AND TABLE_NAME NOT IN (?)", [tables, tables]);
    return rows.map((row: any) => `${row.fromTable}.${row.fromColumn} -> ${row.toTable}`);
}

/** The modules marked as installed in tenshi_modules. */
async function installedModules(dataSource: DataSource): Promise<Set<string>> {
    try {
        const rows = await dataSource.query("SELECT name FROM tenshi_modules WHERE is_installed = 1");
        return new Set(rows.map((row: any) => String(row.name)));
    } catch {
        return new Set();
    }
}

/** What deleting the data of [name] would do, and what stops it (nothing is changed). */
export async function planModulePurge(dataSource: DataSource, registry: ModuleRegistry, config: AppConfig,
                                      name: string): Promise<ModulePurgePlan> {
    const definition = registry.get(name);
    if (!definition) {
        return { module: name, tables: [], problems: [`"${String(name).slice(0, 60)}" is not a module of this application (npm run module:status lists them)`] };
    }
    const problems: string[] = [];
    if (definition.core) {
        problems.push(`"${name}" is a core module: its data is part of every installation`);
    } else if (registry.enabledIn(config, name)) {
        problems.push(`the module "${name}" is on: set MODULES.${name} to false first (its data stays until this command)`);
    }
    const needing = dependents(registry, config, name, await installedModules(dataSource));
    if (needing.length > 0) {
        problems.push(`the module(s) ${needing.join(", ")} depend on "${name}": delete their data first`);
    }
    const tables: Array<{ name: string; rows: number }> = [];
    for (const table of tablesOf(dataSource, definition)) {
        if (!(await tableExists(dataSource, table))) continue;
        const [{ total }] = await dataSource.query(`SELECT COUNT(*) AS total FROM ${quoted(table)}`);
        tables.push({ name: table, rows: Number(total) });
    }
    const references = await foreignReferences(dataSource, tables.map(table => table.name));
    if (references.length > 0) {
        problems.push(`other tables point to its data (${references.join(", ")}): remove those references first`);
    }
    return { module: name, tables, problems };
}

/** [tables] with the ones the others point at first: their rows go in before. */
async function parentsFirst(dataSource: DataSource, tables: string[]): Promise<string[]> {
    if (tables.length < 2) return tables;
    const links = await dataSource.query(
        "SELECT TABLE_NAME AS child, REFERENCED_TABLE_NAME AS parent FROM information_schema.KEY_COLUMN_USAGE " +
        "WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IN (?) AND TABLE_NAME IN (?)", [tables, tables]);
    const ordered: string[] = [];
    const visit = (table: string, path: string[]): void => {
        if (ordered.includes(table) || path.includes(table)) return;
        for (const link of links) if (link.child === table) visit(link.parent, [...path, table]);
        ordered.push(table);
    };
    tables.forEach(table => visit(table, []));
    return ordered;
}

/** The INSERTs of [table] for PostgreSQL or SQL Server, with the ids they have. */
async function nativeRows(dataSource: DataSource, engine: TranslatedEngine, table: string): Promise<string> {
    const name = (text: string): string => engine === "postgres" ? `"${text}"` : `[${text}]`;
    // A generated column is calculated again by itself
    const columns: Array<{ name: string; extra: string }> = (await dataSource.query(
        "SELECT COLUMN_NAME AS name, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION", [table]))
        .filter((column: any) => !/GENERATED/i.test(column.extra ?? ""));
    const rows: any[] = await dataSource.query(`SELECT * FROM ${quoted(table)}`);
    if (rows.length === 0) return "";
    const identity = columns.find(column => /auto_increment/i.test(column.extra ?? ""))?.name;
    const parts: string[] = [];
    for (let start = 0; start < rows.length; start += 100) {
        const values = rows.slice(start, start + 100).map(row => `(${columns.map(column => nativeLiteral(engine, row[column.name])).join(", ")})`).join(",\n");
        parts.push(`INSERT INTO ${name(table)} (${columns.map(column => name(column.name)).join(", ")}) VALUES\n${values};\n`);
    }
    if (identity === undefined) return parts.join("");
    if (engine === "mssql") return `SET IDENTITY_INSERT ${name(table)} ON;\n${parts.join("")}SET IDENTITY_INSERT ${name(table)} OFF;\n`;
    return `${parts.join("")}SELECT setval(pg_get_serial_sequence('${name(table)}', '${identity}'), (SELECT MAX(${name(identity)}) FROM ${name(table)}));\n`;
}

/**
 * Writes one .sql file with the rows of [tables] (100 per INSERT), with their CREATE TABLE in MariaDB and MySQL, and
 * returns its path. The folder is created when it does not exist.
 */
export async function backupTables(dataSource: DataSource, tables: string[], file: string): Promise<string> {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const engine = translatedEngine(dataSource.options.type);
    if (engine !== null) {
        const out = fs.openSync(file, "w");
        try {
            fs.writeSync(out, `-- Backup of ${tables.join(", ")} (Tenshi, ${new Date().toISOString()}): turn the module on and run its migrations before restoring it\n`);
            for (const table of await parentsFirst(dataSource, tables)) fs.writeSync(out, await nativeRows(dataSource, engine, table));
        } finally {
            fs.closeSync(out);
        }
        return file;
    }
    const out = fs.openSync(file, "w");
    try {
        fs.writeSync(out, `-- Backup of ${tables.join(", ")} (Tenshi, ${new Date().toISOString()})\n`);
        fs.writeSync(out, "SET FOREIGN_KEY_CHECKS = 0;\n\n");
        for (const table of tables) {
            const [create] = await dataSource.query(`SHOW CREATE TABLE ${quoted(table)}`);
            fs.writeSync(out, `DROP TABLE IF EXISTS ${quoted(table)};\n${create["Create Table"]};\n`);
            const rows: any[] = await dataSource.query(`SELECT * FROM ${quoted(table)}`);
            for (let start = 0; start < rows.length; start += 100) {
                const batch = rows.slice(start, start + 100);
                const columns = Object.keys(batch[0]).map(quoted).join(", ");
                const values = batch.map(row => `(${Object.values(row).map(sqlLiteral).join(", ")})`).join(",\n");
                fs.writeSync(out, `INSERT INTO ${quoted(table)} (${columns}) VALUES\n${values};\n`);
            }
            fs.writeSync(out, "\n");
        }
        fs.writeSync(out, "SET FOREIGN_KEY_CHECKS = 1;\n");
    } finally {
        fs.closeSync(out);
    }
    return file;
}

/**
 * Deletes the data of the module [name] (see the comment at the top). [confirmation] must be the
 * text of purgeConfirmationText(); the backup goes to [backupDir]. Throws ModulePurgeError when
 * something stops it (nothing is changed then).
 */
export async function purgeModuleData(dataSource: DataSource, registry: ModuleRegistry, config: AppConfig, name: string,
                                      options: { confirmation: string | null; backupDir: string; now?: Date }): Promise<ModulePurgeResult> {
    const plan = await planModulePurge(dataSource, registry, config, name);
    if (plan.problems.length > 0) {
        throw new ModulePurgeError(plan.problems);
    }
    if ((options.confirmation ?? "").trim() !== purgeConfirmationText(name)) {
        throw new ModulePurgeError([`write "${purgeConfirmationText(name)}" to confirm`]);
    }
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const tables = plan.tables.map(table => table.name);
    const backupFile = await backupTables(dataSource, tables, path.join(options.backupDir, `${name}-${stamp}.sql`));

    const definition = registry.get(name)!;
    const migrations = migrationNamesOf(definition);
    // One connection for the whole change (the foreign keys between its own tables are switched off only here)
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    try {
        await runner.query("SET FOREIGN_KEY_CHECKS = 0");
        for (const table of tables) {
            await runner.query(`DROP TABLE IF EXISTS ${quoted(table)}`);
        }
        await runner.query("SET FOREIGN_KEY_CHECKS = 1");
        if (migrations.length > 0) {
            await runner.query(`DELETE FROM ${quoted(MIGRATIONS_TABLE)} WHERE name IN (?)`, [migrations]);
        }
        await runner.query(
            "INSERT INTO tenshi_modules (name, version, is_installed, is_enabled, has_data, data_deleted_date) VALUES (?, ?, 0, 0, 0, ?) " +
            "ON DUPLICATE KEY UPDATE is_installed = 0, is_enabled = 0, has_data = 0, data_deleted_date = VALUES(data_deleted_date)",
            [name, String(definition.version).slice(0, 20), now]);
    } finally {
        await runner.query("SET FOREIGN_KEY_CHECKS = 1").catch(() => undefined);
        await runner.release();
    }
    return { module: name, tables: plan.tables, backupFile, forgottenMigrations: migrations };
}

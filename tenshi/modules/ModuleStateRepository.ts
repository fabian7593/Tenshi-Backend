import { DataSource, getMetadataArgsStorage } from "typeorm";
import { AppConfig } from "tenshi/config/ConfigManager";
import { MIGRATIONS_TABLE, RENAMED_MIGRATIONS, loadMigrationClasses } from "tenshi/persistance/MigrationRunner";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import type { TenshiModuleDefinition } from "tenshi/modules/defineModule";

/*
    The table tenshi_modules (the real state of each module, see tenshi/entity/TenshiModule.ts):

      readInstalledModules()  before the connection of the start: which modules are installed
                              (their entities and migrations are loaded even when they are off)
      syncModuleStates()      after the migrations: one row per loaded module (installed when all its
                              migrations ran; enabled; whether its tables have rows)
      recordSwitch()          a module turned on or off without a restart (the dates)

    Only names, versions, dates and flags are written here: never data of the modules.
*/

type Definition = Readonly<TenshiModuleDefinition>;

/** One row of tenshi_modules as the CLI shows it. */
export interface ModuleStateRow {
    name: string;
    version: string;
    is_installed: boolean;
    is_enabled: boolean;
    has_data: boolean;
    installed_date: Date | null;
    enabled_date: Date | null;
    disabled_date: Date | null;
    data_deleted_date: Date | null;
}

/** The names of the migrations of a module (the classes of its folders). */
export function migrationNamesOf(definition: Definition): string[] {
    return (definition.migrations ?? []).flatMap(dir => loadMigrationClasses(dir))
        .map(migration => {
            const instance: any = new (migration as any)();
            return String(instance.name ?? migration.name);
        });
}

/** The tables of a module: those of its entities and its extra tables. */
export function tablesOf(dataSource: DataSource, definition: Definition): string[] {
    const tables = new Set<string>(definition.tables ?? []);
    for (const entity of definition.entities ?? []) {
        try {
            tables.add(dataSource.getMetadata(entity as any).tableName);
        } catch {
            // An entity this connection did not register (the module was not loaded): the name of
            // its @Entity("...") decorator
            const declared = getMetadataArgsStorage().tables.find(table => table.target === entity)?.name;
            if (declared) tables.add(declared);
        }
    }
    return [...tables];
}

/** `name` with backticks (the names come from the definitions and the database, never from a request). */
function quoted(name: string): string {
    return "`" + String(name).replace(/`/g, "") + "`";
}

/** Whether [table] exists in the database of [dataSource]. */
export async function tableExists(dataSource: DataSource, table: string): Promise<boolean> {
    const rows = await dataSource.query(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]);
    return rows.length > 0;
}

/** Whether one of [tables] has at least one row (a table that does not exist has none). */
export async function tablesHaveData(dataSource: DataSource, tables: string[]): Promise<boolean> {
    for (const table of tables) {
        if (!(await tableExists(dataSource, table))) continue;
        // The name comes from the entities or the definition, never from a request
        const rows = await dataSource.query(`SELECT 1 AS found FROM ${quoted(table)} LIMIT 1`);
        if (rows.length > 0) return true;
    }
    return false;
}

/**
 * Which modules are installed in [names of executed migrations] and [rows of tenshi_modules]:
 *  - a module with migrations is installed when one of its migrations is recorded in
 *    tenshi_migrations (also by the old name it had before it was split, RENAMED_MIGRATIONS). The
 *    migrations are what the database really has: a migration:revert, a purge or a table
 *    tenshi_modules rebuilt from zero never leave a module half known;
 *  - a module without migrations (no tables) follows its row of tenshi_modules.
 */
export function installedModulesOf(registry: ModuleRegistry, executed: Set<string>, installedRows: Set<string>): Set<string> {
    const recorded = new Set(executed);
    for (const [old, names] of Object.entries(RENAMED_MIGRATIONS)) {
        if (recorded.has(old)) names.forEach(name => recorded.add(name));
    }
    const installed = new Set<string>();
    for (const definition of registry.list()) {
        const migrations = migrationNamesOf(definition);
        const isInstalled = migrations.length > 0 ? migrations.some(name => recorded.has(name)) : installedRows.has(definition.name);
        if (isInstalled) installed.add(definition.name);
    }
    return installed;
}

/**
 * The modules installed in the database (see installedModulesOf), read with a short connection of
 * its own before the connection of the start (that one needs to know which entities and migrations
 * to load). Any failure (no database yet, no tables yet: a new installation) gives an empty list.
 */
export async function readInstalledModules(config: AppConfig,
                                           registry: ModuleRegistry = require("tenshi/modules/ModuleRegistry").moduleRegistry): Promise<Set<string>> {
    if (config.DB.TYPE !== "mysql" && config.DB.TYPE !== "mariadb") {
        // Other engines are experimental: the modules follow MODULES only
        return new Set();
    }
    const { Database } = require("tenshi/persistance/TypeORMConnection");
    const options = { ...Database.buildOptions(config, [], true, false), extra: { connectionLimit: 1 } };
    const probe = new DataSource(options as any);
    try {
        await probe.initialize();
    } catch {
        return new Set();
    }
    try {
        const executed = await executedMigrations(probe);
        let installedRows = new Set<string>();
        try {
            const rows = await probe.query("SELECT name FROM tenshi_modules WHERE is_installed = 1");
            installedRows = new Set(rows.map((row: any) => String(row.name)));
        } catch {
            // No table tenshi_modules yet: only the migrations say what is installed
        }
        return installedModulesOf(registry, executed, installedRows);
    } finally {
        await probe.destroy().catch(() => undefined);
    }
}

/** The names of the migrations recorded in tenshi_migrations. */
async function executedMigrations(dataSource: DataSource): Promise<Set<string>> {
    try {
        const rows = await dataSource.query(`SELECT name FROM \`${MIGRATIONS_TABLE}\``);
        return new Set(rows.map((row: any) => String(row.name)));
    } catch {
        return new Set();
    }
}

/**
 * Writes one row per loaded module: installed when all its migrations ran (a module without
 * migrations is installed once it is loaded), enabled now or not (with the date of the change),
 * and whether its tables have rows. Returns the rows written.
 */
export async function syncModuleStates(dataSource: DataSource, registry: ModuleRegistry, config: AppConfig,
                                       loaded: Definition[], now: Date = new Date()): Promise<ModuleStateRow[]> {
    const executed = await executedMigrations(dataSource);
    const existing = new Map<string, any>();
    for (const row of await dataSource.query("SELECT * FROM tenshi_modules")) {
        existing.set(String(row.name), row);
    }

    const written: ModuleStateRow[] = [];
    for (const definition of loaded) {
        const migrations = migrationNamesOf(definition);
        const installed = migrations.every(name => executed.has(name));
        const enabled = registry.enabledIn(config, definition.name);
        const before = existing.get(definition.name);
        const wasInstalled = Boolean(Number(before?.is_installed ?? 0));
        const wasEnabled = Boolean(Number(before?.is_enabled ?? 0));
        const row: ModuleStateRow = {
            name: definition.name,
            version: String(definition.version).slice(0, 20),
            is_installed: installed,
            is_enabled: enabled,
            has_data: installed ? await tablesHaveData(dataSource, tablesOf(dataSource, definition)) : false,
            installed_date: installed ? (wasInstalled && before?.installed_date ? before.installed_date : now) : (before?.installed_date ?? null),
            enabled_date: enabled && (!before || !wasEnabled) ? now : (before?.enabled_date ?? null),
            disabled_date: !enabled && before && wasEnabled ? now : (before?.disabled_date ?? null),
            data_deleted_date: before?.data_deleted_date ?? null,
        };
        await dataSource.query(
            "INSERT INTO tenshi_modules (name, version, is_installed, is_enabled, has_data, installed_date, enabled_date, disabled_date, data_deleted_date) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE version = VALUES(version), is_installed = VALUES(is_installed), " +
            "is_enabled = VALUES(is_enabled), has_data = VALUES(has_data), installed_date = VALUES(installed_date), " +
            "enabled_date = VALUES(enabled_date), disabled_date = VALUES(disabled_date), data_deleted_date = VALUES(data_deleted_date)",
            [row.name, row.version, row.is_installed ? 1 : 0, row.is_enabled ? 1 : 0, row.has_data ? 1 : 0,
             row.installed_date, row.enabled_date, row.disabled_date, row.data_deleted_date]);
        written.push(row);
    }

    // A module that is not loaded and whose migrations are no longer recorded (a migration:revert,
    // a database rebuilt by hand) is not installed any more: its row says so
    const loadedNames = new Set(loaded.map(definition => definition.name));
    for (const definition of registry.list()) {
        const migrations = migrationNamesOf(definition);
        if (loadedNames.has(definition.name) || !existing.has(definition.name) || migrations.length === 0) continue;
        if (!migrations.some(name => executed.has(name))) {
            await dataSource.query("UPDATE tenshi_modules SET is_installed = 0, has_data = 0 WHERE name = ? AND is_installed = 1", [definition.name]);
        }
    }
    return written;
}

/** A module turned on or off without a restart: its flag and the date of the change. */
export async function recordSwitch(dataSource: DataSource, name: string, enabled: boolean, now: Date = new Date()): Promise<void> {
    await dataSource.query(
        enabled
            ? "UPDATE tenshi_modules SET is_enabled = 1, enabled_date = ? WHERE name = ? AND is_enabled = 0"
            : "UPDATE tenshi_modules SET is_enabled = 0, disabled_date = ? WHERE name = ? AND is_enabled = 1",
        [now, name]);
}

/**
 * After a reload, the modules turned on or off are written to tenshi_modules (is_enabled and the
 * date). Best effort: a failure is only logged, the reload already happened.
 */
export function followModuleSwitches(bus: { on: (event: "config.changed", handler: (change: { changed: string[] }) => unknown, options?: { name?: string }) => unknown }): void {
    bus.on("config.changed", async (change) => {
        const names = change.changed
            .map(key => /^MODULES\.([^.]+)$/.exec(key)?.[1])
            .filter((name): name is string => typeof name === "string");
        if (names.length === 0) return;
        const { Database } = require("tenshi/persistance/TypeORMConnection");
        const { moduleRegistry } = require("tenshi/modules/ModuleRegistry");
        const dataSource: DataSource | null = Database.current();
        if (dataSource === null) return;
        for (const name of names) {
            if (!moduleRegistry.has(name)) continue;
            await recordSwitch(dataSource, name, moduleRegistry.isEnabled(name));
        }
    }, { name: "modules:record-switches" });
}

/** Every row of tenshi_modules (the CLI and the tests). */
export async function listModuleStates(dataSource: DataSource): Promise<ModuleStateRow[]> {
    const rows = await dataSource.query("SELECT * FROM tenshi_modules ORDER BY name");
    return rows.map((row: any) => ({
        name: row.name, version: row.version, is_installed: Boolean(Number(row.is_installed)), is_enabled: Boolean(Number(row.is_enabled)),
        has_data: Boolean(Number(row.has_data)), installed_date: row.installed_date, enabled_date: row.enabled_date,
        disabled_date: row.disabled_date, data_deleted_date: row.data_deleted_date,
    }));
}

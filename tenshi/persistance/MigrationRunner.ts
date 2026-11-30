import fs from "fs";
import path from "path";
import { DataSource, MigrationExecutor, QueryRunner } from "typeorm";

/*
    Migrations of Tenshi (TypeORM migrations, versioned in the repository).

     - tenshi/migrations: the tables of the core of the framework (users, logs and their procedure,
       revoked tokens, rate limits, 2FA, audit, consents, tenshi_modules). Always loaded.
     - tenshi/migrations/<module>: the tables of a module that comes with the framework (ai, vector,
       oauth, queue, webhooks, preferences, billing, payments, document, notification, organization,
       udc, semantic...).
     - src/migrations: what your application always needs.
     - src/migrations/<module>: the tables of a module of your application (the generator writes them).
    The folder of a module is loaded only when the module is on or installed (see tenshi/modules):
    the tables of a module that was never installed are never created.

    A migration file is named <13-digit timestamp>-<Name>.ts and exports one class that implements
    MigrationInterface, whose name ends with the same timestamp (TypeORM orders them by it).
    The executed ones are recorded in the table tenshi_migrations.

    CLI: npm run migration:run | migration:revert | migration:status | migration:generate -- Name |
         migration:create -- Name   (see tenshi/cli/migrate.ts)
*/

/** Table where TypeORM records the executed migrations. */
export const MIGRATIONS_TABLE = "tenshi_migrations";

/** File name of a migration: 1795478400000-CoreSchema.ts (or .js in the build). */
const MIGRATION_FILE = /^\d{13}-[A-Za-z0-9_]+\.(ts|js)$/;

/** Folder of the framework migrations (tenshi/migrations, or build/tenshi/migrations). */
export const CORE_MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");

/** Folder of the migrations of your application (src/migrations, or build/src/migrations). */
export const APP_MIGRATIONS_DIR = path.resolve(__dirname, "../../src/migrations");

/** The migrations of a module of the framework: tenshi/migrations/<module>. */
export function coreModuleMigrationsDir(moduleName: string): string {
    return path.join(CORE_MIGRATIONS_DIR, moduleName);
}

/** The migrations of a module of your application: src/migrations/<module>. */
export function appModuleMigrationsDir(moduleName: string): string {
    return path.join(APP_MIGRATIONS_DIR, moduleName);
}

/** Folder of the optional vector sample migrations (the module semantic). */
export const VECTOR_SAMPLE_MIGRATIONS_DIR = coreModuleMigrationsDir("semantic");

/** Folder of the migrations of the module vector (ai_chunks, the table of the first RAG: kept, a migration is never deleted). */
export const CORE_VECTOR_MIGRATIONS_DIR = coreModuleMigrationsDir("vector");

/**
 * Migrations of the 2.0 development builds that were split into one migration per module.
 * A database that ran the old one gets the new names recorded instead (only those loaded now), so
 * its migrations stay in order and can still be reverted. Their tables already exist: nothing runs.
 */
export const RENAMED_MIGRATIONS: Readonly<Record<string, ReadonlyArray<string>>> = Object.freeze({
    SampleSchema1795478400100: ["LogProcedures1795478400100", "Documents1795478400110", "Notifications1795478400120", "UnitDynamicCentral1795478400130"],
    JobsAndWebhooks1795478400700: ["JobsQueue1795478400700", "Webhooks1795478400710"],
    PreferencesAndBilling1795478400800: ["UserPreferences1795478400800", "Subscriptions1795478400810", "Payments1795478400820"],
});

/** The timestamp TypeORM keeps for a migration: the 13 digits at the end of its name. */
function timestampOf(name: string): number {
    const match = /(\d{13})$/.exec(name);
    return match ? Number(match[1]) : 0;
}

/**
 * Loads the migration classes of a folder (not its subfolders), ordered by file name.
 * A folder that does not exist gives no migrations.
 */
export function loadMigrationClasses(dir: string): Function[] {
    if (!fs.existsSync(dir)) {
        return [];
    }
    const files = fs.readdirSync(dir)
        .filter(file => MIGRATION_FILE.test(file) && !file.endsWith(".d.ts"))
        .sort();

    const classes: Function[] = [];
    for (const file of files) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const exported = require(path.join(dir, file));
        for (const value of Object.values(exported)) {
            if (typeof value === "function" && typeof (value as any).prototype?.up === "function") {
                classes.push(value as Function);
            }
        }
    }
    return classes;
}

/** One migration and whether it was executed in this database. */
export interface MigrationState {
    name: string;
    executed: boolean;
}

/**
 * Runs, reverts and lists the migrations of a DataSource (its `migrations` option).
 * On MySQL/MariaDB the runs hold a named lock, so two processes that start at the same time
 * (a cluster) never execute the same migration twice: the second waits and finds nothing pending.
 */
export class MigrationRunner {

    constructor(private readonly dataSource: DataSource, private readonly lockTimeoutSeconds: number = 60) {}

    /**
     * Records the new names of RENAMED_MIGRATIONS in a database that ran the old ones (see above).
     * Returns the names recorded. Safe to call at every start (it does nothing the second time).
     */
    async adoptRenamedMigrations(renamed: Readonly<Record<string, ReadonlyArray<string>>> = RENAMED_MIGRATIONS): Promise<string[]> {
        const executor = new MigrationExecutor(this.dataSource);
        let executed: Set<string>;
        try {
            executed = new Set((await executor.getExecutedMigrations()).map(m => m.name));
        } catch {
            // No table of migrations yet (a new database): nothing to adopt
            return [];
        }
        const olds = Object.keys(renamed).filter(old => executed.has(old));
        if (olds.length === 0) {
            return [];
        }
        const known = new Set((await executor.getAllMigrations()).map(m => m.name));
        const adopted: string[] = [];
        for (const old of olds) {
            for (const name of renamed[old]) {
                if (known.has(name) && !executed.has(name)) {
                    await this.dataSource.query(`INSERT INTO \`${MIGRATIONS_TABLE}\` (timestamp, name) VALUES (?, ?)`, [timestampOf(name), name]);
                    executed.add(name);
                    adopted.push(name);
                }
            }
            await this.dataSource.query(`DELETE FROM \`${MIGRATIONS_TABLE}\` WHERE name = ?`, [old]);
        }
        return adopted;
    }

    /** adoptRenamedMigrations() holding the lock (two processes never adopt twice). */
    private async adoptRenamed(): Promise<void> {
        await this.withLock(() => this.adoptRenamedMigrations());
    }

    /** Every known migration, in order, with its state. */
    async status(): Promise<MigrationState[]> {
        await this.adoptRenamed();
        const executor = new MigrationExecutor(this.dataSource);
        const executed = new Set((await executor.getExecutedMigrations()).map(m => m.name));
        return (await executor.getAllMigrations()).map(m => ({ name: m.name, executed: executed.has(m.name) }));
    }

    /** Names of the migrations that were not executed yet. */
    async pending(): Promise<string[]> {
        await this.adoptRenamed();
        const executor = new MigrationExecutor(this.dataSource);
        return (await executor.getPendingMigrations()).map(m => m.name);
    }

    /** Executes the pending migrations (each one in its own transaction). Returns their names. */
    async runPending(): Promise<string[]> {
        return this.withLock(async () => {
            await this.adoptRenamedMigrations();
            const executed = await this.dataSource.runMigrations({ transaction: "each" });
            return executed.map(m => m.name);
        });
    }

    /** Reverts the last executed migration. Returns its name, or null when none was executed. */
    async revertLast(): Promise<string | null> {
        return this.withLock(async () => {
            await this.adoptRenamedMigrations();
            const executor = new MigrationExecutor(this.dataSource);
            const executed = await executor.getExecutedMigrations();
            if (executed.length === 0) {
                return null;
            }
            // The one TypeORM reverts: the last one recorded (highest id)
            const last = [...executed].sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
            const known = (await executor.getAllMigrations()).some(m => m.name === last.name);
            if (!known) {
                throw new Error(`The last executed migration ${last.name} is not in the loaded folders ` +
                    `(an optional one, such as the vector sample with MODULES.vector=false?): load it to revert it.`);
            }
            await this.dataSource.undoLastMigration({ transaction: "each" });
            return last.name;
        });
    }

    /** Reverts the last [steps] migrations (all of them with Infinity). Returns their names. */
    async revert(steps: number): Promise<string[]> {
        const reverted: string[] = [];
        while (reverted.length < steps) {
            const name = await this.revertLast();
            if (name === null) break;
            reverted.push(name);
        }
        return reverted;
    }

    /**
     * Runs [action] holding a named lock of the server (MySQL/MariaDB GET_LOCK). Other engines run it
     * directly (they are experimental: run the migrations from one process only).
     */
    private async withLock<T>(action: () => Promise<T>): Promise<T> {
        const type = this.dataSource.options.type;
        if (type !== "mysql" && type !== "mariadb") {
            return action();
        }

        const lockName = `tenshi_migrations:${String(this.dataSource.options.database ?? "")}`.slice(0, 64);
        const queryRunner: QueryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        try {
            const rows = await queryRunner.query("SELECT GET_LOCK(?, ?) AS acquired", [lockName, this.lockTimeoutSeconds]);
            if (Number(rows?.[0]?.acquired) !== 1) {
                throw new Error(`Another process is running the migrations (waited ${this.lockTimeoutSeconds} s for the lock).`);
            }
            try {
                return await action();
            } finally {
                await queryRunner.query("SELECT RELEASE_LOCK(?)", [lockName]);
            }
        } finally {
            await queryRunner.release();
        }
    }
}

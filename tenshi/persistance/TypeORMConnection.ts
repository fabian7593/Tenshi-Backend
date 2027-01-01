/*
    The TypeORM connection of the application: connects, runs the migrations when asked and closes
    the pool on shutdown.
*/
import path from "path";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";
import { DataSource, DataSourceOptions, EntitySchema } from "typeorm";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { Log } from "tenshi/entity/Log";
import { User } from "tenshi/entity/User";

import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { ConstMessages } from "tenshi/consts/Const";
import {
    APP_MIGRATIONS_DIR, CORE_MIGRATIONS_DIR, MIGRATIONS_TABLE, MigrationRunner, loadMigrationClasses
} from "tenshi/persistance/MigrationRunner";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import type { TenshiModuleDefinition } from "tenshi/modules/defineModule";
import { DatabaseStartupError, explainDatabaseError } from "tenshi/persistance/DatabaseErrors";
import { seedSuperAdminAtStart } from "tenshi/persistance/Seeder";
import { assertVectorSupport } from "tenshi/persistance/Vector/VectorSupport";
import { adaptEntities } from "tenshi/persistance/Dialect/EntityTypes";
import { prepareEngine, speakTenshiSql, translatedEngine } from "tenshi/persistance/Dialect/EngineConnection";
import { POOL_WAIT_MS, limitPoolWait } from "tenshi/persistance/PoolWait";

type EntityList = Array<Function | string | EntitySchema>;

/** What the database start does after connecting. */
export interface DatabaseStartOptions {
    /** Run or check the migrations (default true). false = only connect (the CLI does it itself). */
    migrations?: boolean;
    /** Create the super admin of SUPER_ADMIN when it does not exist (default true). */
    seed?: boolean;
}

/**
 * The single DataSource (and connection pool) of the process. TypeORM, the raw SQL adapters of
 * MySQL/MariaDB, the database rate limiter and the token revocation share its pool, whose size is
 * DB.CONNECTION_LIMIT.
 *
 * Schema: with DB.SYNCHRONIZE=false (default) the schema comes from the migrations. When some are
 * pending the start stops with the command to run (npm run migration:run), unless
 * DB.MIGRATIONS_RUN=true, which runs them (one process at a time).
 *
 * Modules (tenshi/modules): the entities and migrations of the modules that are on (MODULES) or
 * installed (table tenshi_modules) are added to the connection; after the migrations the table
 * tenshi_modules is brought up to date.
 */
export class Database {

    private static instance: DataSource | null = null;
    private static initializing: Promise<DataSource> | null = null;
    private static initializedEntities: EntityList = [];
    private static extraMigrationDirs: string[] = [];
    private static startOptions: DatabaseStartOptions = {};
    /** The modules the connection loads (set at each start; null before the first one) */
    private static loadedModules: Array<Readonly<TenshiModuleDefinition>> | null = null;
    private constructor() {}

    /** The module registry of the application (loaded lazily: it reaches the queue and the events). */
    private static modules(): ModuleRegistry {
        return require("tenshi/modules/ModuleRegistry").moduleRegistry;
    }

    /**
     * Retrieves the singleton instance of the DataSource.
     * If it doesn't exist, it creates a new instance and initializes it.
     * Calls made while it is being initialized wait for the same initialization.
     *
     * @param {Array<Function | string | EntitySchema>} [entities] - Optional array of entities to be used by the DataSource.
     * @return {DataSource} The singleton instance of the DataSource.
     */
    public static async getInstance(entities?: EntityList): Promise<DataSource> {
        // A route probed by the OpenAPI generator never reaches the database (tenshi/openapi/RouteProbe.ts)
        assertNotProbing("The database");

        //validate entities
        if (entities) {
            Database.initializedEntities = [...new Set([...Database.initializedEntities, ...entities, Log, User])];
        } else if (Database.initializedEntities.length === 0) {
            Database.initializedEntities = [Log, User];
        }

        if (Database.instance && Database.instance.isInitialized) {
            const missing = (entities ?? []).filter(entity => !Database.instance!.hasMetadata(entity as any));
            if (missing.length > 0) {
                // Entities are registered when the connection starts: pass them to the first getInstance()/createApp()
                debuggingMessage(`Database.getInstance: ${missing.length} entity(ies) were given after the connection started and are not registered.`);
            }
            return Database.instance; // Return the singleton instance
        }

        if (!Database.initializing) {
            Database.initializing = Database.initialize().catch((error) => {
                // Allow a new attempt after a failed initialization
                Database.initializing = null;
                Database.instance = null;
                throw error;
            });
        }

        return Database.initializing;
    }

    /**
     * Waits for a start that is still running to end, connected or failed, without starting one. The unit tests wait for
     * it at the end of each file: a repository built by a test starts the connection in the background, and its failure
     * (no database there) must happen while the file still runs.
     */
    public static async settled(): Promise<void> {
        await Database.initializing?.catch(() => undefined);
    }

    /** Whether the DataSource is connected (without connecting). */
    public static isConnected(): boolean {
        return Database.instance !== null && Database.instance.isInitialized;
    }

    /** The DataSource when it is connected, null otherwise (never connects). */
    public static current(): DataSource | null {
        return Database.isConnected() ? Database.instance : null;
    }

    /** The entities of the next (or current) connection. */
    public static entities(): EntityList {
        return [...Database.initializedEntities];
    }

    /** Adds a folder of migrations (an application or a test), used by the next connection. */
    public static addMigrationDirectory(dir: string): void {
        if (!Database.extraMigrationDirs.includes(dir)) {
            Database.extraMigrationDirs.push(dir);
        }
    }

    /** Forgets a folder added with addMigrationDirectory (for the next connection). */
    public static removeMigrationDirectory(dir: string): void {
        Database.extraMigrationDirs = Database.extraMigrationDirs.filter(existing => existing !== dir);
    }

    /** What the next start does after connecting (the CLI connects without running the migrations). */
    public static setStartOptions(options: DatabaseStartOptions): void {
        Database.startOptions = { ...options };
    }

    /**
     * The migration folders of this configuration, in order: the framework, the application, the
     * folders of the modules that are loaded (on or installed; before the first start, the ones that
     * are on), the folders of addMigrationDirectory() and of the TENSHI_MIGRATIONS_DIRS environment
     * variable (separated by the path delimiter, ";" or ":").
     */
    public static migrationDirectories(config: AppConfig = ConfigManager.getInstance().getConfig()): string[] {
        const dirs = [CORE_MIGRATIONS_DIR, APP_MIGRATIONS_DIR];
        const registry = Database.modules();
        dirs.push(...registry.migrationDirectoriesOf(Database.loadedModules ?? registry.modulesToLoad(config)));
        const all = [...dirs, ...Database.extraMigrationDirs, ...Database.migrationDirectoriesFromEnv()];
        // The same folder twice would load its migrations twice (TypeORM refuses duplicates)
        return [...new Set(all)];
    }

    /** The folders of TENSHI_MIGRATIONS_DIRS (absolute), e.g. the test tables of the integration tests. */
    private static migrationDirectoriesFromEnv(): string[] {
        const value = String(process.env.TENSHI_MIGRATIONS_DIRS ?? "").trim();
        if (value === "") {
            return [];
        }
        return value.split(path.delimiter)
            .map(dir => dir.trim())
            .filter(dir => dir !== "")
            .map(dir => path.resolve(dir));
    }

    /**
     * The options of the DataSource of this configuration.
     * @param withDatabase - false = connect to the server without selecting the database (to create it)
     * @param withMigrations - false = no migrations (a short connection that only reads)
     */
    public static buildOptions(config: AppConfig, entities: EntityList, withDatabase: boolean = true,
                               withMigrations: boolean = true): DataSourceOptions {
        const isMySqlFamily = config.DB.TYPE === "mysql" || config.DB.TYPE === "mariadb";
        const connectionLimit = Math.max(1, Math.floor(Number(config.DB.CONNECTION_LIMIT) || 10));

        const options: any = {
            type: config.DB.TYPE,
            host: config.DB.HOST,
            port: config.DB.PORT,
            username: config.DB.USER,
            password: config.DB.PASSWORD,
            entities: withDatabase ? entities : [],
            migrations: withDatabase && withMigrations ? Database.migrationDirectories(config).flatMap(loadMigrationClasses) : [],
            migrationsTableName: MIGRATIONS_TABLE,
            migrationsTransactionMode: "each",
            // The schema comes from the migrations; synchronize is called below only with DB.SYNCHRONIZE
            synchronize: false,
            migrationsRun: false,
            logging: false,
        };
        if (withDatabase) {
            options.database = config.DB.NAME;
        }
        if (isMySqlFamily) {
            // utf8mb4 in the connection (emojis and every language), one pool for the whole process
            options.charset = "utf8mb4_unicode_ci";
            options.connectorPackage = "mysql2";
            options.extra = { connectionLimit };
        } else if (config.DB.TYPE === "postgres") {
            // Dates in UTC, a COUNT(*) as a number and 50 seconds at most waiting for a lock, as with MariaDB
            options.extra = { max: connectionLimit, connectionTimeoutMillis: POOL_WAIT_MS, options: "-c timezone=UTC -c lock_timeout=50s" };
            options.parseInt8 = true;
            options.installExtensions = false;
        } else if (config.DB.TYPE === "mssql") {
            options.pool = { max: connectionLimit, min: 0 };
            // useUTC: a date is the same moment here and in the server, whatever the time zone of this machine (TypeORM turns it off)
            options.options = { trustServerCertificate: true, useUTC: true };
            // The 15 seconds of the driver are few for a migration of a big table
            options.requestTimeout = 120_000;
        }
        return options as DataSourceOptions;
    }

    /**
     * A DataSource of this configuration, not connected yet. Every connection of the framework starts here: with PostgreSQL and SQL
     * Server it is also the place where the SQL of Tenshi is translated (tenshi/persistance/Dialect).
     */
    public static newDataSource(config: AppConfig, entities: EntityList, withMigrations: boolean = true, connections?: number): DataSource {
        const options = Database.buildOptions(connections === undefined ? config : { ...config, DB: { ...config.DB, CONNECTION_LIMIT: connections } },
            entities, true, withMigrations);
        adaptEntities(translatedEngine(config.DB.TYPE));
        return speakTenshiSql(new DataSource(options));
    }

    private static async initialize(): Promise<DataSource> {
        //get configuration file
        const config = ConfigManager.getInstance().getConfig();
        const start = { migrations: true, seed: true, ...Database.startOptions };

        // A repository created while the app is being built (new XRoutes() → GenericRepository) starts
        // the connection before createApp() passes the entities: wait one turn of the event loop so
        // every getInstance(entities) of the same synchronous code is included.
        await new Promise<void>(resolve => setImmediate(resolve));

        // The modules to load: the core ones, the ones that are on and the ones already installed
        const registry = Database.modules();
        const installed: Set<string> = registry.size() > 0
            ? await require("tenshi/modules/ModuleStateRepository").readInstalledModules(config, registry)
            : new Set<string>();
        const modules = registry.modulesToLoad(config, installed);
        Database.loadedModules = modules;
        const entities = [...new Set([...Database.initializedEntities, ...registry.entitiesOf(modules)])];

        const dataSource = Database.newDataSource(config, entities);
        try {
            await dataSource.initialize();
            const pool = (dataSource.driver as { pool?: any }).pool;
            if (!translatedEngine(config.DB.TYPE) && typeof pool?.getConnection === "function") limitPoolWait(pool);
            await prepareEngine(dataSource);
        } catch (error: any) {
            // A clear next step (create the database, check the host...), never the password
            throw explainDatabaseError(error, config.DB);
        }

        try {
            if (start.migrations) {
                if (config.DB.SYNCHRONIZE) {
                    debuggingMessage("DB.SYNCHRONIZE is true: the schema is changed to match the entities (development only).");
                    await dataSource.synchronize();
                } else {
                    const runner = new MigrationRunner(dataSource);
                    if (config.DB.MIGRATIONS_RUN) {
                        const executed = await runner.runPending();
                        if (executed.length > 0) {
                            debuggingMessage(`Migrations executed: ${executed.join(", ")}`);
                        }
                    } else {
                        const pending = await runner.pending();
                        if (pending.length > 0) {
                            throw new DatabaseStartupError(
                                `The database "${config.DB.NAME}" has ${pending.length} pending migration(s): ${pending.join(", ")}. ` +
                                Database.modulesToInstall(modules, pending) +
                                `Run "npm run migration:run" ("npm run setup" the first time), or set DB.MIGRATIONS_RUN=true, and start again.`,
                                "pending_migrations");
                        }
                    }
                }
            }

            if (modules.some(module => module.name === "vector")) {
                await assertVectorSupport(dataSource);
            }

            if (start.migrations && !config.DB.SYNCHRONIZE && registry.size() > 0) {
                // The real state of the modules (installed, on, has data)
                await require("tenshi/modules/ModuleStateRepository").syncModuleStates(dataSource, registry, config, modules);
            }

            if (start.seed) {
                // The system roles and the permissions of the modules
                // (only what is missing)
                await require("tenshi/rbac/RbacSeeder").seedRolesAndPermissions(dataSource, config, registry);
                //Create First User, as a User Admin
                await seedSuperAdminAtStart(dataSource, config);
                // The rows the loaded modules need (the sample plans of billing...)
                await Database.seedModules(dataSource, config, modules);
            }
        } catch (error: any) {
            await dataSource.destroy().catch(() => undefined);
            throw error instanceof DatabaseStartupError ? error : explainDatabaseError(error, config.DB);
        }

        Database.instance = dataSource;
        registry.markLoaded(modules.map(module => module.name), installed);
        debuggingMessage(ConstMessages.INIT_DATASOURCE); // Log a message when initialization is successful
        return dataSource;
    }

    /**
     * Runs the seed of every module of [modules] that has one (defineModule seed), in their order.
     * Without [modules], the modules this connection loaded. Each seed only adds what is missing.
     */
    static async seedModules(dataSource: DataSource, config: AppConfig = ConfigManager.getInstance().getConfig(),
                             modules: ReadonlyArray<Readonly<TenshiModuleDefinition>> = Database.loadedModules ?? []): Promise<void> {
        for (const module of modules) {
            if (typeof module.seed === "function") {
                await module.seed(dataSource, config);
            }
        }
    }

    /**
     * Runs the seedDeclared of every module of [modules] that has one: the rows for what the modules declare in their onLoad. The
     * application calls it at each start, after the onLoad of all of them (createApp). A process that starts without seeds skips it.
     */
    static async seedDeclared(dataSource: DataSource, config: AppConfig = ConfigManager.getInstance().getConfig(),
                              modules: ReadonlyArray<Readonly<TenshiModuleDefinition>> = Database.loadedModules ?? []): Promise<void> {
        if (Database.startOptions.seed === false) return;
        for (const module of modules) {
            await module.seedDeclared?.(dataSource, config);
        }
    }

    /**
     * The part of the "pending migrations" message about the modules: the modules that are on but
     * not installed (their tables do not exist yet), so the start says what turning them on needs.
     */
    private static modulesToInstall(modules: Array<Readonly<TenshiModuleDefinition>>, pending: string[]): string {
        const { migrationNamesOf } = require("tenshi/modules/ModuleStateRepository");
        const names = modules.filter(module => migrationNamesOf(module).some((name: string) => pending.includes(name)))
            .map(module => module.name);
        return names.length === 0 ? ""
            : `The module(s) ${names.join(", ")} are on but not installed (or have new tables): the migrations create their tables. `;
    }

    /**
     * Readiness: a SELECT 1 on the pool within [timeoutMs]. Never opens the connection: false when
     * the DataSource is not connected (yet, or any more).
     */
    public static async ping(timeoutMs: number = 2000): Promise<boolean> {
        const dataSource = Database.current();
        if (dataSource === null) {
            return false;
        }
        let timer: NodeJS.Timeout | undefined;
        try {
            const timeout = new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), timeoutMs);
                timer.unref?.();
            });
            const query = dataSource.query("SELECT 1 AS ok").then(() => true, () => false);
            return await Promise.race([query, timeout]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** Closes the connection (and waits for it). The next getInstance() connects again. */
    public static async closeConnection(): Promise<void> {
        const current = Database.instance;
        const pending = Database.initializing;
        Database.instance = null;
        Database.initializing = null;
        Database.loadedModules = null;
        Database.modules().resetLoaded();
        if (current && current.isInitialized) {
            await current.destroy();
        } else if (pending) {
            // A start in course: close it when it ends
            const started = await pending.catch(() => null);
            if (started && started.isInitialized) {
                await started.destroy();
            }
        }
    }
}

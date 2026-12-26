import { engineDiff } from "tenshi/persistance/Dialect/EngineDiff";
import { translatedEngine } from "tenshi/persistance/Dialect/EngineConnection";
import fs from "fs";
import path from "path";
import { DataSource, EntitySchema } from "typeorm";
import { AppConfig } from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { MigrationRunner, APP_MIGRATIONS_DIR } from "tenshi/persistance/MigrationRunner";
import {
    DatabaseStartupError, createDatabaseAdvice, databaseFamily, explainDatabaseError, isMissingRightError
} from "tenshi/persistance/DatabaseErrors";
import { engineSettingProblems, engineVersionProblem } from "tenshi/persistance/EngineCheck";
import { seedSuperAdmin, SeedResult } from "tenshi/persistance/Seeder";
import { superAdminProblems } from "tenshi/helpers/CredentialRules";
import { assertVectorSupport } from "tenshi/persistance/Vector/VectorSupport";
import { isModuleEnabledIn } from "tenshi/modules/ModuleRegistry";

/*
    The logic of `npm run setup` and `npm run migration:*` (the CLI files in tenshi/cli only parse the
    arguments and print).
*/

type EntityList = Array<Function | string | EntitySchema>;

/** A database name that can be written in CREATE DATABASE (letters, digits, _, $ and -). */
const DATABASE_NAME = /^[A-Za-z0-9_$-]{1,64}$/;

export interface SetupIO {
    log: (message: string) => void;
    /** Asks a yes/no question; null when nobody can answer (not a terminal) */
    ask: ((question: string) => Promise<boolean>) | null;
}

export interface SetupOptions {
    /** Create the database without asking */
    yes?: boolean;
    /** Never create the database */
    noCreate?: boolean;
}

export interface SetupResult {
    databaseCreated: boolean;
    migrationsExecuted: string[];
    superAdmin: SeedResult;
    vector: string | null;
    /** The modules that are on and installed after the setup */
    modules: string[];
}

/** The database every server of an engine has, to connect to before the one of the project exists (MySQL needs none). */
const MAINTENANCE_DATABASE: Record<string, string> = { postgres: "postgres", mssql: "master" };

/**
 * A connection to the server without the database of the configuration. Its statements are written for each engine here:
 * creating a database is the only thing that has no common SQL.
 */
function serverConnection(config: AppConfig): DataSource {
    const options: any = Database.buildOptions(config, [], false);
    const maintenance = MAINTENANCE_DATABASE[databaseFamily(config.DB.TYPE)];
    return new DataSource(maintenance === undefined ? options : { ...options, database: maintenance });
}

/** How each engine says whether a database exists; its name always travels apart. */
const EXISTS_SQL = {
    mysql: "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
    postgres: "SELECT datname AS name FROM pg_database WHERE datname = $1",
    mssql: "SELECT name FROM sys.databases WHERE name = @0",
} as const;

/** Whether the database of the configuration exists (connecting to the server without it). */
export async function databaseExists(config: AppConfig): Promise<boolean> {
    const server = serverConnection(config);
    try {
        await server.initialize();
    } catch (error: any) {
        throw explainDatabaseError(error, config.DB);
    }
    try {
        const rows = await server.query(EXISTS_SQL[databaseFamily(config.DB.TYPE)], [config.DB.NAME]);
        return rows.length > 0;
    } finally {
        await server.destroy();
    }
}

/** Stops the setup when the server is older than what Tenshi needs, before anything is created. */
async function assertEngineVersion(config: AppConfig): Promise<void> {
    if (databaseFamily(config.DB.TYPE) === "mysql") {
        return;
    }
    const server = serverConnection(config);
    await server.initialize();
    try {
        const problem = await engineVersionProblem(config.DB.TYPE, sql => server.query(sql));
        if (problem !== null) {
            throw new DatabaseStartupError(`${config.DB.HOST}:${config.DB.PORT}: ${problem}.`, "other");
        }
    } finally {
        await server.destroy();
    }
}

/** A collation of SQL Server that tells "a" from "A" (…_CS_…, …_BIN2): two emails that differ in a capital letter would be two accounts. */
const CASE_SENSITIVE_COLLATION = /_(CS|BIN|BIN2)(_|$)/i;

/**
 * The statements that create the database [name] (already checked: it cannot close the quotes).
 * @param serverCollation - only SQL Server: the collation of the server, which the new database takes unless it is case-sensitive
 */
export function createDatabaseStatements(type: string, name: string, serverCollation: string = ""): string[] {
    switch (databaseFamily(type)) {
        case "postgres":
            // template0: the only one that takes another encoding than its own
            return [`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`];
        case "mssql":
            return [
                `CREATE DATABASE [${name}]${CASE_SENSITIVE_COLLATION.test(serverCollation) ? " COLLATE Latin1_General_100_CI_AS_SC" : ""}`,
                // Who reads does not wait for who writes, as in the other engines
                `ALTER DATABASE [${name}] SET READ_COMMITTED_SNAPSHOT ON`,
            ];
        default:
            return [`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`];
    }
}

/** Whether the error says the database was already there (PostgreSQL 42P04, SQL Server 1801): two setups at the same time. */
const alreadyExists = (error: any): boolean => error?.code === "42P04" || Number(error?.number ?? error?.driverError?.number) === 1801;

/** Creates the database of the configuration (utf8mb4 / UTF8) when it is missing. Explains the error when the user has no rights. */
export async function createDatabase(config: AppConfig): Promise<void> {
    if (!DATABASE_NAME.test(config.DB.NAME)) {
        throw new Error(`DB.NAME "${config.DB.NAME}" is not a valid database name (letters, digits, _, $ and -)`);
    }
    const family = databaseFamily(config.DB.TYPE);
    if (family !== "mysql" && await databaseExists(config)) {
        return;   // Only MySQL has CREATE DATABASE IF NOT EXISTS
    }
    const server = serverConnection(config);
    await server.initialize();
    try {
        const collation = family === "mssql"
            ? String((await server.query("SELECT CAST(SERVERPROPERTY('Collation') AS nvarchar(128)) AS name"))[0]?.name ?? "") : "";
        for (const statement of createDatabaseStatements(config.DB.TYPE, config.DB.NAME, collation)) {
            await server.query(statement);
        }
    } catch (error: any) {
        if (alreadyExists(error)) {
            return;
        }
        if (isMissingRightError(error)) {
            throw new DatabaseStartupError(
                `The user "${config.DB.USER}" cannot create the database "${config.DB.NAME}". Ask an administrator to run: ${createDatabaseAdvice(config.DB)}`,
                "access_denied", error?.code ?? null);
        }
        throw explainDatabaseError(error, config.DB);
    } finally {
        await server.destroy();
    }
}

/** Deletes the database of the configuration with everything in it (npm run delete, only in development). */
export async function dropDatabase(config: AppConfig): Promise<void> {
    if (!DATABASE_NAME.test(config.DB.NAME)) {
        throw new Error(`DB.NAME "${config.DB.NAME}" is not a valid database name (letters, digits, _, $ and -)`);
    }
    const server = serverConnection(config);
    await server.initialize();
    try {
        // PostgreSQL and SQL Server do not delete a database that somebody is using: the connections are closed first
        switch (databaseFamily(config.DB.TYPE)) {
            case "postgres":
                await server.query(`DROP DATABASE "${config.DB.NAME}" WITH (FORCE)`);
                break;
            case "mssql":
                await server.query(`ALTER DATABASE [${config.DB.NAME}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${config.DB.NAME}]`);
                break;
            default:
                await server.query(`DROP DATABASE \`${config.DB.NAME}\``);
        }
    } finally {
        await server.destroy();
    }
}

/** Connects (single DataSource) without running anything at the start. */
export async function connectForMaintenance(entities: EntityList): Promise<DataSource> {
    Database.setStartOptions({ migrations: false, seed: false });
    try {
        return await Database.getInstance(entities);
    } finally {
        Database.setStartOptions({});
    }
}

/**
 * npm run setup: checks the connection, creates the database when it is missing (asking first in a
 * terminal), runs the migrations, checks the vector support when the module vector is on, and creates the
 * super administrator of SUPER_ADMIN.
 */
export async function runSetup(config: AppConfig, entities: EntityList, io: SetupIO, options: SetupOptions = {}): Promise<SetupResult> {
    const result: SetupResult = { databaseCreated: false, migrationsExecuted: [], superAdmin: "skipped", vector: null, modules: [] };

    // Before touching anything: an administrator that could not log in is not worth creating (names only, never the
    // values). So the seed below never answers "invalid" here (it does when the server starts with a bad value).
    const adminProblems = superAdminProblems(config);
    if (adminProblems.length > 0) {
        throw new Error(`The super administrator of the configuration cannot be created:\n - ${adminProblems.join("\n - ")}\nChange SUPER_ADMIN.USER_EMAIL / SUPER_ADMIN.PASSWORD (or TENSHI_SUPER_ADMIN_PASSWORD) and run "npm run setup" again.`);
    }

    io.log(`1/4 Database server ${config.DB.TYPE} at ${config.DB.HOST}:${config.DB.PORT} (user "${config.DB.USER}")`);
    const exists = await databaseExists(config);
    await assertEngineVersion(config);
    if (!exists) {
        io.log(`    The database "${config.DB.NAME}" does not exist.`);
        let create = options.yes === true;
        if (!create && !options.noCreate) {
            create = io.ask ? await io.ask(`    Create "${config.DB.NAME}" now?`) : true;
        }
        if (!create) {
            throw new DatabaseStartupError(
                `The database "${config.DB.NAME}" does not exist. Create it (${createDatabaseAdvice(config.DB, false)}) and run "npm run setup" again.`,
                "missing_database");
        }
        await createDatabase(config);
        result.databaseCreated = true;
        io.log(`    Database "${config.DB.NAME}" created.`);
    } else {
        io.log(`    Database "${config.DB.NAME}" found.`);
    }

    const dataSource = await connectForMaintenance(entities);
    try {
        io.log("2/4 Migrations");
        const runner = new MigrationRunner(dataSource);
        result.migrationsExecuted = await runner.runPending();
        io.log(result.migrationsExecuted.length > 0
            ? result.migrationsExecuted.map(name => `    executed ${name}`).join("\n")
            : "    nothing pending");
        for (const problem of await engineSettingProblems(dataSource)) {
            io.log(`    WARNING: ${problem}`);
        }

        // The real state of the modules (tenshi_modules): the ones whose migrations ran are installed
        const { moduleRegistry } = require("tenshi/modules/ModuleRegistry");
        if (moduleRegistry.size() > 0) {
            const { syncModuleStates } = require("tenshi/modules/ModuleStateRepository");
            const loaded = moduleRegistry.loadedNames().map((name: string) => moduleRegistry.get(name)).filter(Boolean);
            const states: Array<{ name: string; is_installed: boolean; is_enabled: boolean }> =
                await syncModuleStates(dataSource, moduleRegistry, config, loaded);
            result.modules = states.filter(state => state.is_installed && state.is_enabled).map(state => state.name);
            io.log(`    modules on and installed: ${result.modules.join(", ") || "(none)"}`);
        }

        io.log("3/4 Optional features");
        if (isModuleEnabledIn(config, "vector")) {
            const capability = await assertVectorSupport(dataSource);
            result.vector = capability.version;
            io.log(`    vectors: enabled (${capability.version})`);
        } else {
            io.log("    vectors: disabled (MODULES.vector=false)");
        }
        // Single or multi-tenant, chosen in TENANCY.MODE when the project starts
        const tenancyHints: Record<string, string> = {
            single: "one organization (npm run tenancy:to-multi moves the data to multi-tenant)",
            multi: "organizations, members and invitations (npm run tenancy:status)",
        };
        io.log(`    tenancy: ${config.TENANCY.MODE}, ${tenancyHints[config.TENANCY.MODE]}`);

        io.log("4/4 Roles, permissions and the super administrator");
        const { seedRolesAndPermissions } = require("tenshi/rbac/RbacSeeder");
        const seeded = await seedRolesAndPermissions(dataSource, config);
        io.log(`    roles created: ${seeded.rolesCreated.join(", ") || "(none)"}; permissions created: ${seeded.permissionsCreated.length}`);
        result.superAdmin = await seedSuperAdmin(dataSource, config);
        io.log(superAdminLine(result.superAdmin, config.SUPER_ADMIN.USER_EMAIL));
        // The rows the loaded modules need (the sample plans of billing...)
        await Database.seedModules(dataSource, config);
    } finally {
        await Database.closeConnection();
    }
    return result;
}

/** The line of the setup about the super administrator (its email only, never the password). */
function superAdminLine(seed: SeedResult, email: string): string {
    if (seed === "created") {
        return `    created ${email}`;
    }
    if (seed === "exists") {
        // The seed reports "exists" for the same email and also for the same user name of another account
        return `    a user with the email ${email} or the same user name already exists (not changed)`;
    }
    return "    skipped (SUPER_ADMIN.USER_EMAIL or PASSWORD is empty)";
}

//*************************************** */
//          Migration files
//*************************************** */

/** "add_orders" / "AddOrders" → "AddOrders" (letters and digits only). */
export function migrationClassBase(name: string): string {
    // Words split by anything that is not a letter or a digit, each one starting in upper case
    const words = String(name ?? "").split(/[^A-Za-z0-9]+/).filter(word => word !== "");
    const base = words.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join("");
    if (base === "" || !/^[A-Za-z]/.test(base)) {
        throw new Error("Give the migration a name that starts with a letter, e.g. npm run migration:create -- AddOrders");
    }
    return base;
}

/** The text of a migration file with these queries. */
export function migrationSource(className: string, upQueries: string[], downQueries: string[]): string {
    const lines = (queries: string[]) => queries.length === 0
        ? "        // Write the SQL here: await queryRunner.query(\"ALTER TABLE `t` ADD `c` varchar(100) NULL\");"
        : queries.map(query => `        await queryRunner.query(${JSON.stringify(query)});`).join("\n");
    return `import { MigrationInterface, QueryRunner } from "typeorm";

export class ${className} implements MigrationInterface {
    name = "${className}";

    public async up(queryRunner: QueryRunner): Promise<void> {
${lines(upQueries)}
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
${lines(downQueries)}
    }
}
`;
}

/** Writes <timestamp>-<Name>.ts in [dir] and returns its path. */
export function writeMigrationFile(name: string, upQueries: string[], downQueries: string[],
                                   dir: string = APP_MIGRATIONS_DIR, now: number = Date.now()): string {
    const base = migrationClassBase(name);
    const fileName = `${now}-${base}.ts`;
    const filePath = path.join(dir, fileName);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(filePath)) {
        throw new Error(`${filePath} already exists`);
    }
    fs.writeFileSync(filePath, migrationSource(`${base}${now}`, upQueries, downQueries), "utf8");
    return filePath;
}

/**
 * The SQL that would make the database match the entities, for npm run migration:generate: the schema diff of
 * TypeORM, or the one of Tenshi on PostgreSQL and SQL Server (it writes the common SQL, so the migration runs on the
 * four engines). Down queries come in the order they must run.
 */
export async function schemaDiff(dataSource: DataSource): Promise<{ up: string[]; down: string[] }> {
    const engine = translatedEngine(dataSource.options.type);
    if (engine !== null) {
        return engineDiff(dataSource, engine);
    }
    const sql = await dataSource.driver.createSchemaBuilder().log();
    return {
        up: sql.upQueries.map(query => query.query),
        down: sql.downQueries.map(query => query.query).reverse(),
    };
}

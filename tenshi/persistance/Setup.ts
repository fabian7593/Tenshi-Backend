import fs from "fs";
import path from "path";
import { DataSource, EntitySchema } from "typeorm";
import { AppConfig } from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { MigrationRunner, APP_MIGRATIONS_DIR } from "tenshi/persistance/MigrationRunner";
import { DatabaseStartupError, explainDatabaseError } from "tenshi/persistance/DatabaseErrors";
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

/** Whether the database of the configuration exists (connecting to the server without it). */
export async function databaseExists(config: AppConfig): Promise<boolean> {
    const server = new DataSource(Database.buildOptions(config, [], false));
    try {
        await server.initialize();
    } catch (error: any) {
        throw explainDatabaseError(error, config.DB);
    }
    try {
        const rows = await server.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?", [config.DB.NAME]);
        return rows.length > 0;
    } finally {
        await server.destroy();
    }
}

/** CREATE DATABASE with utf8mb4. Explains the error when the user has no rights. */
export async function createDatabase(config: AppConfig): Promise<void> {
    if (!DATABASE_NAME.test(config.DB.NAME)) {
        throw new Error(`DB.NAME "${config.DB.NAME}" is not a valid database name (letters, digits, _, $ and -)`);
    }
    const server = new DataSource(Database.buildOptions(config, [], false));
    await server.initialize();
    try {
        // The name was checked above: it cannot close the backticks
        await server.query(`CREATE DATABASE IF NOT EXISTS \`${config.DB.NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    } catch (error: any) {
        if (error?.code === "ER_DBACCESS_DENIED_ERROR" || error?.code === "ER_ACCESS_DENIED_ERROR" || Number(error?.errno) === 1044) {
            throw new DatabaseStartupError(
                `The user "${config.DB.USER}" cannot create the database "${config.DB.NAME}". Ask an administrator to run: ` +
                `CREATE DATABASE \`${config.DB.NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; ` +
                `GRANT ALL PRIVILEGES ON \`${config.DB.NAME}\`.* TO '${config.DB.USER}'@'%';`,
                "access_denied", error?.code ?? null);
        }
        throw explainDatabaseError(error, config.DB);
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
    if (!(await databaseExists(config))) {
        io.log(`    The database "${config.DB.NAME}" does not exist.`);
        let create = options.yes === true;
        if (!create && !options.noCreate) {
            create = io.ask ? await io.ask(`    Create "${config.DB.NAME}" now (utf8mb4)?`) : true;
        }
        if (!create) {
            throw new DatabaseStartupError(
                `The database "${config.DB.NAME}" does not exist. Create it (CREATE DATABASE \`${config.DB.NAME}\` CHARACTER SET utf8mb4 ` +
                `COLLATE utf8mb4_unicode_ci;) and run "npm run setup" again.`, "missing_database");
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
 * The SQL that would make the database match the entities (TypeORM schema diff), for
 * npm run migration:generate. Down queries come in the order they must run.
 */
export async function schemaDiff(dataSource: DataSource): Promise<{ up: string[]; down: string[] }> {
    const sql = await dataSource.driver.createSchemaBuilder().log();
    return {
        up: sql.upQueries.map(query => query.query),
        down: sql.downQueries.map(query => query.query).reverse(),
    };
}

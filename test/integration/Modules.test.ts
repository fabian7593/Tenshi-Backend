import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { MIGRATIONS_TABLE } from '@TenshiJS/persistance/MigrationRunner';
import { DatabaseStartupError } from '@TenshiJS/persistance/DatabaseErrors';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { listModuleStates, readInstalledModules, recordSwitch, tableExists } from '@TenshiJS/modules/ModuleStateRepository';
import { ModulePurgeError, planModulePurge, purgeConfirmationText, purgeModuleData } from '@TenshiJS/modules/ModuleData';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId, onMySql } from '../support/testEnv';

/*
    The life of a module against MariaDB, with a module and tables made by this test only
    (tenshi_test_mod_rows, tenshi_test_mod_children and tenshi_test_mod_outside):
      - off and never installed: its migrations are not loaded and its tables are never created;
      - turned on: the start says it is not installed (without DB.MIGRATIONS_RUN), the migrations
        create its tables, tenshi_modules says installed;
      - turned off: it stops being active, its data stays, it stays loaded (installed);
      - npm run module:purge: refused while it is on, while another module depends on it, while a
        table points to it, or without the written confirmation; then a backup and the drop.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const DIR = path.resolve(__dirname, '../../.tmp-test', `modules-${run}`);
const MIGRATIONS = path.join(DIR, 'migrations');
const BACKUPS = path.join(DIR, 'backups');
const MIGRATION = 'TestModRows1795478409100';
const TABLES = ['tenshi_test_mod_rows', 'tenshi_test_mod_children'];

const testModule = defineModule({
    name: 'testmods', version: '1.2.3', description: 'A module of the integration tests',
    migrations: [MIGRATIONS], tables: TABLES,
});
const dependentModule = defineModule({ name: 'testmods-plus', version: '1.0.0', description: 'Depends on testmods', dependsOn: ['testmods'] });

async function connect(): Promise<DataSource> {
    return Database.getInstance(applicationEntities(config));
}

async function reconnect(): Promise<DataSource> {
    await Database.closeConnection();
    return connect();
}

describeWithDb('modules: installed only when on, turned off without losing data, and their data deleted only by the purge', () => {
    let ds: DataSource;

    beforeAll(async () => {
        fs.mkdirSync(MIGRATIONS, { recursive: true });
        fs.writeFileSync(path.join(MIGRATIONS, `1795478409100-TestModRows.ts`), `
export class ${MIGRATION} {
    name = "${MIGRATION}";
    async up(queryRunner: any) {
        await queryRunner.query("CREATE TABLE IF NOT EXISTS \`tenshi_test_mod_rows\` (\`id\` int UNSIGNED NOT NULL AUTO_INCREMENT, \`note\` varchar(100) NULL, \`created_date\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (\`id\`)) ENGINE=InnoDB");
        await queryRunner.query("CREATE TABLE IF NOT EXISTS \`tenshi_test_mod_children\` (\`id\` int UNSIGNED NOT NULL AUTO_INCREMENT, \`row_id\` int UNSIGNED NOT NULL, PRIMARY KEY (\`id\`), CONSTRAINT \`FK_test_mod_children_row\` FOREIGN KEY (\`row_id\`) REFERENCES \`tenshi_test_mod_rows\`(\`id\`)) ENGINE=InnoDB");
    }
    async down(queryRunner: any) {
        await queryRunner.query("DROP TABLE IF EXISTS \`tenshi_test_mod_children\`");
        await queryRunner.query("DROP TABLE IF EXISTS \`tenshi_test_mod_rows\`");
    }
}
`);
        moduleRegistry.register(testModule, dependentModule);
        config.MODULES.testmods = false;
        config.MODULES['testmods-plus'] = false;
        ds = await reconnect();
    });

    afterAll(async () => {
        ds = await connect();
        await ds.query('DROP TABLE IF EXISTS `tenshi_test_mod_outside`');
        await ds.query('DROP TABLE IF EXISTS `tenshi_test_mod_children`');
        await ds.query('DROP TABLE IF EXISTS `tenshi_test_mod_rows`');
        await ds.query(`DELETE FROM \`${MIGRATIONS_TABLE}\` WHERE name = ?`, [MIGRATION]);
        await ds.query("DELETE FROM tenshi_modules WHERE name IN ('testmods', 'testmods-plus')");
        delete config.MODULES.testmods;
        delete config.MODULES['testmods-plus'];
        await Database.closeConnection();
        fs.rmSync(DIR, { recursive: true, force: true });
    });

    it('a module that is off and was never installed: its migrations are not loaded and its tables are not created', async () => {
        expect(Database.migrationDirectories()).not.toContain(MIGRATIONS);
        expect(moduleRegistry.isLoaded('testmods')).toBe(false);
        for (const table of TABLES) {
            expect(await tableExists(ds, table)).toBe(false);
        }
        expect((await readInstalledModules(config)).has('testmods')).toBe(false);
        // The modules of the application that are on were recorded at the start
        const states = await listModuleStates(ds);
        expect(states.find(state => state.name === 'auth')).toEqual(expect.objectContaining({ is_installed: true, is_enabled: true }));
        expect(states.find(state => state.name === 'testmods')).toBeUndefined();
    });

    it('turned on: the reload says it needs a restart; the start without MIGRATIONS_RUN says it is not installed', async () => {
        config.MODULES.testmods = true;
        expect(moduleRegistry.restartNeeded(['MODULES.testmods'], config)).toEqual(['MODULES.testmods']);
        // On, but this process did not load it: its routes and tables do not exist here yet
        expect(moduleRegistry.isActive('testmods')).toBe(false);

        config.DB.MIGRATIONS_RUN = false;
        try {
            await Database.closeConnection();
            const failure = await connect().catch(error => error);
            expect(failure).toBeInstanceOf(DatabaseStartupError);
            expect(failure.message).toContain(MIGRATION);
            expect(failure.message).toContain('The module(s) testmods are on but not installed');
            expect(failure.message).toContain('npm run migration:run');
        } finally {
            config.DB.MIGRATIONS_RUN = true;
        }
        ds = await connect();
        for (const table of TABLES) {
            expect(await tableExists(ds, table)).toBe(true);
        }
        expect(moduleRegistry.isActive('testmods')).toBe(true);
        const state = (await listModuleStates(ds)).find(row => row.name === 'testmods');
        expect(state).toEqual(expect.objectContaining({ version: '1.2.3', is_installed: true, is_enabled: true, has_data: false }));
        expect(state?.installed_date).toBeInstanceOf(Date);
    });

    it('turned off: it stops being active at once and its data stays; it is still installed (and loaded)', async () => {
        await ds.query("INSERT INTO tenshi_test_mod_rows (note) VALUES ('one'), ('two')");
        await ds.query('INSERT INTO tenshi_test_mod_children (row_id) SELECT id FROM tenshi_test_mod_rows');
        config.MODULES.testmods = false;
        expect(moduleRegistry.isActive('testmods')).toBe(false);
        await recordSwitch(ds, 'testmods', false);
        expect((await listModuleStates(ds)).find(row => row.name === 'testmods')).toEqual(expect.objectContaining({ is_enabled: false }));

        ds = await reconnect();
        expect(moduleRegistry.isLoaded('testmods')).toBe(true);
        expect(moduleRegistry.isActive('testmods')).toBe(false);
        const [{ total }] = await ds.query('SELECT COUNT(*) AS total FROM tenshi_test_mod_rows');
        expect(Number(total)).toBe(2);
        const state = (await listModuleStates(ds)).find(row => row.name === 'testmods');
        expect(state).toEqual(expect.objectContaining({ is_installed: true, is_enabled: false, has_data: true }));
        expect(state?.disabled_date).toBeInstanceOf(Date);
    });

    it('the purge refuses: a core module, a module that is on, one another module needs, one a table points to, and without the confirmation', async () => {
        expect((await planModulePurge(ds, moduleRegistry, config, 'auth')).problems[0]).toMatch(/core module/);
        expect((await planModulePurge(ds, moduleRegistry, config, 'nope')).problems[0]).toMatch(/not a module/);

        config.MODULES.testmods = true;
        expect((await planModulePurge(ds, moduleRegistry, config, 'testmods')).problems[0]).toMatch(/is on: set MODULES.testmods to false first/);
        config.MODULES['testmods-plus'] = true;
        expect((await planModulePurge(ds, moduleRegistry, config, 'testmods')).problems).toEqual(expect.arrayContaining([
            expect.stringMatching(/testmods-plus depend on "testmods"/),
        ]));
        config.MODULES.testmods = false;
        config.MODULES['testmods-plus'] = false;

        await ds.query('CREATE TABLE `tenshi_test_mod_outside` (`id` int UNSIGNED NOT NULL AUTO_INCREMENT, `row_id` int UNSIGNED NULL, ' +
                       'PRIMARY KEY (`id`), CONSTRAINT `FK_test_mod_outside_row` FOREIGN KEY (`row_id`) REFERENCES `tenshi_test_mod_rows`(`id`)) ENGINE=InnoDB');
        const blocked = await planModulePurge(ds, moduleRegistry, config, 'testmods');
        expect(blocked.problems).toEqual([expect.stringContaining('tenshi_test_mod_outside.row_id -> tenshi_test_mod_rows')]);
        await expect(purgeModuleData(ds, moduleRegistry, config, 'testmods', { confirmation: purgeConfirmationText('testmods'), backupDir: BACKUPS }))
            .rejects.toBeInstanceOf(ModulePurgeError);
        await ds.query('DROP TABLE `tenshi_test_mod_outside`');

        const plan = await planModulePurge(ds, moduleRegistry, config, 'testmods');
        expect(plan.problems).toEqual([]);
        expect(plan.tables).toEqual([{ name: 'tenshi_test_mod_rows', rows: 2 }, { name: 'tenshi_test_mod_children', rows: 2 }]);
        await expect(purgeModuleData(ds, moduleRegistry, config, 'testmods', { confirmation: 'yes', backupDir: BACKUPS }))
            .rejects.toThrow(/write "delete testmods" to confirm/);
        for (const table of TABLES) {
            expect(await tableExists(ds, table)).toBe(true);
        }
    });

    it('with the confirmation: a backup first, then the tables are dropped, its migrations forgotten and it is not installed', async () => {
        const result = await purgeModuleData(ds, moduleRegistry, config, 'testmods',
            { confirmation: purgeConfirmationText('testmods'), backupDir: BACKUPS });
        expect(result.forgottenMigrations).toEqual([MIGRATION]);
        const backup = fs.readFileSync(result.backupFile, 'utf8');
        expect(path.dirname(result.backupFile)).toBe(BACKUPS);
        if (onMySql()) expect(backup).toContain('CREATE TABLE `tenshi_test_mod_rows`');
        expect(backup).toMatch(/INSERT INTO [`"[]tenshi_test_mod_rows[`"\]]/);
        expect(backup).toContain("'one'");
        expect(backup).toMatch(/INSERT INTO [`"[]tenshi_test_mod_children[`"\]]/);
        for (const table of TABLES) {
            expect(await tableExists(ds, table)).toBe(false);
        }
        expect((await ds.query(`SELECT name FROM \`${MIGRATIONS_TABLE}\` WHERE name = ?`, [MIGRATION]))).toEqual([]);
        const state = (await listModuleStates(ds)).find(row => row.name === 'testmods');
        expect(state).toEqual(expect.objectContaining({ is_installed: false, has_data: false }));
        expect(state?.data_deleted_date).toBeInstanceOf(Date);

        // The backup brings the data back (restore it with the mysql / mariadb client): here, statement
        // by statement on one connection (the file switches the foreign keys off for its session)
        const restore = ds.createQueryRunner();
        await restore.connect();
        try {
            // In the other engines the module makes its tables first, and SQL Server takes the ids of one table in one go
            if (!onMySql()) await new (require(path.join(MIGRATIONS, fs.readdirSync(MIGRATIONS)[0]))[MIGRATION])().up(restore);
            const parts = ds.options.type === 'mssql' ? backup.split(/(?<=IDENTITY_INSERT \S+ OFF);\n/) : backup.split(/;\n/);
            for (const statement of parts.map(text => text.replace(/^--.*$/gm, '').trim()).filter(Boolean)) {
                await restore.query(statement);
            }
        } finally {
            await restore.query('SET FOREIGN_KEY_CHECKS = 1');
            await restore.release();
        }
        const [{ total }] = await ds.query('SELECT COUNT(*) AS total FROM tenshi_test_mod_rows');
        expect(Number(total)).toBe(2);
    });
});

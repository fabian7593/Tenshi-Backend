/*
    CLI of the migrations: run, revert, status, generate and create (npm run migration:*).
*/
//*************************************** */
//   npm run migration:<run|revert|status|generate|create>
//*************************************** */
//   migration:run                 executes the pending migrations (and seeds the missing roles and permissions)
//   migration:revert [-- N]       reverts the last migration (or the last N)
//   migration:status              lists the migrations and whether they were executed
//   migration:generate -- Name    writes src/migrations/<timestamp>-Name.ts with the SQL that makes the
//                                 database match the entities (review it before running it)
//   migration:create -- Name      writes an empty migration
// In production (compiled build): node build/tenshi/cli/migrate.js <command> (npm run migration:run:prod).
import '../aliases';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';

(async () => {
    const [command = 'status', ...rest] = process.argv.slice(2);
    const config = ConfigManager.getInstance().getConfig();
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { MigrationRunner } = await import('@TenshiJS/persistance/MigrationRunner');
    const { connectForMaintenance, schemaDiff, writeMigrationFile } = await import('@TenshiJS/persistance/Setup');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');

    if (command === 'create') {
        const file = writeMigrationFile(rest[0], [], []);
        console.log(`Created ${file}`);
        process.exit(0);
    }

    const dataSource = await connectForMaintenance(applicationEntities(config));
    const runner = new MigrationRunner(dataSource);
    try {
        switch (command) {
            case 'run': {
                const executed = await runner.runPending();
                console.log(executed.length > 0 ? executed.map(name => `executed ${name}`).join('\n') : 'No pending migrations.');
                // The roles and permissions that are missing (system roles, the modules)
                const { seedRolesAndPermissions } = await import('@TenshiJS/rbac/RbacSeeder');
                const seeded = await seedRolesAndPermissions(dataSource, config);
                console.log(`Roles created: ${seeded.rolesCreated.join(', ') || '(none)'}; permissions created: ${seeded.permissionsCreated.length}.`);
                // The rows of the loaded modules (the sample plans of billing...)
                await Database.seedModules(dataSource, config);
                break;
            }
            case 'revert': {
                const steps = rest[0] ? Math.max(1, parseInt(rest[0], 10) || 1) : 1;
                const reverted = await runner.revert(steps);
                console.log(reverted.length > 0 ? reverted.map(name => `reverted ${name}`).join('\n') : 'No executed migrations to revert.');
                break;
            }
            case 'status': {
                const states = await runner.status();
                for (const state of states) {
                    console.log(`${state.executed ? '[x]' : '[ ]'} ${state.name}`);
                }
                const pending = states.filter(state => !state.executed).length;
                console.log(`${states.length} migration(s), ${pending} pending - database "${config.DB.NAME}"`);
                break;
            }
            case 'generate': {
                const pending = await runner.pending();
                if (pending.length > 0) {
                    throw new Error(`Run the pending migrations first (${pending.join(', ')}): the new one is the difference after them.`);
                }
                const diff = await schemaDiff(dataSource);
                if (diff.up.length === 0) {
                    console.log('The database already matches the entities: nothing to generate.');
                    break;
                }
                const file = writeMigrationFile(rest[0], diff.up, diff.down);
                console.log(`Created ${file} (${diff.up.length} statement(s)). Review it, then: npm run migration:run`);
                break;
            }
            default:
                throw new Error(`Unknown command "${command}": use run, revert, status, generate or create`);
        }
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`Migration failed: ${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

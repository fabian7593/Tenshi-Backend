//*************************************** */
//   npm run roles:import -- <path to roles.json>   (node build/tenshi/cli/roles.js import <file>)
//*************************************** */
// One time, when you update from Tenshi 1.x: reads the roles.json of your 1.x application and adds its
// roles and permissions to the database (see tenshi/rbac/RolesImport.ts). It only adds: nothing is
// changed or removed, and running it again adds nothing. It asks you to write "import roles" first
// (--confirm="import roles" answers the question, for scripts). The server never reads the file.
// Never prints passwords or secrets.
import '../aliases';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';

/** The value of --name=value in the arguments, or null. */
function option(args: string[], name: string): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : null;
}

async function askText(question: string): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
        return await new Promise(resolve => rl.question(question, resolve));
    } finally {
        rl.close();
    }
}

(async () => {
    const args = process.argv.slice(2);
    const [command, file] = args;
    if (command !== 'import' || !file || file.startsWith('--')) {
        throw new Error('Usage: npm run roles:import -- <path to the roles.json of Tenshi 1.x> [--confirm="import roles"]');
    }
    const { ROLES_IMPORT_CONFIRMATION, RolesFileError, importRoles, rolesFromFile } = await import('@TenshiJS/rbac/RolesImport');

    // The file is read and checked before anything touches the database
    let roles;
    try {
        roles = rolesFromFile(JSON.parse(fs.readFileSync(path.resolve(file), 'utf8').replace(/^﻿/, '')));
    } catch (error: any) {
        throw new Error(error instanceof RolesFileError ? `${file} cannot be imported: ${error.message}.`
            : `${file} cannot be read as JSON (${error?.code ?? error?.message ?? 'unknown error'}).`);
    }

    const config = ConfigManager.getInstance().getConfig();
    // Loaded after the configuration: the modules read it when they are imported
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { MigrationRunner } = await import('@TenshiJS/persistance/MigrationRunner');
    const { seedRolesAndPermissions } = await import('@TenshiJS/rbac/RbacSeeder');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');

    const dataSource = await connectForMaintenance(applicationEntities(config));
    try {
        const pending = await new MigrationRunner(dataSource).pending();
        if (pending.length > 0) {
            throw new Error(`Run the pending migrations first (npm run migration:run): ${pending.join(', ')}.`);
        }
        // The system roles and the permissions of the modules exist before the file is added to them
        await seedRolesAndPermissions(dataSource, config);

        const plan = await importRoles(dataSource, roles, false);
        console.log(`${roles.length} role(s) in the file: ${plan.rolesCreated.length} to create, ${plan.rolesFound.length} already in the database.`);
        console.log(`${plan.permissionsCreated.length} new permission(s); at most ${plan.grantsAdded} grant(s) to add. Nothing is removed.`);

        let confirmation = option(args, 'confirm');
        if (confirmation === null && process.stdin.isTTY) {
            confirmation = await askText(`Write "${ROLES_IMPORT_CONFIRMATION}" to go on: `);
        }
        if ((confirmation ?? '').trim() !== ROLES_IMPORT_CONFIRMATION) {
            throw new Error(`Nothing was changed: it needs the written confirmation "${ROLES_IMPORT_CONFIRMATION}".`);
        }
        const done = await importRoles(dataSource, roles, true);
        console.log(`Roles created: ${done.rolesCreated.join(', ') || '(none)'}; permissions created: ${done.permissionsCreated.length}; grants added: ${done.grantsAdded}.`);
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`\n${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

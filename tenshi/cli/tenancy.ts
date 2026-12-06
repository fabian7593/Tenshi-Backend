//*************************************** */
//   npm run tenancy:status | tenancy:to-multi | tenancy:to-single   (node build/tenshi/cli/tenancy.js ...)
//*************************************** */
// status      the mode of the configuration, the organizations, the rows of the tenant entities
//             without an organization and the accounts without a membership
// to-multi    moves the data of a single-tenant app to multi-tenant (see tenshi/tenancy/TenancyMigration.ts):
//             asks you to write "migrate to multi", writes a backup (.sql) first, creates the default
//             organization, fills the tenant columns and makes every account a member with its role.
//             --confirm="migrate to multi" answers the question (scripts); --owner=<email> chooses the
//             owner (default: the oldest active super admin); --name="..." names the organization;
//             --backup-dir=<folder> chooses where the backup goes (default: backups/).
//             Then set TENANCY.MODE = "multi" and restart. Nothing is deleted.
//             The admin role becomes the administrator of an organization (level 60, organization permissions)
//             and the billing records of a user (subscription, usage, trial, coupons, credit wallet) go to the
//             organization the user owns; what has no clear answer stays as it is and is listed.
// to-single   refused with more than one organization; else asks you to write "migrate to single", writes a
//             backup, gives the admin role back its single-mode shape (level 80, its permissions) and moves the
//             billing records of the organization to its owner (what has no clear answer stays and is listed).
//             Then set TENANCY.MODE to "single" and restart. Nothing is deleted.
// Never prints passwords or secrets.
import '../aliases';
import path from 'path';
import readline from 'readline';
import ConfigManager, { APP_ROOT } from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';
import type { BillingMoveSummary } from '@TenshiJS/tenancy/BillingOwnerMove';

/** The value of --name=value in the arguments, or null. */
function option(args: string[], name: string): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : null;
}

/** Prints what the move of the billing records did: the owners moved and, one reason at a time, the ones left as they are. */
function printBilling(summary: BillingMoveSummary): void {
    const target = summary.direction === 'to-organization' ? 'organization' : 'user';
    console.log(`Billing records moved to their ${target}: ${summary.moved.length} owner(s).`);
    for (const moved of summary.moved) {
        const rows = Object.entries(moved.rows).filter(([, total]) => total > 0).map(([table, total]) => `${table}: ${total}`).join(', ');
        console.log(`  ${moved.from} -> ${moved.to} (${rows || 'nothing'})`);
    }
    if (summary.skipped.length === 0) return;
    console.log(`Left as they are (no clear answer, YOU decide what to do with them): ${summary.skipped.length} owner(s).`);
    const byReason = new Map<string, string[]>();
    for (const item of summary.skipped) byReason.set(item.reason, [...(byReason.get(item.reason) ?? []), item.ownerId]);
    for (const [reason, owners] of byReason) {
        console.log(`  ${reason}: ${owners.length} owner(s): ${owners.slice(0, 10).join(', ')}${owners.length > 10 ? ', ...' : ''}`);
    }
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
    const command = args[0] ?? 'status';
    const configManager = ConfigManager.getInstance();
    const config = configManager.getConfig();
    const configuredMode = config.TENANCY.MODE;
    if (command === 'to-multi') {
        // This process works as multi-tenant (its tables and the owner role); the file is not changed
        config.TENANCY.MODE = 'multi';
        config.MODULES.organizations = true;
    }
    // Loaded after the configuration: the modules read it when they are imported
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { MigrationRunner } = await import('@TenshiJS/persistance/MigrationRunner');
    const { moduleRegistry } = await import('@TenshiJS/modules/ModuleRegistry');
    const { fixTenancyModeAtStart } = await import('@TenshiJS/tenancy/Tenancy');
    const { seedRolesAndPermissions } = await import('@TenshiJS/rbac/RbacSeeder');
    const { TO_MULTI_CONFIRMATION, TO_SINGLE_CONFIRMATION, migrateToMulti, migrateToSingle, planToMulti, planToSingle } =
        await import('@TenshiJS/tenancy/TenancyMigration');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    fixTenancyModeAtStart(config);

    const dataSource = await connectForMaintenance(applicationEntities(config));
    try {
        if (command === 'status') {
            const plan = await planToMulti(dataSource, moduleRegistry);
            console.log(`TENANCY.MODE: ${configuredMode} (${configManager.getConfigPath()})`);
            console.log(`Organizations: ${plan.organizations}`);
            for (const table of plan.tenantTables) {
                console.log(`  ${table.table}: ${table.rowsWithoutOrganization} row(s) without an organization`);
            }
            console.log(`Accounts without a membership in the default organization: ${plan.accountsWithoutMembership}`);
        } else if (command === 'to-multi') {
            const executed = await new MigrationRunner(dataSource).runPending();
            if (executed.length > 0) console.log(`Migrations executed: ${executed.join(', ')}`);
            // The owner role (TENANCY.OWNER_ROLE) and the permissions of the organizations
            await seedRolesAndPermissions(dataSource, config, moduleRegistry);
            const ownerEmail = option(args, 'owner');
            const plan = await planToMulti(dataSource, moduleRegistry, { ownerEmail });
            if (plan.problems.length > 0) {
                throw new Error(`Nothing was changed: ${plan.problems.join('; ')}.`);
            }
            console.log(plan.reuse ? `The organization "${plan.reuse.name}" becomes the default one.` : 'A default organization will be created.');
            console.log(`Owner: ${plan.owner!.email}. Accounts that become members: ${plan.accountsWithoutMembership}.`);
            for (const table of plan.tenantTables) {
                console.log(`  ${table.table}: ${table.rowsWithoutOrganization} row(s) get the organization`);
            }
            let confirmation = option(args, 'confirm');
            if (confirmation === null && process.stdin.isTTY) {
                confirmation = await askText(`Write "${TO_MULTI_CONFIRMATION}" to go on (a backup is written first): `);
            }
            const backupDir = path.resolve(option(args, 'backup-dir') ?? path.join(APP_ROOT, 'backups'));
            const result = await migrateToMulti(dataSource, moduleRegistry, config,
                { confirmation, backupDir, ownerEmail, name: option(args, 'name') });
            console.log(`Backup: ${result.backupFile}`);
            console.log(`Admin role: level 60, ${result.adminRole.grantsRemoved} platform grant(s) removed, ${result.adminRole.grantsAdded} grant(s) added.`);
            console.log(`Organization ${result.organizationId} (${result.organizationCreated ? 'created' : 'reused'}); ` +
                `${result.membershipsCreated} membership(s) created.`);
            printBilling(result.billing);
            console.log(`Now set TENANCY.MODE to "multi" in ${configManager.getConfigPath()} and restart.`);
        } else if (command === 'to-single') {
            const plan = await planToSingle(dataSource);
            if (plan.problems.length > 0) {
                throw new Error(`Refused: ${plan.problems.join('; ')}.`);
            }
            let confirmation = option(args, 'confirm');
            if (confirmation === null && process.stdin.isTTY) {
                confirmation = await askText(`Write "${TO_SINGLE_CONFIRMATION}" to go on (a backup is written first): `);
            }
            const backupDir = path.resolve(option(args, 'backup-dir') ?? path.join(APP_ROOT, 'backups'));
            const changed = await migrateToSingle(dataSource, moduleRegistry, { confirmation, backupDir });
            console.log(`Backup: ${changed.backupFile}`);
            console.log(`Admin role: level 80 again, ${changed.result.grantsAdded} grant(s) added.`);
            printBilling(changed.billing);
            console.log(`Set TENANCY.MODE to "single" in ${configManager.getConfigPath()} and restart ` +
                `(the organization and its members stay).`);
        } else {
            throw new Error(`Unknown command "${command}": use status, to-multi or to-single`);
        }
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`\n${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

//*************************************** */
//   npm run tenancy:status | tenancy:to-multi | tenancy:to-single | tenancy:repair-roles   (node build/tenshi/cli/tenancy.js ...)
//*************************************** */
// status      the mode of the configuration, the organizations, the rows of the tenant entities
//             without an organization and the accounts without a membership
// to-multi    moves the data of a single-tenant app to multi-tenant (see tenshi/tenancy/TenancyMigration.ts):
//             --strategy=shared     one organization for everybody (an internal app): created, its tenant columns
//                                   filled, every account a member with its role. --owner=<email> chooses the owner
//                                   (default: the oldest active super admin); --name="..." names the organization.
//             --strategy=per-user   one organization per customer (a SaaS): every account that is not the super admin
//                                   owns an organization of its own, with its rows, plan and credits.
//             Without --strategy a terminal asks; a script is stopped with both options.
//             Asks you to write "migrate to multi" and writes a backup (.sql) first.
//             --confirm="migrate to multi" answers the question (scripts);
//             --backup-dir=<folder> chooses where the backup goes (default: backups/).
//             Then set TENANCY.MODE = "multi" and restart. Nothing is deleted.
//             The admin role becomes the administrator of an organization (level 60, organization permissions)
//             and the billing records of a user (subscription, usage, trial, coupons, credit wallet) go to the
//             organization the user owns; what has no clear answer stays as it is and is listed.
// to-single   refused with more than one organization; else asks you to write "migrate to single", writes a
//             backup, gives the admin role back its single-mode shape (level 80, its permissions) and moves the
//             billing records of the organization to its owner (what has no clear answer stays and is listed).
//             Then set TENANCY.MODE to "single" and restart. Nothing is deleted.
// repair-roles  for a database that is ALREADY multi-tenant whose admin role still holds permissions that reach the whole platform
//             (the start warns about it; to-multi stops there because it would move data that is already split). Reads the admin
//             role: when it is right it says so and does nothing (no backup, no question); else asks you to write "repair roles",
//             writes a backup (.sql) of roles and role_permissions, gives the admin role its multi-tenant shape (level 60, only
//             organization permissions) and audits it. Only grants of the admin role are removed. It can run again.
//             --confirm="repair roles" answers the question (scripts); --backup-dir=<folder> chooses where the backup goes.
// Never prints passwords or secrets.
import '../aliases';
import path from 'path';
import readline from 'readline';
import ConfigManager, { APP_ROOT } from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';
import type { BillingMoveSummary } from '@TenshiJS/tenancy/BillingOwnerMove';
import type { ToMultiPlan } from '@TenshiJS/tenancy/TenancyMigration';
import { chooseStrategy } from '@TenshiJS/tenancy/TenancyStrategy';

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

/** What a move to multi-tenant would do, in lines (the plan of one strategy). */
function printPlan(plan: ToMultiPlan): void {
    if (plan.strategy === 'per-user') {
        console.log(`  ${plan.accountsWithoutMembership} account(s) get an organization of their own (the super admin does not).`);
        for (const table of plan.perUser) {
            if (table.handledBy === 'billing') {
                if (table.rowsWithoutOrganization > 0) console.log(`  ${table.table}: ${table.rowsWithoutOrganization} row(s) move with the billing records`);
            } else if (table.rowsWithoutOrganization > 0) {
                console.log(`  ${table.table}: ${table.rowsToFill} row(s) go to the organization of their account, ${table.rowsLeftOut} stay without one (listed)`);
            }
        }
    } else {
        for (const table of plan.tenantTables) {
            console.log(`  ${table.table}: ${table.rowsWithoutOrganization} row(s) get the organization`);
        }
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
    const { REPAIR_ROLES_CONFIRMATION, planRepairRoles, repairRoles } = await import('@TenshiJS/tenancy/RoleRepair');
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
            // What each strategy would do
            console.log('\nIf you run to-multi --strategy=shared (one organization for everybody):');
            console.log(`  1 organization (${plan.reuse ? 'the existing one' : 'new'}); ${plan.accountsWithoutMembership} account(s) become members.`);
            for (const problem of plan.problems) console.log(`  It would stop: ${problem}`);
            const perUser = await planToMulti(dataSource, moduleRegistry, { strategy: 'per-user' });
            console.log('\nIf you run to-multi --strategy=per-user (one organization per customer):');
            printPlan(perUser);
            for (const problem of perUser.problems) console.log(`  It would stop: ${problem}`);
        } else if (command === 'to-multi') {
            // First of all: a wrong or missing choice must not touch the database (not even the migrations)
            const strategy = await chooseStrategy(option(args, 'strategy'),
                { interactive: Boolean(process.stdin.isTTY), ask: askText });
            const executed = await new MigrationRunner(dataSource).runPending();
            if (executed.length > 0) console.log(`Migrations executed: ${executed.join(', ')}`);
            // The owner role (TENANCY.OWNER_ROLE) and the permissions of the organizations
            await seedRolesAndPermissions(dataSource, config, moduleRegistry);
            const ownerEmail = option(args, 'owner');
            const plan = await planToMulti(dataSource, moduleRegistry, { ownerEmail, name: option(args, 'name'), strategy });
            if (plan.problems.length > 0) {
                throw new Error(`Nothing was changed: ${plan.problems.join('; ')}.`);
            }
            if (strategy === 'shared') {
                console.log(plan.reuse ? `The organization "${plan.reuse.name}" becomes the default one.` : 'A default organization will be created.');
                console.log(`Owner: ${plan.owner!.email}. Accounts that become members: ${plan.accountsWithoutMembership}.`);
            } else {
                console.log('Every customer gets an organization of its own and becomes its owner.');
            }
            printPlan(plan);
            let confirmation = option(args, 'confirm');
            if (confirmation === null && process.stdin.isTTY) {
                confirmation = await askText(`Write "${TO_MULTI_CONFIRMATION}" to go on (a backup is written first): `);
            }
            const backupDir = path.resolve(option(args, 'backup-dir') ?? path.join(APP_ROOT, 'backups'));
            const result = await migrateToMulti(dataSource, moduleRegistry, config,
                { confirmation, backupDir, strategy, ownerEmail, name: option(args, 'name') });
            console.log(`Backup: ${result.backupFile}`);
            console.log(`Admin role: level 60, ${result.adminRole.grantsRemoved} platform grant(s) removed, ${result.adminRole.grantsAdded} grant(s) added.`);
            if (result.strategy === 'per-user') {
                console.log(`${result.organizationsCreated} organization(s) created, one per customer; ${result.membershipsCreated} owner membership(s).`);
                for (const table of result.rowsFilled) console.log(`  ${table.table}: ${table.rows} row(s) filled`);
                if (result.leftOut.length > 0) {
                    console.log('Rows left without organization (their account is missing, deleted or the super admin; YOU decide what to do with them):');
                    for (const item of result.leftOut) {
                        console.log(`  ${item.table}: ${item.rows} row(s)${item.accounts.length ? `; accounts: ${item.accounts.join(', ')}` : ''}`);
                    }
                }
            } else {
                console.log(`Organization ${result.organizationId} (${result.organizationCreated ? 'created' : 'reused'}); ` +
                    `${result.membershipsCreated} membership(s) created.`);
            }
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
        } else if (command === 'repair-roles') {
            if (configuredMode !== 'multi') {
                throw new Error(`Refused: TENANCY.MODE is "${configuredMode}". The admin role is repaired in a multi-tenant application (to move a single-tenant one use tenancy:to-multi).`);
            }
            const problems = await planRepairRoles(dataSource);
            if (problems.length === 0) {
                console.log('The admin role is already the administrator of an organization: nothing to repair, nothing changed.');
            } else {
                problems.forEach(problem => console.log(`  ${problem}`));
                let confirmation = option(args, 'confirm');
                if (confirmation === null && process.stdin.isTTY) {
                    confirmation = await askText(`Write "${REPAIR_ROLES_CONFIRMATION}" to go on (a backup is written first): `);
                }
                const backupDir = path.resolve(option(args, 'backup-dir') ?? path.join(APP_ROOT, 'backups'));
                const repaired = await repairRoles(dataSource, moduleRegistry, { confirmation, backupDir });
                console.log(`Backup: ${repaired.backupFile}`);
                console.log(`Admin role: level 60, ${repaired.result!.grantsRemoved} platform grant(s) removed, ${repaired.result!.grantsAdded} grant(s) added.`);
                console.log('Nothing was deleted except those grants. Restart the server (or wait a moment: the other processes load the roles again by themselves).');
            }
        } else {
            throw new Error(`Unknown command "${command}": use status, to-multi, to-single or repair-roles`);
        }
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`\n${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

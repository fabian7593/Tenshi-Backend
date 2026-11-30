//*************************************** */
//   npm run module:status | npm run module:purge -- <module>   (node build/tenshi/cli/modules.js ...)
//*************************************** */
// status   the modules of the application: on or off (MODULES), core, installed, version, has data
// purge    deletes the data of a module that is off: it refuses when another module needs it, asks
//          you to write "delete <module>", writes a backup (.sql) first and then drops its tables.
//          --confirm="delete <module>" answers the question (scripts); --backup-dir=<folder>
//          chooses where the backup goes (default: backups/ in the project folder).
// Never prints passwords or secrets.
import '../aliases';
import path from 'path';
import readline from 'readline';
import ConfigManager, { APP_ROOT } from '@TenshiJS/config/ConfigManager';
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
    const command = args[0] ?? 'status';
    const config = ConfigManager.getInstance().getConfig();
    // Loaded after the configuration: the modules read it when they are imported
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { moduleRegistry } = await import('@TenshiJS/modules/ModuleRegistry');
    const { listModuleStates } = await import('@TenshiJS/modules/ModuleStateRepository');
    const { planModulePurge, purgeModuleData, purgeConfirmationText } = await import('@TenshiJS/modules/ModuleData');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');

    const dataSource = await connectForMaintenance(applicationEntities(config));
    try {
        if (command === 'status') {
            const states = new Map((await listModuleStates(dataSource).catch(() => [])).map(state => [state.name, state]));
            for (const definition of moduleRegistry.list()) {
                const state = states.get(definition.name);
                const on = moduleRegistry.enabledIn(config, definition.name) ? 'on ' : 'off';
                const kind = definition.core ? 'core' : '    ';
                const installed = state?.is_installed ? `installed ${state.version}` : 'not installed';
                const data = state?.has_data ? ', has data' : '';
                console.log(`  ${definition.name.padEnd(14)} ${on} ${kind}  ${installed}${data}`);
            }
        } else if (command === 'purge') {
            const name = String(args[1] ?? '').trim();
            if (name === '' || name.startsWith('--')) {
                throw new Error('Name the module: npm run module:purge -- <module>');
            }
            const plan = await planModulePurge(dataSource, moduleRegistry, config, name);
            if (plan.problems.length > 0) {
                throw new Error(`Nothing was deleted: ${plan.problems.join('; ')}.`);
            }
            console.log(`The data of the module "${name}" (it cannot be undone; a backup is written first):`);
            for (const table of plan.tables) {
                console.log(`  ${table.name}: ${table.rows} row(s)`);
            }
            let confirmation = option(args, 'confirm');
            if (confirmation === null && process.stdin.isTTY) {
                confirmation = await askText(`Write "${purgeConfirmationText(name)}" to delete it: `);
            }
            const backupDir = path.resolve(option(args, 'backup-dir') ?? path.join(APP_ROOT, 'backups'));
            const result = await purgeModuleData(dataSource, moduleRegistry, config, name, { confirmation, backupDir });
            console.log(`Backup: ${result.backupFile}`);
            console.log(`Deleted the tables ${result.tables.map(table => table.name).join(', ') || '(none)'}; the module is not installed now.`);
        } else {
            throw new Error(`Unknown command "${command}": use status or purge`);
        }
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`\n${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

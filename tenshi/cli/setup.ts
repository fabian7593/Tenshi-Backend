/*
    CLI: first-time setup of a project (npm run setup): creates the tables and seeds the base data.
*/
//*************************************** */
//   npm run setup  (node build/tenshi/cli/setup.js)
//*************************************** */
// 1. checks the database server and creates the database when it is missing (asks first in a terminal;
//    --yes creates it without asking, --no-create never creates it);
// 2. runs the pending migrations; 3. checks the optional features; 4. creates the super administrator;
// then prints the next steps. Never prints passwords or secrets.
import '../aliases';
import readline from 'readline';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';

async function ask(question: string): Promise<boolean> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
        const answer: string = await new Promise(resolve => rl.question(`${question} [Y/n] `, resolve));
        return !/^\s*n/i.test(answer);
    } finally {
        rl.close();
    }
}

(async () => {
    const args = process.argv.slice(2);
    const configManager = ConfigManager.getInstance();
    const config = configManager.getConfig();
    // Loaded after the configuration: the modules read it when they are imported
    const { runSetup } = await import('@TenshiJS/persistance/Setup');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');

    console.log(`Tenshi setup - configuration: ${configManager.getConfigPath()}`);
    const overrides = configManager.getAppliedOverrides();
    if (overrides.length > 0) {
        console.log(`Environment overrides: ${overrides.join(', ')}`);
    }

    const result = await runSetup(config, applicationEntities(config), {
        log: (message) => console.log(message),
        ask: process.stdin.isTTY && process.stdout.isTTY ? ask : null,
    }, { yes: args.includes('--yes') || args.includes('-y'), noCreate: args.includes('--no-create') });

    console.log('\nReady. Next steps:');
    console.log('  npm run dev                 start in development (reloads on changes)');
    console.log('  npm run build && npm start  start the compiled app (GET /health, GET /ready)');
    console.log('  npm run start:cluster       several processes (pm2 if it is installed, the native cluster of Node if not)');
    if (result.superAdmin !== 'skipped') {
        console.log(`  POST /auth/login            with ${config.SUPER_ADMIN.USER_EMAIL} and the SUPER_ADMIN.PASSWORD of the configuration`);
    }
    console.log('  npm run migration:status    the migrations of this database');
    process.exit(0);
})().catch((error: any) => {
    console.error(`\nSetup failed: ${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});

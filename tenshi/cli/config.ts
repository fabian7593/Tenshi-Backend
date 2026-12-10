/*
    npm run config:check -- --env=staging                              (node build/tenshi/cli/config.js check --env=staging)
    npm run config:set -- --env=staging TENANCY.SEATS=false --dry-run
    npm run config:get -- --env=staging TENANCY

    check   reads the configuration of an environment the way the server does and says what would stop it or is
            missing. For CI/CD: it exits with 1 when something fails. It never prints a value, only names.

      --env=<name>     the environment (tenshi-config.<name>.json); without it, TENSHI_ENV or the default file
      --production     apply the production start guard (the default for --env=prod and for NODE_ENV=production)
      --strict         warnings fail the check too
      --json           print the result as JSON (names only)
      --online         after the check, open the database and the providers' APIs and compare what is there (the trial cycle of every PayPal
                       plan with the trial_days of its price). Only with the keys of the provider set; it never prints a value

    Without --online it does not open the database.

    set     writes keys that are not secrets in the file of the environment, after the same checks as the start; it shows the value
            before and after, and keeps a copy of the old file (--dry-run: it only shows)
    get     shows the value of a key, or of a whole group, without its secrets

    The logic is in tenshi/config/ConfigCommand.ts.
*/
import '../aliases';
import { runConfigCommand } from '@TenshiJS/config/ConfigCommand';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';

const args = process.argv.slice(2);

// The modules read the configuration when they load: they must read the one that is being checked
const environment = args.find(arg => arg.startsWith('--env='))?.slice('--env='.length) ?? process.env.npm_config_env;
if (environment) process.env.TENSHI_ENV = environment;

try {
    loadAppModules();
} catch {
    // The file is missing or wrong: the check below says so, and the modules are not checked
    moduleRegistry.clear();
}
const code = runConfigCommand(args.filter(arg => arg !== '--online'), process.env, line => console.log(line));
if (!args.includes('--online') || code !== 0) process.exit(code);

(async () => {
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    const { onlinePaymentProblems } = await import('@TenshiJS/payments/PaymentDoctor');
    const { default: ConfigManager } = await import('@TenshiJS/config/ConfigManager');
    const dataSource = await connectForMaintenance(applicationEntities(ConfigManager.getInstance().getConfig()));
    try {
        const prices = await dataSource.query('SELECT id, trial_days, per_seat, provider_price_ids, status FROM plan_prices');
        const online = await onlinePaymentProblems(prices);
        online.notes.forEach(note => console.log(`  note     ${note}`));
        online.problems.forEach(problem => console.log(`  PROBLEM  ${problem}`));
        console.log(online.problems.length === 0 ? 'OK (online): no problems.' : `FAILED (online): ${online.problems.length} problem(s).`);
        process.exit(online.problems.length === 0 ? 0 : 1);
    } finally {
        await dataSource.destroy().catch(() => undefined);
    }
})().catch(error => {
    console.error(`The online check failed: ${error instanceof Error ? error.message : 'error'}`);
    process.exit(1);
});
/*
    npm run config:check -- --env=staging   (node build/tenshi/cli/config.js check --env=staging)

    check   reads the configuration of an environment the way the server does and says what would stop it or is
            missing. For CI/CD: it exits with 1 when something fails. It never prints a value, only names.

      --env=<name>     the environment (tenshi-config.<name>.json); without it, TENSHI_ENV or the default file
      --production     apply the production start guard (the default for --env=prod and for NODE_ENV=production)
      --strict         warnings fail the check too
      --json           print the result as JSON (names only)

    It does not open the database. The logic is in tenshi/config/ConfigCommand.ts.
*/
import '../aliases';
import { runConfigCommand } from '@TenshiJS/config/ConfigCommand';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';

const args = process.argv.slice(2);

// The modules read the configuration when they load: they must read the one that is being checked
const environment = args.find(arg => arg.startsWith('--env='));
if (environment) process.env.TENSHI_ENV = environment.slice('--env='.length);

try {
    loadAppModules();
} catch {
    // The file is missing or wrong: the check below says so, and the modules are not checked
    moduleRegistry.clear();
}
process.exit(runConfigCommand(args, process.env, line => console.log(line)));
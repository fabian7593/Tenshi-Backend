import { checkConfig, checkPasses, formatCheckResult } from "tenshi/config/ConfigCheck";

/*
    The command npm run tenshi config check (tenshi/cli/config.ts runs it): the options, the lines it prints and the exit code.
    It is here, and not in the entry file, so a test can run it. The modules of the application must be loaded before it runs
    (the check reads their dependencies).
*/

/** What the command prints for a wrong call. */
const USAGE = 'Usage: npm run tenshi config check -- [--env=<name>] [--production] [--strict] [--json] [--online]';

/** The value of --name=value in [args] (npm also hands them over as npm_config_<name>), or null. */
function option(args: string[], name: string, env: NodeJS.ProcessEnv): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    if (found) return found.slice(prefix.length);
    const fromNpm = env[`npm_config_${name}`];
    return fromNpm !== undefined && fromNpm !== '' && fromNpm !== 'true' ? fromNpm : null;
}

/** Whether the flag [name] is in [args] (or npm kept it for itself). */
function flag(args: string[], name: string, env: NodeJS.ProcessEnv): boolean {
    return args.includes(`--${name}`) || env[`npm_config_${name}`] === 'true';
}

/** Runs the command; returns the exit code. [log] prints a line. */
export function runConfigCommand(args: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): number {
    const [sub, ...rest] = args;
    if (sub !== 'check') {
        log(USAGE);
        return 1;
    }
    const unknown = rest.filter(arg => !/^--(env=.*|production|strict|json|online)$/.test(arg));
    if (unknown.length > 0) {
        log(`${unknown.length} option(s) are not options of config check. ${USAGE}`);
        return 1;
    }
    const strict = flag(rest, 'strict', env);
    const result = checkConfig({
        environment: option(rest, 'env', env),
        production: flag(rest, 'production', env) ? true : undefined,
        env,
    });
    if (flag(rest, 'json', env)) {
        log(JSON.stringify({ ...result, passed: checkPasses(result, strict) }, null, 2));
    } else {
        formatCheckResult(result, strict).forEach(log);
    }
    return checkPasses(result, strict) ? 0 : 1;
}

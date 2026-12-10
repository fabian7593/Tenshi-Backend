import { checkConfig, checkPasses, formatCheckResult } from "tenshi/config/ConfigCheck";
import { ConfigSetResult, ConfigWriteError, readConfigValues, setConfigValues, shownValue } from "tenshi/config/ConfigWrite";

/*
    The command npm run tenshi config check | set | get (tenshi/cli/config.ts runs it): the options, the lines it prints and the exit code.
    It is here, and not in the entry file, so a test can run it. The modules of the application must be loaded before it runs
    (the check reads their dependencies).
*/

/** What the command prints for a wrong call. */
const USAGE = {
    check: 'Usage: npm run tenshi config check -- [--env=<name>] [--production] [--strict] [--json] [--online]',
    set: 'Usage: npm run tenshi config set -- [--env=<name>] KEY=value [KEY=value...] [--dry-run]   (KEY with dots: TENANCY.SEATS=false; a list: a,b,c)',
    get: 'Usage: npm run tenshi config get -- [--env=<name>] KEY [KEY...]   (a key or a whole group: TENANCY.SEATS, TENANCY)',
} as const;

/** How npm names an option it kept for itself: --dry-run is npm_config_dry_run. */
const npmName = (name: string): string => `npm_config_${name.replace(/-/g, '_')}`;

/** The value of --name=value in [args] (npm also hands them over as npm_config_<name>), or null. */
function option(args: string[], name: string, env: NodeJS.ProcessEnv): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    if (found) return found.slice(prefix.length);
    const fromNpm = env[npmName(name)];
    return fromNpm !== undefined && fromNpm !== '' && fromNpm !== 'true' ? fromNpm : null;
}

/** Whether the flag [name] is in [args] (or npm kept it for itself, when the "--" was forgotten). */
function flag(args: string[], name: string, env: NodeJS.ProcessEnv): boolean {
    return args.includes(`--${name}`) || env[npmName(name)] === 'true';
}

/** Runs the command; returns the exit code. [log] prints a line. */
export function runConfigCommand(args: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): number {
    const [sub, ...rest] = args;
    switch (sub) {
        case 'check': return runCheck(rest, env, log);
        case 'set': return refusable(log, () => runSet(rest, env, log));
        case 'get': return refusable(log, () => runGet(rest, env, log));
        default:
            Object.values(USAGE).forEach(line => log(line));
            return 1;
    }
}

function runCheck(rest: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): number {
    const unknown = rest.filter(arg => !/^--(env=.*|production|strict|json|online)$/.test(arg));
    if (unknown.length > 0) {
        log(`${unknown.length} option(s) are not options of config check. ${USAGE.check}`);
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

/** Runs [work]; a refusal prints its reasons and exits with 1. */
function refusable(log: (line: string) => void, work: () => number): number {
    try {
        return work();
    } catch (error) {
        if (!(error instanceof ConfigWriteError)) throw error;
        error.problems.forEach(problem => log(`  REFUSED  ${problem}`));
        log('Nothing was written.');
        return 1;
    }
}

function runSet(rest: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): number {
    const assignments = rest.filter(arg => !arg.startsWith('--'));
    if (assignments.length === 0 || rest.some(arg => arg.startsWith('--') && !/^--(env=.*|dry-run)$/.test(arg))) {
        log(USAGE.set);
        return 1;
    }
    const dryRun = flag(rest, 'dry-run', env);
    formatSetResult(setConfigValues({ environment: option(rest, 'env', env), env, assignments, dryRun }), dryRun).forEach(log);
    return 0;
}

/** The lines of config set: before -> after, what to know, and what was written. */
export function formatSetResult(result: ConfigSetResult, dryRun: boolean): string[] {
    const lines = [`Tenshi config set: ${result.file}`];
    result.changes.forEach(change =>
        lines.push(`  ${change.key}: ${shownValue(change.before)}${change.beforeIsDefault ? ' (default)' : ''} -> ${shownValue(change.after)}`));
    result.unchanged.forEach(key => lines.push(`  ${key}: it has that value already`));
    result.warnings.forEach(warning => lines.push(`  warning  ${warning}`));
    const restart = result.changes.filter(change => change.restart).map(change => change.key);
    if (restart.length > 0) lines.push(`  note     the server reads ${restart.join(', ')} when it starts: restart it`);
    if (result.changes.some(change => change.key.startsWith('MODULES.') && change.after === true)) {
        lines.push('  note     a module that is turned on needs its tables: npm run setup, then restart');
    }
    if (result.changes.some(change => change.key === 'TENANCY.MODE')) {
        lines.push('  note     a database that has accounts already is moved first: npm run tenancy:to-multi (or tenancy:to-single)');
    }
    if (result.written) lines.push(`Written. The old file is ${result.backup}.`);
    else lines.push(dryRun ? 'Dry run: nothing was written.' : 'Nothing to write.');
    return lines;
}

function runGet(rest: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): number {
    const keys = rest.filter(arg => !arg.startsWith('--'));
    if (keys.length === 0 || rest.some(arg => arg.startsWith('--') && !arg.startsWith('--env='))) {
        log(USAGE.get);
        return 1;
    }
    readConfigValues({ environment: option(rest, 'env', env), env, keys }).forEach(item =>
        log(`${item.key} = ${shownValue(item.value)}${item.isDefault ? ' (default)' : ''}${item.variable !== null ? ` (the variable ${item.variable} wins over the file)` : ''}`));
    return 0;
}

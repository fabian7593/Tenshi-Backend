import fs from 'fs';
import path from 'path';
import { CliIO, COMMANDS, HELP, run } from '../../automation/Tenshi';

/*
    The commands that run a script of package.json with the options after them: `config check | set | get`, `plans apply | export` and
    `map`. And `module enable` edits the file of the environment that TENSHI_ENV names.
*/

const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));

function cli(npmRunCode: number = 0) {
    const calls: string[] = [];
    const out: string[] = [];
    const io: CliIO = {
        root: '.', log: line => out.push(line), env: {} as NodeJS.ProcessEnv, catalog: async () => [], configFile: () => 'tenshi-config.json',
        prompter: () => null, npmRun: (_root, script, args) => { calls.push(`${script} ${args.join(' ')}`.trim()); return npmRunCode; },
        setup: () => 0, contract: () => true, tests: () => true,
    };
    return { io, calls, out };
}

describe('npm run tenshi config, plans and map', () => {
    it('run their scripts with the options after them', async () => {
        const { io, calls } = cli();
        expect(await run(['config', 'check', '--env=staging', '--strict'], io)).toBe(0);
        expect(await run(['config', 'check'], io)).toBe(0);
        expect(await run(['map'], io)).toBe(0);
        expect(await run(['map', '--check'], io)).toBe(0);
        expect(await run(['config', 'set', '--env=prod', 'TENANCY.SEATS=true', '--dry-run'], io)).toBe(0);
        expect(await run(['config', 'get', 'TENANCY.MODE'], io)).toBe(0);
        expect(await run(['plans', 'apply', '--file=plans.json', '--dry-run'], io)).toBe(0);
        expect(await run(['plans', 'export'], io)).toBe(0);
        expect(calls).toEqual(['config:check --env=staging --strict', 'config:check', 'map', 'map --check', 'config:set --env=prod TENANCY.SEATS=true --dry-run',
                               'config:get TENANCY.MODE', 'plans:apply --file=plans.json --dry-run', 'plans:export']);
        for (const call of calls) expect(packageJson.scripts[call.split(' ')[0]]).toBeDefined();
        for (const script of ['plans:apply', 'plans:export']) expect(packageJson.scripts[`${script}:prod`]).toContain('build/tenshi/cli/plans.js');
        expect(packageJson.scripts['config:check:prod']).toContain('build/tenshi/cli/config.js');
        expect(packageJson.scripts['test:modules']).toContain('automation/TestModules.ts');
    });

    it('pass the exit code of the script (a failed check fails the pipeline) and refuse a subcommand it does not have', async () => {
        const { io, out } = cli(1);
        expect(await run(['config', 'check', '--env=prod'], io)).toBe(1);
        expect(await run(['config', 'show'], io)).toBe(1);
        expect(out[0]).toBe('Usage: npm run tenshi config check | set | get');
        expect(await run(['config'], io)).toBe(1);
        expect(await run(['plans', 'delete'], io)).toBe(1);
        expect(out).toContain('Usage: npm run tenshi plans apply | export');
    });

    it('are in the help', () => {
        expect(COMMANDS.some(command => command.usage.startsWith('config check') && /never values/.test(command.text))).toBe(true);
        expect(COMMANDS.some(command => command.usage.startsWith('map') && command.text.includes('.tenshi/map.md'))).toBe(true);
        expect(HELP).toContain('map [--check]');
    });
});

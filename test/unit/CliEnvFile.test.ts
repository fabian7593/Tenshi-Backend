import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { loadNamedEnvFile, loadEnvironment } from '../../tenshi/config/EnvFile';

/*
    2.1m, point 5: every command reads the environment file the way the server does. TENSHI_ENV_FILE names a KEY=VALUE file whose
    TENSHI_* variables (and the short DB_* of the file of the tests) are set before the configuration is applied; a variable that is
    already set wins. A command is run for real (a child process) against a file that points to a port nobody listens on: the error it
    prints names that port, so it can only have come from the file. No database is touched.
*/

const ROOT = path.resolve(__dirname, '../..');
const PROBE_PORT = '2';

function writeProbeFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-envfile-'));
    const file = path.join(dir, 'probe.env');
    fs.writeFileSync(file, ['# a probe: a database nobody listens on', 'TENSHI_DB_HOST=127.0.0.1', `TENSHI_DB_PORT=${PROBE_PORT}`, 'TENSHI_DB_NAME=cli_env_probe', ''].join('\n'));
    return file;
}

/** Runs tenshi/cli/<script> (or a file of automation) with the probe file and answers what it printed. */
function runCommand(script: string, args: string[], file: string): Promise<{ code: number; output: string }> {
    // The variables of the test run (TENSHI_DB_* of the unit level...) must not hide what the file says
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env)) {
        if (!name.startsWith('TENSHI')) env[name] = value;
    }
    env.NODE_ENV = 'development';
    env.TENSHI_ENV_FILE = file;
    return new Promise(resolve => {
        execFile(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', script, ...args],
            { cwd: ROOT, env, timeout: 150_000 }, (error, stdout, stderr) => {
                resolve({ code: error ? Number((error as any).code ?? 1) : 0, output: `${stdout}\n${stderr}` });
            });
    });
}

describe('TENSHI_ENV_FILE: the loader', () => {
    const named = (content: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-envfile-'));
        const file = path.join(dir, 'x.env');
        fs.writeFileSync(file, content);
        return { dir, file };
    };

    it('sets the TENSHI_* variables and the short DB_* names of the file of the tests; what is already set wins', () => {
        const { file } = named('TENSHI_JWT_MAIN_SECRET=a\nDB_HOST=h\nDB_PORT=3310\nDB_NAME=n\nDB_NAME_E2E=e\nOTHER=1\nTENSHI_DB_USER=u\nDB_USER=ignored\n');
        const env: NodeJS.ProcessEnv = { TENSHI_ENV_FILE: file, TENSHI_DB_PORT: '1' };
        const applied = loadNamedEnvFile(env);
        expect(applied.sort()).toEqual(['TENSHI_DB_HOST', 'TENSHI_DB_NAME', 'TENSHI_DB_USER', 'TENSHI_JWT_MAIN_SECRET']);
        expect(env).toEqual(expect.objectContaining({ TENSHI_DB_HOST: 'h', TENSHI_DB_NAME: 'n', TENSHI_DB_USER: 'u', TENSHI_DB_PORT: '1' }));
        // Neither the e2e name nor a variable that is not Tenshi's reaches the environment
        expect(env.DB_NAME_E2E).toBeUndefined();
        expect(env.OTHER).toBeUndefined();
    });

    it('does nothing without the variable, and stops when it names a file that is not there', () => {
        expect(loadNamedEnvFile({})).toEqual([]);
        expect(loadNamedEnvFile({ TENSHI_ENV_FILE: '  ' })).toEqual([]);
        expect(() => loadNamedEnvFile({ TENSHI_ENV_FILE: path.join(os.tmpdir(), 'tenshi-nothing-here.env') })).toThrow('TENSHI_ENV_FILE points to a file that does not exist');
    });

    it('reads the named file before the .env of the project (the first one wins)', () => {
        const project = named('TENSHI_DB_NAME=from-dotenv\nTENSHI_DB_USER=dotenv-user\n');
        fs.renameSync(project.file, path.join(project.dir, '.env'));
        const other = named('TENSHI_DB_NAME=from-named\n');
        const env: NodeJS.ProcessEnv = { TENSHI_ENV_FILE: other.file };
        loadEnvironment(project.dir, env);
        expect(env.TENSHI_DB_NAME).toBe('from-named');
        expect(env.TENSHI_DB_USER).toBe('dotenv-user');
    });
});

describe('TENSHI_ENV_FILE: every command reads it', () => {
    const commands: Array<{ name: string; script: string; args: string[] }> = [
        { name: 'setup', script: 'tenshi/cli/setup.ts', args: ['--yes'] },
        { name: 'migration:status', script: 'tenshi/cli/migrate.ts', args: ['status'] },
        { name: 'tenancy:status', script: 'tenshi/cli/tenancy.ts', args: ['status'] },
        { name: 'tenancy:repair-roles', script: 'tenshi/cli/tenancy.ts', args: ['repair-roles'] },
        { name: 'rag:rebuild-fulltext', script: 'tenshi/cli/rag.ts', args: ['rebuild-fulltext'] },
        { name: 'doctor', script: 'tenshi/cli/doctor.ts', args: [] },
        { name: 'module:status', script: 'tenshi/cli/modules.ts', args: ['status'] },
    ];

    it.each(commands)('$name connects to what the file says', async ({ script, args }) => {
        const result = await runCommand(script, args, writeProbeFile());
        expect(result.output).toContain(`127.0.0.1:${PROBE_PORT}`);
        expect(result.code).not.toBe(0);
    }, 160_000);

    it('config check reads it and says how many values came from variables (the 3 of the file; never their values)', async () => {
        const result = await runCommand('tenshi/cli/config.ts', ['check'], writeProbeFile());
        expect(result.output).toContain('3 value(s) come from environment variables');
        expect(result.output).not.toContain('cli_env_probe');
    }, 160_000);

    it('test:sandbox reads it when TENSHI_SANDBOX_ENV_FILE is not set (it looks for the keys of the provider in it)', async () => {
        const result = await runCommand('automation/Sandbox.ts', ['--provider=stripe'], writeProbeFile());
        expect(result.output).toContain('The file has no value for: TENSHI_PAYMENTS_STRIPE_SECRET_KEY');
        expect(result.code).not.toBe(0);
    }, 160_000);

    it('a file that does not exist stops the command instead of using the database of the configuration file', async () => {
        const result = await runCommand('tenshi/cli/doctor.ts', [], path.join(os.tmpdir(), 'tenshi-nothing-here.env'));
        expect(result.output).toContain('TENSHI_ENV_FILE points to a file that does not exist');
        expect(result.code).not.toBe(0);
    }, 160_000);
});

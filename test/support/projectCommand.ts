import { execFile } from 'child_process';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');

/** What a command printed and how it ended. */
export interface CommandResult {
    code: number;
    output: string;
}

/**
 * Runs a TypeScript command of the project ("automation/Contract.ts") the way a person does from its folder: with the configuration of
 * the project and its .env, and with none of the variables of the tests. [extra] adds variables.
 */
export function runProjectCommand(script: string, args: string[] = [], extra: Record<string, string> = {}): Promise<CommandResult> {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env)) {
        if (!name.startsWith('TENSHI')) env[name] = value;
    }
    Object.assign(env, { NODE_ENV: 'development' }, extra);
    return new Promise(resolve => {
        execFile(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', script, ...args],
            { cwd: ROOT, env, timeout: 150_000 }, (error, stdout, stderr) => {
                resolve({ code: error ? Number((error as any).code ?? 1) : 0, output: `${stdout}\n${stderr}` });
            });
    });
}

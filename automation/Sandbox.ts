import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

/*
    npm run test:sandbox -- --provider=stripe|paypal|tilopay

    The tests of test/sandbox against the REAL test environment of one payment provider. Off by default: nothing else runs them
    (npm test does not include them). The provider is the flag --provider=<name> or, when PowerShell eats the flag (npm.ps1 takes the
    "--"), the variable TENSHI_SANDBOX_PROVIDER. The keys are the usual TENSHI_PAYMENTS_<NAME>_<KEY>, loaded from the file in
    TENSHI_SANDBOX_ENV_FILE (outside the repository); they are never read from the command line and never printed.
*/

const PROVIDERS = ['stripe', 'paypal', 'tilopay'];
const REQUIRED: Record<string, string[]> = {
    stripe: ['SECRET_KEY', 'WEBHOOK_SECRET'],
    paypal: ['CLIENT_ID', 'CLIENT_SECRET', 'WEBHOOK_ID'],
    tilopay: ['API_USER', 'API_PASSWORD', 'API_KEY'],
};

/** The names (never the values) of the variables a file sets. */
function namesInFile(file: string): Set<string> {
    const names = new Set<string>();
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\S/);
        if (match) names.add(match[1]);
    }
    return names;
}

function main(): number {
    const flag = process.argv.find(argument => argument.startsWith('--provider='));
    const name = (flag ? flag.slice('--provider='.length) : String(process.env.TENSHI_SANDBOX_PROVIDER ?? '')).trim().toLowerCase();
    if (!PROVIDERS.includes(name)) {
        console.error(`Choose the provider: npm run test:sandbox -- --provider=${PROVIDERS.join('|')}\n`
            + 'In PowerShell with npm.ps1 the flag is lost: use npm.cmd run test:sandbox -- --provider=stripe, or set TENSHI_SANDBOX_PROVIDER.');
        return 1;
    }
    // The file of the test keys: TENSHI_SANDBOX_ENV_FILE, or TENSHI_ENV_FILE (the file every command of Tenshi reads) when it is not set
    const file = process.env.TENSHI_SANDBOX_ENV_FILE || process.env.TENSHI_ENV_FILE;
    if (!file || !fs.existsSync(file)) {
        console.error('Set TENSHI_SANDBOX_ENV_FILE (or TENSHI_ENV_FILE) to the file with the test keys (KEY=VALUE lines, outside the repository).');
        return 1;
    }
    const present = namesInFile(file);
    const missing = REQUIRED[name].map(key => `TENSHI_PAYMENTS_${name.toUpperCase()}_${key}`)
        .filter(variable => !present.has(variable) && !process.env[variable]);
    if (missing.length > 0) {
        console.error(`The file has no value for: ${missing.join(', ')}`);
        return 1;
    }
    const jest = path.resolve(__dirname, '..', 'node_modules', 'jest', 'bin', 'jest.js');
    const result = spawnSync(process.execPath, [jest, '--selectProjects', 'sandbox', '--runInBand', '--coverage=false', '--testTimeout=1200000'], {
        stdio: 'inherit', cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, TENSHI_SANDBOX: '1', TENSHI_SANDBOX_PROVIDER: name, TENSHI_SANDBOX_ENV_FILE: file },
    });
    return result.status ?? 1;
}

process.exit(main());

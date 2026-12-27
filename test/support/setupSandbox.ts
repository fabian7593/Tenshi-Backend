import fs from 'fs';
import { parseEnvFile, prepareTestEnv } from './testEnv';

/*
    Setup of the sandbox tests (test/sandbox, `npm run test:sandbox`): the provider tests that talk to the REAL sandbox of each payment
    provider. No database: it is the unit level plus the keys.

    The keys are the usual ones, TENSHI_PAYMENTS_<NAME>_<KEY> (TENSHI_PAYMENTS_STRIPE_SECRET_KEY...), and the extra values of the test
    (TENSHI_SANDBOX_*), read from the file in TENSHI_SANDBOX_ENV_FILE (KEY=VALUE lines, kept OUTSIDE the repository). A variable that is
    already set in the environment wins over the file. Nothing is ever printed.
*/

prepareTestEnv('unit', { sandbox: true });

const file = process.env.TENSHI_SANDBOX_ENV_FILE;
if (typeof file === 'string' && file.trim() !== '' && fs.existsSync(file)) {
    for (const [name, value] of Object.entries(parseEnvFile(fs.readFileSync(file, 'utf8')))) {
        if (process.env[name] === undefined && /^(TENSHI_PAYMENTS_|TENSHI_SANDBOX_)/.test(name)) process.env[name] = value;
    }
}

import fs from 'fs';
import os from 'os';
import path from 'path';
import { PlanFileError, applyPlanFile, parsePlansCommand, readPlanFile } from '@TenshiJS/billing/PlanFile';
import { COMMANDS } from '../../automation/Tenshi';

/*
    The file of npm run tenshi plans (tenshi/billing/PlanFile.ts) before the database: the options of the command (also the ones npm keeps
    for itself), a file that is not there or is not JSON, a secret inside, and a section nobody reads. What it writes is in
    test/e2e/PlanFile.e2e.test.ts.
*/

let dir: string;
const write = (content: unknown): string => {
    const file = path.join(dir, 'plans.json');
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
};

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-planfile-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the command plans', () => {
    const call = (args: string[], env: Record<string, string> = {}) => parsePlansCommand(args, env as NodeJS.ProcessEnv);

    it('takes apply and export with their options', () => {
        expect(call(['apply', '--file=a.json', '--dry-run'])).toEqual({ name: 'apply', file: 'a.json', dryRun: true });
        expect(call(['apply', '--file=a.json'])).toEqual({ name: 'apply', file: 'a.json', dryRun: false });
        expect(call(['export'])).toEqual({ name: 'export', file: null, force: false });
        expect(call(['export', '--file=a.json', '--force'])).toEqual({ name: 'export', file: 'a.json', force: true });
    });

    it('an option that npm kept for itself counts: a dry run never writes because the "--" was forgotten', () => {
        expect(call(['apply'], { npm_config_file: 'a.json', npm_config_dry_run: 'true' })).toEqual({ name: 'apply', file: 'a.json', dryRun: true });
        expect(call(['export'], { npm_config_force: 'true' })).toEqual({ name: 'export', file: null, force: true });
    });

    it('a wrong call is not guessed', () => {
        for (const args of [[], ['apply'], ['delete', '--file=a.json'], ['apply', '--file=a.json', '--dryrun'], ['apply', 'a.json']]) expect(call(args)).toBeNull();
    });

    it('is in the help of npm run tenshi', () => {
        expect(COMMANDS.map(command => command.usage).filter(usage => usage.startsWith('plans '))).toHaveLength(2);
    });
});

describe('the file', () => {
    it('says what is wrong with a file that cannot be read, and how to make one', () => {
        expect(() => readPlanFile(path.join(dir, 'nothing.json'))).toThrow('npm run tenshi plans -- export --file=nothing.json');
        expect(() => readPlanFile(write('{ "plans": ['))).toThrow('is not valid JSON');
        expect(() => readPlanFile(write([]))).toThrow('must hold one JSON object');
        expect(readPlanFile(write('﻿{ "plans": [] }'))).toEqual({ plans: [] });
    });

    it('never holds a secret, by the name of its key or by its value, and the value is not repeated', () => {
        const secret = 'made-up-secret-for-tests';
        for (const file of [{ STRIPE_SECRET_KEY: secret }, { plans: [{ code: 'pro', api_key: secret }] }, { plans: [{ code: 'pro', description: `sk_test_${secret}` }] }]) {
            const read = () => readPlanFile(write(file));
            expect(read).toThrow('looks like a secret');
            expect(read).not.toThrow(secret);
        }
        // A limit named after the tokens of the AI is a number, not a secret
        expect(readPlanFile(write({ plans: [{ code: 'pro', limits: { ai_tokens_per_month: 1000 } }] }))).toEqual({ plans: [{ code: 'pro', limits: { ai_tokens_per_month: 1000 } }] });
    });

    it('refuses a section nobody reads and one of a module that is off; what starts with _ is a note', async () => {
        const part = { sections: ['plans'], review: jest.fn(), export: jest.fn() };
        const problems = await applyPlanFile({ _about: 'a note', planes: [], credit_packs: [], plans: [] }, [part]).catch(error => error as PlanFileError);
        expect((problems as PlanFileError).problems).toEqual([
            '"planes" is not a section of the file (plans, coupons, credit_packs, credit_actions)',
            'credit_packs needs the module credits: npm run tenshi module enable credits, then npm run setup',
        ]);
        expect(part.review).not.toHaveBeenCalled();
    });

    it('the example of the repository has no secret and only known sections', () => {
        const example = readPlanFile(path.resolve(__dirname, '../../automation/specs/plans.example.json'));
        expect(Object.keys(example).filter(key => !key.startsWith('_'))).toEqual(['plans', 'coupons']);
    });
});

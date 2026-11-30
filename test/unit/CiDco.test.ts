import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

/*
    The DCO check of the CI (.github/scripts/check-dco.js): a commit of a pull request needs "Signed-off-by: Name <email>". It
    runs against a real git repository in a temporary folder, with made-up names (example.com).
*/

// eslint-disable-next-line @typescript-eslint/no-require-imports
const dco = require('../../.github/scripts/check-dco.js') as {
    SIGN_OFF: RegExp;
    findUnsigned: (commits: Array<{ sha: string; subject: string; body: string; parents: string[]; author: string }>) => Array<{ subject: string }>;
    readCommits: (base: string, head: string) => Array<{ sha: string; subject: string; body: string; parents: string[]; author: string }>;
};

describe('the sign-off line', () => {
    it('is "Signed-off-by: Name <address>" in the message', () => {
        expect(dco.SIGN_OFF.test('Fix a bug\n\nSigned-off-by: Ana Example <ana@example.com>\n')).toBe(true);
        expect(dco.SIGN_OFF.test('Fix a bug\n\nbody\n\nSigned-off-by: A <a@example.com>')).toBe(true);
        expect(dco.SIGN_OFF.test('Fix a bug\n')).toBe(false);
        expect(dco.SIGN_OFF.test('Signed-off-by: nobody')).toBe(false);
        expect(dco.SIGN_OFF.test('Signed-off-by: Ana <not an address>')).toBe(false);
        expect(dco.SIGN_OFF.test('signed-off-by: Ana <ana@example.com>')).toBe(false);
    });

    it('findUnsigned leaves out the merge commits and the bots', () => {
        const commit = (subject: string, body: string, extra: Record<string, unknown> = {}) => ({ sha: subject, subject, body, parents: ['p'], author: 'Ana', ...extra });
        const unsigned = dco.findUnsigned([
            commit('signed', 'Signed-off-by: Ana <ana@example.com>'),
            commit('not signed', 'just text'),
            commit('a merge', '', { parents: ['a', 'b'] }),
            commit('a bot', '', { author: 'dependabot[bot]' }),
        ]);
        expect(unsigned.map(item => item.subject)).toEqual(['not signed']);
    });
});

describe('the commits of a range, read with git', () => {
    let repo: string;
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Ana Example', '-c', 'user.email=ana@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (file: string, message: string, ...flags: string[]) => {
        fs.writeFileSync(path.join(repo, file), message);
        git('add', file);
        git('commit', '-q', ...flags, '-m', message);
        return git('rev-parse', 'HEAD');
    };

    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-dco-'));
        git('init', '-q', '-b', 'main');
    });
    afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

    it('finds the ones without a sign-off, and git commit -s fixes it', () => {
        const base = commit('a.txt', 'first');
        commit('b.txt', 'signed one', '-s');
        const unsignedSha = commit('c.txt', 'unsigned one');
        const head = commit('d.txt', 'signed too', '-s');
        const cwd = process.cwd();
        process.chdir(repo);
        try {
            const commits = dco.readCommits(base, head);
            expect(commits.map(item => item.subject)).toEqual(['signed too', 'unsigned one', 'signed one']);
            const unsigned = dco.findUnsigned(commits);
            expect(unsigned.map(item => item.subject)).toEqual(['unsigned one']);
            expect(unsigned[0]).toMatchObject({ sha: unsignedSha, parents: [expect.any(String)] });
            expect(commits[0].body).toContain('Signed-off-by: Ana Example <ana@example.com>');
        } finally {
            process.chdir(cwd);
        }
    });
});

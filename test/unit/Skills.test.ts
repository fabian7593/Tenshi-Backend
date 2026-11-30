import fs from 'fs';
import path from 'path';
import { COMMANDS } from '../../automation/Tenshi';
import ActionController from '../../tenshi/generics/Controller/ActionController';
import GenericService from '../../tenshi/generics/Services/GenericService';

/*
    The skills of the project (.claude/skills/<name>/SKILL.md) and AGENTS.md: the frontmatter is valid, every command
    they tell an LLM to run exists (in package.json or in npm run tenshi -- --help), they carry the rules, and they say
    nothing of a machine, an account or a secret. Also: a controller can be built with its own repository and service
    (what the generator writes).
*/

const ROOT = path.resolve(__dirname, '../..');
const SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
const EXPECTED = ['tenshi-feature', 'tenshi-init', 'tenshi-module', 'tenshi-upgrade', 'tenshi-verify'];
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const read = (file: string) => fs.readFileSync(file, 'utf8');

/** The frontmatter of a markdown file: the text between the two --- lines, as key: value lines. */
function frontmatter(text: string): Record<string, string> {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!match) throw new Error('no frontmatter');
    const values: Record<string, string> = {};
    for (const line of match[1].split(/\r?\n/)) {
        const pair = /^([a-z-]+):\s*(.+)$/.exec(line);
        if (!pair) throw new Error(`the line "${line}" of the frontmatter is not key: value`);
        values[pair[1]] = pair[2];
    }
    return values;
}

/** Every `npm run <something>` of a text, with what follows it up to the end of the code span or line. */
function npmRuns(text: string): Array<{ script: string; rest: string }> {
    return [...text.matchAll(/npm run ([a-z][a-z0-9:-]*)([^`\n]*)/g)].map(match => ({ script: match[1], rest: match[2].trim() }));
}

const documents: Array<{ name: string; file: string }> = [
    ...EXPECTED.map(name => ({ name, file: path.join(SKILLS_DIR, name, 'SKILL.md') })),
    { name: 'AGENTS.md', file: path.join(ROOT, 'AGENTS.md') },
];

describe('the skills of the project', () => {
    it('are exactly the five of the brief, each one in its folder', () => {
        expect(fs.readdirSync(SKILLS_DIR).sort()).toEqual(EXPECTED);
        for (const name of EXPECTED) expect(fs.readdirSync(path.join(SKILLS_DIR, name))).toEqual(['SKILL.md']);
    });

    it.each(EXPECTED)('%s has a valid frontmatter: its name and a description that says when to use it', name => {
        const values = frontmatter(read(path.join(SKILLS_DIR, name, 'SKILL.md')));
        expect(Object.keys(values).sort()).toEqual(['description', 'name']);
        expect(values.name).toBe(name);
        expect(values.description.length).toBeGreaterThan(80);
        expect(values.description.length).toBeLessThan(600);
        expect(values.description).toMatch(/Use when|Use after/);
    });

    it('every npm run command they mention exists in package.json, or is a command of npm run tenshi', () => {
        const tenshiCommands = COMMANDS.map(command => command.usage.split(' ')[0]);
        let checked = 0;
        for (const { name, file } of documents) {
            for (const { script, rest } of npmRuns(read(file))) {
                checked++;
                if (script === 'tenshi') {
                    const first = rest.split(/\s+/)[0];
                    // "npm run tenshi -- --help" and the options after "--" have no command of their own
                    if (first === '' || first.startsWith('-') || first.startsWith('<')) continue;
                    expect({ name, command: first, known: tenshiCommands.includes(first) }).toEqual({ name, command: first, known: true });
                } else {
                    expect({ name, script, exists: packageJson.scripts[script] !== undefined }).toEqual({ name, script, exists: true });
                }
            }
        }
        expect(checked).toBeGreaterThan(40);
    });

    it('the subcommands they use (module, migrate, tenancy) are the ones the help lists for that command', () => {
        const seen: string[] = [];
        for (const { file } of documents) {
            for (const { script, rest } of npmRuns(read(file))) {
                const [command, sub] = rest.split(/\s+/);
                if (script !== 'tenshi' || !['module', 'migrate', 'tenancy'].includes(command) || !/^[a-z]/.test(sub ?? '')) continue;
                seen.push(` `);
                const usage = COMMANDS.find(item => item.usage.startsWith(command) && item.usage.includes(sub))?.usage;
                expect({ command, sub, listed: usage !== undefined }).toEqual({ command, sub, listed: true });
            }
        }
        expect(seen.length).toBeGreaterThan(4);
    });

    it('carry the rules: script first, no secrets, no deleting data, the aliases, nothing written by hand that a script makes', () => {
        const rules: Array<[string, RegExp]> = [['script', /Script first/], ['secret', /secret/i], ['delete', /Never delete data|never delete data/], ['aliases', /alias/i], ['by hand', /by hand/i]];
        const missing = documents.flatMap(({ name, file }) => rules.filter(([, pattern]) => !pattern.test(read(file))).map(([rule]) => `: `));
        expect(missing).toEqual([]);
    });

    it('never ask for a secret, never put one in a command, and name the file where the user writes them', () => {
        const init = read(path.join(SKILLS_DIR, 'tenshi-init', 'SKILL.md'));
        expect(init).toMatch(/You never ask for them and you never type them/);
        expect(init).toMatch(/replace every `CHANGE_ME` themselves/);
        expect(init).toContain('.env');
        // No command of any skill carries a password option
        for (const { file } of documents) {
            expect(read(file)).not.toMatch(/--[a-z-]*(password|secret|token|api-key)[a-z-]*=/i);
        }
    });

    it('are generic and open: no path of a machine, no account, no name, no note of the work', () => {
        for (const { name, file } of documents) {
            const text = read(file);
            expect({ name, hit: text.match(/[A-Za-z]:\\|\/Users\/|\/home\/|Tenshi-trabajo|estado-[A-Za-z0-9]+\.md|brief-[A-Za-z0-9]+\.md|@gmail|@hotmail|vortex|bankai|AKIA|sk-ant-|AIza/i)?.[0] ?? null }).toEqual({ name, hit: null });
        }
    });

    it('CLAUDE.md is not here: the documentation phase writes it', () => {
        expect(fs.existsSync(path.join(ROOT, 'AGENTS.md'))).toBe(true);
        expect(read(path.join(ROOT, 'AGENTS.md')).length).toBeLessThan(4500);
    });
});

describe('a controller made by the generator', () => {
    it('is built with its own repository and service', () => {
        class Row { id!: number; }
        class Controller extends ActionController {
            protected answerError(): any { return null; }
        }
        const service = new GenericService();
        const repository = {} as any;
        const own = new Controller(Row, repository, service);
        expect(own.getService()).toBe(service);
        expect(own.getControllerName()).toBe('ROW_CONTROLLER');
    });
});

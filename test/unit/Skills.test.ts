import fs from 'fs';
import path from 'path';
import { COMMANDS } from '../../automation/Tenshi';
import ActionController from '../../tenshi/generics/Controller/ActionController';
import GenericService from '../../tenshi/generics/Services/GenericService';
import { readConfigValues } from '../../tenshi/config/ConfigWrite';

/*
    The skills of the project (.claude/skills/<name>/SKILL.md) and AGENTS.md: the frontmatter is valid, every command
    they tell an LLM to run exists (in package.json or in npm run tenshi -- --help), they carry the rules, and they say
    nothing of a machine, an account or a secret. The ones that set the configuration name keys that exist, preview before they
    write and end in tenshi-verify. Also: a controller can be built with its own repository and service
    (what the generator writes).
*/

const ROOT = path.resolve(__dirname, '../..');
const SKILLS_DIR = path.join(ROOT, '.claude', 'skills');
/** The ones that interview and write the configuration or the plans; tenshi-init calls them in this order. */
const SETUP_SKILLS = ['tenshi-saas-shape', 'tenshi-billing-setup', 'tenshi-payments-setup', 'tenshi-ai-setup', 'tenshi-languages'];
/** The entry door: it asks what they want to sell, recommends one configuration and calls the others. */
const ADVISOR_SKILL = 'tenshi-advisor';
/** The one that works before there is a project: it downloads the backend and, if they want it, the web. */
const NEW_SKILL = 'tenshi-new';
const EXPECTED = [ADVISOR_SKILL, NEW_SKILL, 'tenshi-feature', 'tenshi-init', 'tenshi-module', 'tenshi-upgrade', 'tenshi-verify', ...SETUP_SKILLS].sort();
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// The same text whatever the line endings of the checkout (a Windows clone has CRLF): the limits count characters of the text
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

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

describe('the plugin of Claude Code', () => {
    const json = (...file: string[]) => JSON.parse(read(path.join(ROOT, ...file)));

    it('has the version of the framework: a project that has it installed gets the new skills with a new version', () => {
        expect(json('.claude', '.claude-plugin', 'plugin.json')).toMatchObject({ name: 'tenshi', version: packageJson.version, license: packageJson.license });
    });

    it('the marketplace offers the backend from this repository and the web from the same version of its own', () => {
        const { name, plugins } = json('.claude-plugin', 'marketplace.json');
        expect(name).toBe('tenshi');
        expect(plugins.map((plugin: { name: string }) => plugin.name)).toEqual(['tenshi', 'tenshi-frontend']);
        expect(plugins[0].source).toBe('./.claude');
        expect(plugins[1].source).toMatchObject({ source: 'git-subdir', path: '.claude', ref: `v${packageJson.version}` });
    });
});

describe('the skills of the project', () => {
    it('are exactly these, each one in its folder', () => {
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
                } else if (!(name === NEW_SKILL && script === 'tf')) { // `npm run tf` is the command of the web, which tenshi-new installs too
                    expect({ name, script, exists: packageJson.scripts[script] !== undefined }).toEqual({ name, script, exists: true });
                }
            }
        }
        expect(checked).toBeGreaterThan(40);
    });

    it('the subcommands they use (module, migrate, tenancy, config, plans) are the ones the help lists for that command', () => {
        const seen: string[] = [];
        for (const { file } of documents) {
            for (const { script, rest } of npmRuns(read(file))) {
                const [command, sub] = rest.split(/\s+/);
                if (script !== 'tenshi' || !['module', 'migrate', 'tenancy', 'config', 'plans'].includes(command) || !/^[a-z]/.test(sub ?? '')) continue;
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
            expect({ name, hit: text.match(/[A-Za-z]:\\|\/Users\/|\/home\/|Tenshi-trabajo|estado-[A-Za-z0-9]+\.md|brief-[A-Za-z0-9]+\.md|@gmail|@hotmail|AKIA|sk-ant-|AIza/i)?.[0] ?? null }).toEqual({ name, hit: null });
        }
    });

    it('number their rules and their steps one after another', () => {
        for (const name of EXPECTED) {
            for (const section of read(path.join(SKILLS_DIR, name, 'SKILL.md')).split(/^## /m).slice(1)) {
                const numbers = [...section.matchAll(/^(\S+)\. +\S/gm)].map(match => match[1]);
                const first = Number(numbers[0] ?? 1);
                expect({ name, section: section.split('\n')[0].trim(), numbers }).toEqual({ name, section: section.split('\n')[0].trim(), numbers: numbers.map((_, index) => String(first + index)) });
            }
        }
    });

    it.each(SETUP_SKILLS)('%s asks one question at a time, shows a dry run and waits for a yes, and ends in tenshi-verify', name => {
        const text = read(path.join(SKILLS_DIR, name, 'SKILL.md'));
        for (const piece of [/One question at a time/, /--dry-run/, /ask for a\s+(clear )?yes/i, /skill `tenshi-verify`/, /skills\s+of the web project/]) expect(text).toMatch(piece);
        // The cheaper, the better: they point to the guide, they do not copy it
        expect(text.length).toBeLessThan(6000);
    });

    it('every configuration key the setup skills name exists, and it is one that config set and config get take', () => {
        const keys = new Set<string>();
        for (const name of [ADVISOR_SKILL, ...SETUP_SKILLS]) {
            for (const [span] of read(path.join(SKILLS_DIR, name, 'SKILL.md')).matchAll(/`[^`]+`/g)) {
                [...span.matchAll(/(?<![\w./<])[A-Z][A-Z_]+(?:\.[A-Za-z_-]+)+(?![\w.]*\/)/g)].forEach(match => keys.add(match[0]));
            }
        }
        keys.forEach(key => { if (/\.(md|json|ts|code)$/.test(key)) keys.delete(key); });
        expect(keys.size).toBeGreaterThan(25);
        for (const key of keys) expect(() => readConfigValues({ keys: [key], env: {} as NodeJS.ProcessEnv, searchDirs: [ROOT] })).not.toThrow();
    });

    it('tenshi-advisor points to the guide, calls the skill of each step and stays short', () => {
        const text = read(path.join(SKILLS_DIR, ADVISOR_SKILL, 'SKILL.md'));
        const called = EXPECTED.filter(name => name !== ADVISOR_SKILL && name !== 'tenshi-upgrade');
        expect(called.filter(name => !text.includes(`\`${name}\``))).toEqual([]);
        expect(text).toContain('docs/en/BUILD-AND-SELL.md');
        expect(text.length).toBeLessThan(6000);
    });

    it('tenshi-new and tenshi-init ask whether they want the web too, and always recommend it', () => {
        const start = read(path.join(SKILLS_DIR, NEW_SKILL, 'SKILL.md'));
        expect(start).toMatch(/With the web of Tenshi, or only the backend\?\*\* Always recommend the web/);
        expect(read(path.join(SKILLS_DIR, 'tenshi-init', 'SKILL.md'))).toMatch(/the web of Tenshi, which you always recommend[\s\S]*only the backend/);
        // The published version, the same one for both; never a branch that is being changed
        expect(start.match(/git clone --branch <tag>/g)).toHaveLength(2);
        expect(start.length).toBeLessThan(6000);
    });

    it('tenshi-new asks whether they want a landing page, and leaves its kind and its words to the skill of the web', () => {
        const start = read(path.join(SKILLS_DIR, NEW_SKILL, 'SKILL.md'));
        expect(start).toMatch(/do you want a landing page/);
        expect(start).toContain('`tenshi-frontend-landing`');
        expect(start).toMatch(/never invents customers/);
    });

    it('tenshi-feature asks who changes the values of a field, and tells a day from a moment', () => {
        const text = read(path.join(SKILLS_DIR, 'tenshi-feature', 'SKILL.md'));
        expect(text).toMatch(/who changes the set\?/);
        for (const type of ['options', 'list', 'date', 'datetime']) expect(text).toContain(`\`${type}\``);
    });

    it('tenshi-init calls the setup skills, the shape first', () => {
        const steps = read(path.join(SKILLS_DIR, 'tenshi-init', 'SKILL.md')).split('## Steps')[1];
        const places = SETUP_SKILLS.map(name => steps.lastIndexOf(`\`${name}\``));
        expect(Math.min(...places)).toBeGreaterThan(0);
        expect(places).toEqual([...places].sort((a, b) => a - b));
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

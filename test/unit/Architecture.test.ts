import fs from 'fs';
import path from 'path';
import ts from 'typescript';

/*
    The rule of the two folders:
      - tenshi/ is the framework: everything Tenshi brings to any project (the core, the modules that come
        with it in tenshi/builtin, their entities, migrations, CLIs, seeds, templates and messages);
      - src/ is the application only: its own modules, entities, migrations, prompts and seeds, the
        composition (src/appModules.ts) and the start (src/server.ts).
    The framework never depends on the application.
*/

const ROOT = path.resolve(__dirname, '../..');
const TENSHI = path.join(ROOT, 'tenshi');
const SRC = path.join(ROOT, 'src');

function tsFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return tsFiles(full);
        return entry.name.endsWith('.ts') ? [full] : [];
    });
}

/** Every module specifier of a file: from "x", import("x"), require("x"), jest.mock("x"). */
function specifiersOf(file: string): string[] {
    const text = fs.readFileSync(file, 'utf8');
    const found: string[] = [];
    const pattern = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bjest\.\w+\s*\(\s*)(['"`])([^'"`\n]+)\1/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        found.push(match[2]);
    }
    return found;
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

/** The aliases that point inside src/ (the application). */
const APP_ALIASES = ['@index/', '@modules/', '@entity/', '@data/'];

describe('architecture: tenshi/ is the framework, src/ is the application', () => {
    it('nothing in tenshi/ imports from src/, @modules/*, @index/*, @entity/* or @data/*', () => {
        const offenders: string[] = [];
        for (const file of tsFiles(TENSHI)) {
            for (const spec of specifiersOf(file)) {
                const fromApp = APP_ALIASES.some(alias => spec.startsWith(alias))
                    || /^src\//.test(spec)
                    || (spec.startsWith('.') && path.resolve(path.dirname(file), spec).startsWith(SRC + path.sep));
                if (fromApp) offenders.push(`${rel(file)} imports ${spec}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('the modules that come with Tenshi are in tenshi/builtin, none is in src/modules', () => {
        const builtin = fs.readdirSync(path.join(TENSHI, 'builtin'), { withFileTypes: true })
            .filter(entry => entry.isDirectory()).map(entry => entry.name);
        expect(builtin.length).toBeGreaterThanOrEqual(28);
        const appModules = fs.existsSync(path.join(SRC, 'modules'))
            ? fs.readdirSync(path.join(SRC, 'modules'), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
            : [];
        expect(appModules.filter(name => builtin.includes(name))).toEqual([]);
        // Every built-in module declares itself with defineModule
        const withoutModule = builtin.filter(name => !fs.readdirSync(path.join(TENSHI, 'builtin', name)).some(file => /Module\.ts$/.test(file)));
        expect(withoutModule).toEqual([]);
    });

    it('src/ is a clean skeleton: the start, the composition and the folders of the application', () => {
        const top = fs.readdirSync(SRC, { withFileTypes: true });
        const files = top.filter(entry => entry.isFile()).map(entry => entry.name).sort();
        expect(files).toEqual(['appModules.ts', 'server.ts']);
        const folders = top.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
        expect(folders).toEqual(['data', 'entity', 'migrations', 'modules', 'prompts', 'seeds']);
        // Its data is only the messages of the application (added to the ones of the framework)
        expect(fs.readdirSync(path.join(SRC, 'data', 'json')).sort()).toEqual(['messages.json']);
    });

    it('only the composition and the start of src/ name the built-in modules', () => {
        const offenders = tsFiles(SRC)
            .filter(file => !['src/appModules.ts', 'src/server.ts'].includes(rel(file)))
            .filter(file => specifiersOf(file).some(spec => /(^|\/)builtin\//.test(spec)))
            .map(rel);
        expect(offenders).toEqual([]);
        // ...and the composition does name them
        expect(specifiersOf(path.join(SRC, 'appModules.ts')).some(spec => /^@TenshiJS\/builtin\//.test(spec))).toBe(true);
    });

    it('the aliases of tsconfig.json, jest.config.js and tenshi/aliases.ts are the same', () => {
        const tsconfig = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile).config;
        const fromTsconfig: Record<string, string> = {};
        for (const [alias, targets] of Object.entries<string[]>(tsconfig.compilerOptions.paths)) {
            // The paths are relative to tsconfig.json ("./tenshi/*": there is no baseUrl since TypeScript 6)
            fromTsconfig[alias.replace(/\/\*$/, '')] = targets[0].replace(/^\.\//, '').replace(/\/\*$/, '');
        }

        const jest = require(path.join(ROOT, 'jest.config.js'));
        const mapper: Record<string, string> = jest.projects[0].moduleNameMapper;
        const fromJest: Record<string, string> = {};
        for (const [pattern, target] of Object.entries(mapper)) {
            fromJest[pattern.replace(/^\^/, '').replace(/\/\(\.\*\)\$$/, '')] = target.replace('<rootDir>/', '').replace(/\/\$1$/, '');
        }

        const aliasesText = fs.readFileSync(path.join(TENSHI, 'aliases.ts'), 'utf8');
        const fromAliases: Record<string, string> = {};
        for (const match of aliasesText.matchAll(/'([^']+)':\s*path\.join\(root,\s*([^)]+)\)/g)) {
            fromAliases[match[1]] = match[2].split(',').map(part => part.trim().replace(/'/g, '')).join('/');
        }
        // aliases.ts spells the folder of @data as src/data/json
        expect(fromJest).toEqual(fromTsconfig);
        expect(fromAliases).toEqual(fromTsconfig);
    });
});

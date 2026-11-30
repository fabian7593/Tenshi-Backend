import fs from 'fs';
import path from 'path';
import { getMetadataArgsStorage } from 'typeorm';
import { loadAppModules } from '../tenshi/app/Composition';
import { moduleRegistry } from '../tenshi/modules/ModuleRegistry';
import { fullOpenApiDocument } from './Contract';
import { MODULE_TESTS, moduleFolders } from './ModuleTests';

/*
    npm run tenshi map: a map of the project for a person or an LLM that has to work in it and cannot read every file.

        .tenshi/map.md     the text to read first: for every module its main files, its routes with who may call them,
                           its events, its tables and its tests
        .tenshi/map.json  the same, for a tool

    It is generated from the registry of the modules and from the same OpenAPI document `npm run contract` writes, so it
    cannot say anything the code does not. It does not depend on the active configuration (every module is described, on or
    off) and it holds no date and no path of the machine: the same code always gives the same map. A test fails when the map
    in the repository is out of date, as it does for the contract; --check does the same from the command line.
        npm run tenshi map            write the two files
        npm run tenshi map -- --check write nothing and fail when a file is out of date
*/

/** One route of a module. */
export interface MapRoute {
    method: string;
    path: string;
    /** "public" (no JWT), "login" (any signed-in user), a permission key ("billing.plan.read") or "role:<MODULE>" (the module of the old role check) */
    access: string;
}

/** One module as the map describes it. */
export interface MapModule {
    name: string;
    description: string;
    core: boolean;
    /** On when MODULES does not name it */
    defaultOn: boolean;
    dependsOn: string[];
    /** The folder of the module, from the root of the project */
    folder: string | null;
    /** The main files of the folder, from the root of the project, by kind */
    files: Record<string, string[]>;
    routes: MapRoute[];
    events: string[];
    tables: string[];
    tests: string[];
}

export interface ProjectMap {
    generatedBy: string;
    modules: MapModule[];
}

/** The folders of a module that hold its main code, in the order the layers call each other. */
const LAYER_FOLDERS = ['routers', 'controllers', 'services', 'repositories'];

const toPosix = (value: string) => value.split(path.sep).join('/');

/** Every *Module.ts below [dir] with the name its defineModule gives: name -> folder (from [root]). */
function applicationModuleFolders(root: string, dir: string): Record<string, string> {
    const found: Record<string, string> = {};
    const base = path.join(root, dir);
    if (!fs.existsSync(base)) return found;
    const visit = (folder: string) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) visit(full);
            else if (/Module\.ts$/.test(entry.name)) {
                const match = /defineModule\(\{\s*name:\s*["']([a-z_]+)["']/.exec(fs.readFileSync(full, 'utf8'));
                if (match) found[match[1]] = toPosix(path.relative(root, folder));
            }
        }
    };
    visit(base);
    return found;
}

/** The names of the events of the bus (tenshi/events/TenshiEvents.ts). */
function eventNames(root: string): string[] {
    const text = fs.readFileSync(path.join(root, 'tenshi', 'events', 'TenshiEvents.ts'), 'utf8');
    return [...text.matchAll(/^\s+"?([a-z][a-z0-9_]*\.[a-z0-9_.]+)"?\s*:/gm)].map(match => match[1]);
}

/** Every .ts file below [dir], with its text. */
function sourcesOf(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourcesOf(full);
        return /\.ts$/.test(entry.name) ? [fs.readFileSync(full, 'utf8')] : [];
    });
}

/** The name of the table of an entity of a module (a class with @Entity, an EntitySchema or the name itself). */
function tableOfEntity(entity: unknown): string | null {
    if (typeof entity === 'string') return entity;
    const declared = getMetadataArgsStorage().tables.find(table => table.target === entity)?.name;
    if (declared) return declared;
    const options = (entity as any)?.options;
    return typeof options?.tableName === 'string' ? options.tableName : typeof options?.name === 'string' ? options.name : null;
}

/** The tests of [name]: the pair of the convention test for a module of the framework, and the files named like the module otherwise. */
function testsOf(root: string, name: string, folder: string | null, frameworkFolders: Record<string, string>): string[] {
    const registered = MODULE_TESTS[frameworkFolders[name] ?? ''];
    if (registered) return [`test/${registered[0]}`, `test/${registered[1]}`];
    const wanted = name.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const tests: string[] = [];
    for (const kind of ['unit', 'integration', 'e2e']) {
        const dir = path.join(root, 'test', kind);
        if (!fs.existsSync(dir)) continue;
        for (const file of fs.readdirSync(dir)) {
            const stem = file.replace(/(\.e2e)?\.test\.ts$/, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
            if (file.endsWith('.test.ts') && stem === wanted) tests.push(`test/${kind}/${file}`);
        }
    }
    return folder === null ? [] : tests.sort();
}

/** The map of the project at [root] (the application and its modules are loaded: this needs the sources). */
export async function buildProjectMap(root: string): Promise<ProjectMap> {
    loadAppModules();
    const document = await fullOpenApiDocument();
    const frameworkFolders = moduleFolders(root);
    const folderOf: Record<string, string> = {
        ...applicationModuleFolders(root, 'tenshi/builtin'), ...applicationModuleFolders(root, 'src/modules'),
    };
    const events = eventNames(root);

    const routesByModule = new Map<string, MapRoute[]>();
    for (const [route, operations] of Object.entries(document.paths)) {
        for (const [method, operation] of Object.entries(operations as Record<string, any>)) {
            const module = String(operation?.tags?.[0] ?? '');
            // No bearer token in its security = no JWT needed (the x-api-key header may still be, when SERVER.VALIDATE_API_KEY is on)
            const needsLogin = Array.isArray(operation.security) && operation.security.some((scheme: Record<string, unknown>) => 'bearerAuth' in scheme);
            const access = !needsLogin ? 'public'
                : typeof operation['x-permission'] === 'string' ? operation['x-permission']
                    : typeof operation['x-role-module'] === 'string' ? `role:${operation['x-role-module']}` : 'login';
            routesByModule.set(module, [...(routesByModule.get(module) ?? []), { method: method.toUpperCase(), path: route, access }]);
        }
    }

    const modules = moduleRegistry.list().map((definition): MapModule => {
        const folder = folderOf[definition.name] ?? null;
        const files: Record<string, string[]> = {};
        let text = '';
        if (folder !== null) {
            const dir = path.join(root, folder);
            const own = fs.readdirSync(dir).filter(file => /Module\.ts$/.test(file)).sort();
            if (own.length > 0) files.module = own.map(file => `${folder}/${file}`);
            for (const layer of LAYER_FOLDERS) {
                const layerDir = path.join(dir, layer);
                if (fs.existsSync(layerDir)) files[layer] = fs.readdirSync(layerDir).filter(file => /\.ts$/.test(file)).sort().map(file => `${folder}/${layer}/${file}`);
            }
            text = sourcesOf(dir).join('\n');
        }
        const named = events.filter(event => text.includes(`"${event}"`) || text.includes(`'${event}'`));
        const tables = new Set<string>(definition.tables ?? []);
        (definition.entities ?? []).forEach(entity => { const table = tableOfEntity(entity); if (table) tables.add(table); });
        return {
            name: definition.name,
            description: definition.description,
            core: definition.core === true,
            defaultOn: definition.core === true || definition.enabledByDefault === true,
            dependsOn: [...(definition.dependsOn ?? [])],
            folder,
            files,
            routes: (routesByModule.get(definition.name) ?? []).sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)),
            events: [...new Set([...(definition.auditedActions ?? []), ...named])].sort(),
            tables: [...tables].sort(),
            tests: testsOf(root, definition.name, folder, frameworkFolders),
        };
    });
    return { generatedBy: 'npm run tenshi map', modules };
}

/** The base name of a file in a list of paths ("tenshi/builtin/billing/routers/PlanRoutes.ts" -> "PlanRoutes.ts"). */
const baseNames = (files: string[]) => files.map(file => path.posix.basename(file)).join(', ');

/** The text of .tenshi/map.md. */
export function renderMapMarkdown(map: ProjectMap): string {
    const lines: string[] = [
        '# Project map',
        '',
        'Generated by `npm run tenshi map` from the registry of the modules and the OpenAPI document. Do not edit it: run the command again.',
        'Read this first, then open only the files you need. `tenshi/` is the framework, `src/` is the application; the rules are in `docs/en/CONVENTIONS.md`.',
        'Every module is listed, on or off (`MODULES` in the configuration decides which run). Layers: routes -> controller -> service -> repository.',
        'public = no JWT needed (the x-api-key header may still be); login = any signed-in user; otherwise the permission the route checks.',
        '',
        '| Module | Kind | Needs | Routes | Tables |',
        '|--------|------|-------|--------|--------|',
        ...map.modules.map(module => `| ${module.name} | ${module.core ? 'core' : module.defaultOn ? 'optional, on by default' : 'optional'} | ${module.dependsOn.join(', ') || '-'} | ${module.routes.length} | ${module.tables.length} |`),
    ];
    for (const module of map.modules) {
        lines.push('', `## ${module.name}`, '', module.description, '');
        if (module.folder !== null) lines.push(`- folder: \`${module.folder}\``);
        for (const [kind, files] of Object.entries(module.files)) lines.push(`- ${kind}: ${baseNames(files)}`);
        lines.push(`- tests: ${module.tests.length > 0 ? module.tests.join(', ') : '-'}`);
        lines.push(`- events: ${module.events.length > 0 ? module.events.join(', ') : '-'}`);
        lines.push(`- tables: ${module.tables.length > 0 ? module.tables.join(', ') : '-'}`);
        if (module.routes.length === 0) lines.push('- routes: -');
        else {
            lines.push('- routes (who may call them):');
            module.routes.forEach(route => lines.push(`  - ${route.method} ${route.path} [${route.access}]`));
        }
    }
    return `${lines.join('\n')}\n`;
}

/** The files the command writes: [file, text]. */
export async function mapFiles(root: string): Promise<Array<{ file: string; content: string }>> {
    const map = await buildProjectMap(root);
    return [
        { file: '.tenshi/map.md', content: renderMapMarkdown(map) },
        { file: '.tenshi/map.json', content: `${JSON.stringify(map, null, 2)}\n` },
    ];
}

/** The lines to print and whether it went well: writes the files, or with [check] only compares them. */
export async function runMapCommand(root: string, check: boolean): Promise<{ ok: boolean; lines: string[] }> {
    const lines: string[] = [];
    let ok = true;
    for (const { file, content } of await mapFiles(root)) {
        const target = path.join(root, file);
        const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
        if (check) {
            ok = ok && current === content;
            lines.push(current === content ? `${file} is up to date` : `${file} is out of date: run npm run tenshi map`);
        } else if (current !== content) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
            lines.push(`${file} written`);
        } else {
            lines.push(`${file} is already up to date`);
        }
    }
    return { ok, lines };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const check = args.includes('--check') || process.env.npm_config_check === 'true';
    runMapCommand(path.resolve(__dirname, '..'), check).then(outcome => {
        outcome.lines.forEach(line => console.log(line));
        process.exit(outcome.ok ? 0 : 1);
    }, error => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import {
    EndpointSpec, FeatureSpec, ModuleSpec, TableTexts, addBridgeToModuleText, addEndpointToModuleText, addEndpointToTexts, addListsToModuleText,
    addTableToModuleText, featureOfTable, listsOf, memberAccessOf, moduleImports, moduleLists, moduleSpec, modulePathOf, planFeature, planLimitsOf, registerModule, tablePaths, writeModule,
} from './ModuleGenerator';
import { parseSpec, readSpecFile } from './Spec';
import { metricPeriod } from '../tenshi/billing/Periods';

/*
    npm run tenshi generate ...

        generate module <Name> [--personal] [--tenant] [--member-access=read] [--plan-limit=orders_per_month] [--folder=<folder>] [--fields=<fields>]
                                                                                         a module of one table
        generate --spec <file.json>                                                      a module from a spec (several tables, relations, endpoints)
        generate entity <module> <Name> [--fields=...] [--personal] [--tenant] [--member-access=...] [--plan-limit=...] [--belongs-to=A,B] [--many-to-many=C]
                                                                                         one more table in a module that exists
        generate endpoint <module> <Table> <name> [--method=POST] [--path=...] [--body=a:string?] [--response=b:int] [--audited]
                                                                                         one more route (with a TODO) in a module that exists
        every form: [--dry-run] [--no-contract] [--no-tests]

    --personal: each row belongs to the person who creates it (a client sees and changes only its own).
    --tenant: each row belongs to a company (its team shares it). With both, each member of the company has their own.
    With neither, only the administrator reaches the table.
    --member-access: what the members of the company do with its rows: none, read (what a table of a company starts with), edit or
    full. In a table without an owner: none (what it starts with) or read, for every account.
    --plan-limit: each new row counts against this limit of the plan, one by one or many at once. The end of the name says the period
    (orders_per_month, uploads_per_day); without one it is how many can exist (brands), and deleting a row gives its place back.
    --dry-run lists what would be written and writes nothing. Without --no-contract the command runs npm run contract
    (OpenAPI, Postman, TypeScript client) and without --no-tests it runs the tests it wrote, and says how they went.
    A file that exists is never overwritten: it is listed as kept. The only files that are edited in place are the ones
    generate entity / endpoint add to (the module file, the routes, the controller, the service and the tests of a table, at their
    "tenshi:" anchors) and src/modules/<folder>/module.spec.json, where the spec of the module is kept.
    npm keeps the flags it knows: write them after "--" (npm run tenshi generate module Order -- --tenant), or they
    come as npm_config_<flag> and are read too.
*/

export const USAGE = [
    'Usage:',
    '  npm run tenshi generate module <Name> [--personal] [--tenant] [--member-access=<access>] [--plan-limit=<limit>] [--folder=<folder>] [--fields=title:string!,price:number,notes:text?,status:options=pending/paid,kind:list=PET_KIND]',
    '  npm run tenshi generate -- --spec <file.json>',
    '  npm run tenshi generate entity <module> <Name> [--fields=<fields>] [--personal] [--tenant] [--member-access=<access>] [--plan-limit=<limit>] [--belongs-to=<Table>[:<field>[:optional]],...] [--many-to-many=<Table>,...]',
    '  npm run tenshi generate endpoint <module> <Table> <name> [--method=POST] [--path=<path>] [--action=<ACTION>] [--description=<text>]',
    '                                  [--body=<a:string?,b:int>] [--response=<c:boolean>] [--grant-to=admin,owner] [--audited]',
    '  every form: [--dry-run] [--no-contract] [--no-tests]',
    '  whose the rows are: --personal = of each person; --tenant = of each company; neither = only the administrator reaches them',
    '  who of the team: --member-access=none|read|edit|full = what a Member does with the rows of the company (read, when you do not say it)',
    '  how many: --plan-limit=orders_per_month = each new row counts against that limit of the plan (also _per_day, _per_week, or a name alone, like brands, for how many can exist)',
].join('\n');

/** What every form of generate accepts. */
export interface GenerateOptions {
    dryRun: boolean;
    contract: boolean;
    tests: boolean;
}

export type Command =
    ({ kind: 'module'; name: string; tenant: boolean; personal?: boolean; memberAccess?: string; planLimit?: string; folder: string | null; fields: string | null } & GenerateOptions)
    | ({ kind: 'spec'; file: string } & GenerateOptions)
    | ({ kind: 'entity'; module: string; name: string; tenant: boolean; personal?: boolean; memberAccess?: string; planLimit?: string; fields: string | null; belongsTo: string[]; manyToMany: string[] } & GenerateOptions)
    | ({ kind: 'endpoint'; module: string; table: string; name: string; method: string | null; path: string | null; action: string | null;
        description: string | null; body: string | null; response: string | null; grantTo: string | null; audited: boolean } & GenerateOptions);

/** The flags whose value may come after a space (--spec file.json). */
const SPACED_FLAGS = ['spec'];

/** The value of --name=value (or --name value for the SPACED_FLAGS), or the npm_config_<name> variable npm sets for the flags it keeps. */
function option(args: string[], env: NodeJS.ProcessEnv, name: string): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    if (found) return found.slice(prefix.length);
    const at = args.indexOf(`--${name}`);
    if (SPACED_FLAGS.includes(name) && at >= 0 && args[at + 1] !== undefined && !args[at + 1].startsWith('--')) return args[at + 1];
    const fromNpm = env[`npm_config_${name.replace(/-/g, '_')}`];
    return fromNpm !== undefined && fromNpm !== '' && fromNpm !== 'true' ? fromNpm : null;
}

/** A flag without a value (--tenant): written, or npm_config_<flag>=true. */
function flag(args: string[], env: NodeJS.ProcessEnv, name: string): boolean {
    return args.includes(`--${name}`) || env[`npm_config_${name.replace(/-/g, '_')}`] === 'true';
}

/** The words of [args]: what is not a flag, and not the value of a flag written with a space. */
function words(args: string[]): string[] {
    return args.filter((arg, index) => !arg.startsWith('--') && !(index > 0 && SPACED_FLAGS.some(name => args[index - 1] === `--${name}`)));
}

const csv = (value: string | null): string[] => (value ?? '').split(',').map(item => item.trim()).filter(Boolean);

/** The command in [args] (what comes after "npm run tenshi"), or throws USAGE. */
export function parseCommand(args: string[], env: NodeJS.ProcessEnv = process.env): Command {
    const given = words(args);
    const common: GenerateOptions = {
        dryRun: flag(args, env, 'dry-run'),
        contract: !args.includes('--no-contract') && env.npm_config_contract !== 'false',
        tests: !args.includes('--no-tests') && env.npm_config_tests !== 'false',
    };
    if (given[0] !== 'generate') throw new Error(USAGE);
    const access = option(args, env, 'member-access');
    const limit = option(args, env, 'plan-limit');
    const extras = {
        ...(flag(args, env, 'personal') ? { personal: true } : {}), ...(access !== null ? { memberAccess: access } : {}), ...(limit !== null ? { planLimit: limit } : {}),
    };
    const spec = option(args, env, 'spec');
    if (spec !== null && given.length === 1) return { kind: 'spec', file: spec, ...common };
    if (given[1] === 'module' && given[2] && given.length === 3 && spec === null) {
        return { kind: 'module', name: given[2], tenant: flag(args, env, 'tenant'), ...extras, folder: option(args, env, 'folder'), fields: option(args, env, 'fields'), ...common };
    }
    if (given[1] === 'entity' && given[2] && given[3] && given.length === 4 && spec === null) {
        return {
            kind: 'entity', module: given[2], name: given[3], tenant: flag(args, env, 'tenant'), ...extras, fields: option(args, env, 'fields'),
            belongsTo: csv(option(args, env, 'belongs-to')), manyToMany: csv(option(args, env, 'many-to-many')), ...common,
        };
    }
    if (given[1] === 'endpoint' && given[2] && given[3] && given[4] && given.length === 5 && spec === null) {
        return {
            kind: 'endpoint', module: given[2], table: given[3], name: given[4], method: option(args, env, 'method'), path: option(args, env, 'path'),
            action: option(args, env, 'action'), description: option(args, env, 'description'), body: option(args, env, 'body'),
            response: option(args, env, 'response'), grantTo: option(args, env, 'grant-to'), audited: flag(args, env, 'audited'), ...common,
        };
    }
    throw new Error(USAGE);
}

//*************************************** */
//   Writing
//*************************************** */

/** Where the spec of a module is kept: generate entity and endpoint read it and write it again. */
export const specFileOf = (folder: string) => `src/modules/${folder}/module.spec.json`;

/** What a generate did: the lines to print and the test files it wrote. */
export interface GenerateResult {
    lines: string[];
    /** The tests it wrote or edited (from the root of the project) */
    tests: string[];
    /** The modules of Tenshi the new tables need (their module file has them in dependsOn): udc, for the fields with a list */
    needs?: string[];
}

/** The modules of Tenshi that [tables] need to work. */
const neededBy = (tables: ModuleSpec[]): string[] => listsOf(tables).length > 0 ? ['udc'] : [];

/** Writes the module under [root] and registers it in APP_MODULES; returns what it did. */
export function generateFeature(root: string, feature: FeatureSpec, dryRun = false): GenerateResult & { written: string[] } {
    const files = planFeature(feature);
    const result = writeModule(root, files, dryRun);
    const registered = registerModule(path.join(root, 'src', 'appModules.ts'), feature, dryRun);
    const verb = dryRun ? 'would create' : 'created';
    return {
        written: result.written,
        tests: files.filter(file => /Test$/.test(file.id) && result.written.includes(file.file)).map(file => file.file),
        needs: neededBy(feature.tables),
        lines: [
            ...result.written.map(file => `${verb} ${file}`),
            ...result.kept.map(file => `kept ${file} (it exists; never overwritten)`),
            registered ? `${dryRun ? 'would add' : 'added'} ${feature.name} to APP_MODULES in src/appModules.ts` : `${feature.name} is already in APP_MODULES`,
            ...emptyListLines(feature, listsOf(feature.tables), modulePathOf(feature)),
            ...accessLines(feature.tables, feature.tables),
            ...limitLines(feature.tables),
        ],
    };
}

/** What to do with the lists of [types] nobody wrote an option for: a form cannot offer anything until somebody does. */
function emptyListLines(feature: FeatureSpec, types: string[], moduleFile: string): string[] {
    return moduleLists(feature).filter(list => types.includes(list.type) && list.items.length === 0)
        .map(list => `the list ${list.type} has no options here: write its name and the first ones in udcLists of ${moduleFile}, or add them on the screen of the lists`);
}

/** Who will see each of [tables] when the application starts with it, and what somebody will miss ([all]: every table of the module). */
function accessLines(tables: ModuleSpec[], all: ModuleSpec[]): string[] {
    const MEMBER = { none: 'does not see it', read: 'sees it and changes nothing', edit: 'sees it, creates and edits, and does not delete', full: 'does everything' };
    const who = (table: ModuleSpec): string => {
        if (table.personal) return `each person only their own rows${table.tenant ? ' of the company; the Owner and the Admin of the company, the ones of everybody' : ', and the administrator all of them'}`;
        const access = memberAccessOf(table);
        if (table.tenant) return `the Owner and the Admin of the company do everything; a Member ${MEMBER[access]} (memberAccess: ${access})`;
        return access === 'none' ? 'only the administrator of the application' : 'every account, and only the administrator changes it';
    };
    const seen = (table: ModuleSpec) => table.personal === true || memberAccessOf(table) !== 'none';
    const missed = tables.filter(seen).flatMap(table => table.fields
        .map(field => all.find(other => other.name === field.references?.entity))
        .filter((other): other is ModuleSpec => other !== undefined && !seen(other))
        .map(other => `careful: a Member sees ${table.name} but not ${other.name}, so its forms cannot choose one: give ${other.name} "memberAccess": "read"`));
    return [
        ...tables.map(table => `who sees ${table.name}: ${who(table)}`),
        ...new Set(missed),
        'these permissions are given once, when the application starts with the new table: change them now in the module file; later, on the screen of the roles',
    ];
}

/** What is left to do with the limits of the plan of [tables]. */
function limitLines(tables: ModuleSpec[]): string[] {
    return planLimitsOf(tables).map(metric => {
        const names = tables.filter(table => table.planLimit === metric).map(table => table.name).join(', ');
        const period = metricPeriod(metric);
        const what = period === 'lifetime' ? `how many ${names} can exist (deleting one gives its place back)` : `how many ${names} can be created each ${period}`;
        return `the limit ${metric}: ${what}. Give it a number in each plan, on the screen of the plans or in the plans file: a plan without it has no limit, and it counts only with the module billing on`;
    });
}

/** The module of one table: the lines to print. */
export function generateModule(root: string, spec: ModuleSpec): string[] {
    return generateFeature(root, featureOfTable(spec)).lines;
}

/** Writes the spec of the module (a new file; an existing one is kept unless [replace]). */
function writeSpecFile(root: string, folder: string, raw: unknown, dryRun: boolean, replace: boolean): string {
    const file = specFileOf(folder);
    const target = path.join(root, file);
    const exists = fs.existsSync(target);
    if (exists && !replace) return `kept ${file} (it exists; never overwritten)`;
    if (!dryRun) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${JSON.stringify(raw, null, 2)}\n`);
    }
    return `${dryRun ? 'would ' : ''}${exists ? (dryRun ? 'update' : 'updated') : (dryRun ? 'create' : 'created')} ${file}`;
}

/** The spec of the module [folder] as it was written, or throws saying what to do. */
function readModuleSpec(root: string, folder: string): { raw: any; feature: FeatureSpec } {
    const file = path.join(root, specFileOf(folder));
    if (!fs.existsSync(file)) {
        throw new Error(`There is no ${specFileOf(folder)}: generate entity and generate endpoint work on a module made by npm run tenshi generate ` +
            '(it keeps its spec there). Add the table or the route by hand, or write the spec of the module and run generate --spec.');
    }
    return readSpecFile(file);
}

const readText = (root: string, file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** The access of the members and the limit of a table, as the spec file keeps them: the access of a table of a company is always written, so it can be read there. */
function accessInSpec(table: Pick<ModuleSpec, 'tenant' | 'personal' | 'memberAccess' | 'planLimit'>): Record<string, string> {
    return {
        ...(table.memberAccess !== undefined || (table.tenant && !table.personal) ? { memberAccess: memberAccessOf(table) } : {}),
        ...(table.planLimit !== undefined ? { planLimit: table.planLimit } : {}),
    };
}

/** The spec of a one-table module, as the spec file keeps it. */
function rawOfTable(spec: ModuleSpec): any {
    return {
        module: spec.folder, name: spec.name, description: spec.name,
        tables: [{
            name: spec.name, tenant: spec.tenant, ...(spec.personal ? { personal: true } : {}), ...accessInSpec(spec),
            fields: spec.fields.map(field => ({
                name: field.name, type: field.type, required: !field.nullable, unique: field.everywhere ? 'everywhere' : field.unique,
                ...(field.options !== undefined ? { options: field.options } : {}), ...(field.list !== undefined ? { list: field.list } : {}),
            })),
        }],
    };
}

//*************************************** */
//   generate entity / endpoint (edits a module that exists)
//*************************************** */

/** "a:string?,b:int" -> { a: "string?", b: "int" } (the body and the response of an endpoint in the spec). */
function fieldMap(text: string | null, flagName: string): Record<string, string> | undefined {
    if (text === null) return undefined;
    const map: Record<string, string> = {};
    for (const item of csv(text)) {
        const match = /^([a-z][a-z0-9_]*):([a-z]+\??(?:=.*)?)$/.exec(item);
        if (!match) throw new Error(`--${flagName}: "${item}" is not written as name:type (the type may end with "?")`);
        map[match[1]] = match[2];
    }
    return map;
}

/** "TaskList:list_id:optional" -> a one-to-many relation of the spec. */
function belongsToRelation(item: string, child: string): Record<string, unknown> {
    const [parent, field, mode] = item.split(':');
    return { type: 'one-to-many', parent, child, ...(field ? { field } : {}), ...(mode === 'optional' ? { required: false } : {}) };
}

/**
 * A module without tables of the companies whose permissions do not say where they reach (the generator writes it since 2.4):
 * its first table of a company would open all of them to the administrators of the companies.
 */
export function permissionsWithoutScope(moduleText: string): boolean {
    if (moduleText.includes('tenantEntities: [')) return false;
    const times = (pattern: RegExp) => (moduleText.match(pattern) ?? []).length;
    return times(/\bgrantTo: \[/g) > times(/\bscope: "/g);
}

/** Adds the table to the module that exists. */
function generateEntity(root: string, command: Extract<Command, { kind: 'entity' }>): GenerateResult {
    const { raw, feature: before } = readModuleSpec(root, command.module);
    if (before.tables.some(table => table.name === command.name)) {
        throw new Error(`The module ${command.module} already has the table ${command.name}`);
    }
    const next = JSON.parse(JSON.stringify(raw));
    next.tables = [...(next.tables ?? []), {
        name: command.name,
        ...(command.tenant ? { tenant: true } : {}),
        ...(command.personal ? { personal: true } : {}),
        ...(command.memberAccess !== undefined ? { memberAccess: command.memberAccess } : {}),
        ...(command.planLimit !== undefined ? { planLimit: command.planLimit } : {}),
        fields: command.fields !== null ? command.fields.split(/[,\s]+/).filter(Boolean) : ['name:string'],
    }];
    next.relations = [
        ...(next.relations ?? []),
        ...command.belongsTo.map(item => belongsToRelation(item, command.name)),
        ...command.manyToMany.map(right => ({ type: 'many-to-many', left: command.name, right })),
    ];
    const feature = parseSpec(next);
    const newBridges = feature.bridges.filter(bridge => !before.bridges.some(old => old.name === bridge.name)).map(bridge => bridge.name);
    const files = planFeature(feature, { imports: 'alias' }, 'app', { tables: [command.name], bridges: newBridges, migrationName: command.name });
    const written = writeModule(root, files, command.dryRun);
    const verb = command.dryRun ? 'would create' : 'created';

    // The module file: the new entity, routes and permissions are added to its lists
    const moduleFile = modulePathOf(feature);
    const imports = moduleImports(feature);
    const table = feature.tables.find(item => item.name === command.name)!;
    let moduleText = readText(root, moduleFile);
    const openToCompanies = table.tenant === true && permissionsWithoutScope(moduleText);
    if (!new RegExp(`\\b${command.name}Routes\\b`).test(moduleText)) {
        moduleText = addTableToModuleText(moduleText, table, imports, moduleFile);
    }
    moduleText = addListsToModuleText(moduleText, moduleLists(feature).filter(list => listsOf([table]).includes(list.type)));
    for (const bridge of feature.bridges.filter(item => newBridges.includes(item.name))) {
        moduleText = addBridgeToModuleText(moduleText, bridge, imports, moduleFile);
    }
    const lines = [
        ...written.written.map(file => `${verb} ${file}`),
        ...written.kept.map(file => `kept ${file} (it exists; never overwritten)`),
    ];
    if (!command.dryRun) fs.writeFileSync(path.join(root, moduleFile), moduleText);
    lines.push(`${command.dryRun ? 'would update' : 'updated'} ${moduleFile} (entity, routes, permissions and audited actions)`);
    lines.push(...emptyListLines(feature, listsOf([table]), moduleFile), ...accessLines([table], feature.tables), ...limitLines([table]));
    if (openToCompanies) {
        lines.push(`WARNING: ${moduleFile} has permissions without scope from before. With a table of the companies in the module, the administrators of ` +
            'the companies would get them too: write scope: "platform" in the ones of the tables that everybody shares');
    }
    lines.push(writeSpecFile(root, feature.folder, next, command.dryRun, true));
    return { lines, tests: files.filter(file => /Test$/.test(file.id) && written.written.includes(file.file)).map(file => file.file), needs: neededBy([table]) };
}

/** Adds the endpoint to the module that exists. */
function generateEndpoint(root: string, command: Extract<Command, { kind: 'endpoint' }>): GenerateResult {
    const { raw } = readModuleSpec(root, command.module);
    const next = JSON.parse(JSON.stringify(raw));
    const endpointRaw: Record<string, unknown> = {
        table: command.table, name: command.name,
        ...(command.method !== null ? { method: command.method } : {}),
        ...(command.path !== null ? { path: command.path } : {}),
        ...(command.action !== null ? { action: command.action } : {}),
        ...(command.description !== null ? { description: command.description } : {}),
        ...(command.grantTo !== null ? { grantTo: csv(command.grantTo) } : {}),
        ...(command.audited ? { audited: true } : {}),
    };
    const body = fieldMap(command.body, 'body');
    const response = fieldMap(command.response, 'response');
    if (body) endpointRaw.body = body;
    if (response) endpointRaw.response = response;
    next.endpoints = [...(next.endpoints ?? []), endpointRaw];
    const feature = parseSpec(next);
    const table = feature.tables.find(item => item.name === command.table)!;
    const endpoint = (table.endpoints ?? []).find(item => item.name === command.name) as EndpointSpec;

    const paths = tablePaths(feature, table);
    const before: TableTexts = {
        routes: readText(root, paths.routes), controller: readText(root, paths.controller), service: readText(root, paths.service),
        unitTest: readText(root, paths.unitTest), e2eTest: readText(root, paths.e2eTest),
    };
    // Every text is built before anything is written: an anchor that is missing stops the command with nothing changed
    const after = addEndpointToTexts(before, table, endpoint, paths);
    const moduleFile = modulePathOf(feature);
    const moduleText = addEndpointToModuleText(readText(root, moduleFile), table, endpoint, moduleFile);
    const edits: Array<[string, string]> = [
        [paths.routes, after.routes], [paths.controller, after.controller], [paths.service, after.service],
        [paths.unitTest, after.unitTest], [paths.e2eTest, after.e2eTest], [moduleFile, moduleText],
    ];
    if (!command.dryRun) edits.forEach(([file, text]) => fs.writeFileSync(path.join(root, file), text));
    return {
        lines: [
            ...edits.map(([file]) => `${command.dryRun ? 'would update' : 'updated'} ${file}`),
            writeSpecFile(root, feature.folder, next, command.dryRun, true),
        ],
        tests: [paths.unitTest, paths.e2eTest],
    };
}

/** Runs the command under [root]; the lines it returns are what to print. */
export function generate(root: string, command: Command): GenerateResult {
    switch (command.kind) {
        case 'module': {
            const spec = moduleSpec(command.name, {
                tenant: command.tenant, personal: command.personal, memberAccess: command.memberAccess, planLimit: command.planLimit, folder: command.folder, fields: command.fields,
            });
            const result = generateFeature(root, featureOfTable(spec), command.dryRun);
            return { lines: [...result.lines, writeSpecFile(root, spec.folder, rawOfTable(spec), command.dryRun, false)], tests: result.tests, needs: result.needs };
        }
        case 'spec': {
            const { raw, feature } = readSpecFile(path.resolve(command.file));
            const result = generateFeature(root, feature, command.dryRun);
            return { lines: [...result.lines, writeSpecFile(root, feature.folder, raw, command.dryRun, false)], tests: result.tests, needs: result.needs };
        }
        case 'entity':
            return generateEntity(root, command);
        case 'endpoint':
            return generateEndpoint(root, command);
    }
}

//*************************************** */
//   The commands that run after writing (a new process: this one has not loaded the new module)
//*************************************** */

/** Runs npm run contract in a new process. Returns whether it went well. */
export function runContract(root: string): boolean {
    const result = spawnSync(process.execPath, [
        require.resolve('ts-node/dist/bin.js'), '--transpile-only', '-r', 'tsconfig-paths/register', path.join('automation', 'Contract.ts'), 'contract',
    ], { cwd: root, stdio: 'inherit' });
    return result.status === 0;
}

/** Runs the generated tests (jest, one process at a time). Returns whether they passed. */
export function runTests(root: string, files: string[]): boolean {
    const result = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), '--runInBand', '--passWithNoTests', ...files], { cwd: root, stdio: 'inherit' });
    return result.status === 0;
}

/** What runGenerateCommand needs from the outside (a test gives its own). */
export interface GenerateIO {
    root: string;
    log: (line: string) => void;
    contract: (root: string) => boolean;
    tests: (root: string, files: string[]) => boolean;
    /** Turns on a module the new table needs, when it is off; the lines to print */
    turnOn?: (module: string, dryRun: boolean) => Promise<string[]>;
}

/** Runs [command], prints what it did and runs the contract and the tests. Returns the exit code. */
export async function runGenerateCommand(command: Command, io: GenerateIO): Promise<number> {
    const result = generate(io.root, command);
    result.lines.forEach(line => io.log(line));
    // Before the tests: with a module it needs turned off, the application does not start
    for (const name of result.needs ?? []) (await io.turnOn?.(name, command.dryRun) ?? []).forEach(line => io.log(line));
    if (command.dryRun) {
        io.log('\nDry run: nothing was written.');
        return 0;
    }
    let code = 0;
    if (command.contract) {
        io.log('\nnpm run contract ...');
        if (!io.contract(io.root)) {
            io.log('The files were written, but npm run contract failed: fix it and run npm run contract.');
            code = 1;
        }
    }
    if (command.tests && result.tests.length > 0) {
        io.log('\nThe tests that were written ...');
        if (io.tests(io.root, result.tests)) {
            io.log('The generated tests pass (the ones that need a database are skipped without one: see TENSHI_ENV_FILE in the docs of the tests).');
        } else {
            io.log('The generated tests did not pass: read the output above.');
            code = 1;
        }
    }
    io.log(command.kind === 'endpoint'
        ? '\nNext: write the business rule where the TODO is (the service of the table) and its tests.'
        : '\nNext: npm run setup (or migration:run) creates the tables; MODULES.<module> turns the module off; write the business rule in the services; the permissions are seeded at the next start.');
    return code;
}

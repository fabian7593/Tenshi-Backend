import fs from 'fs';
import path from 'path';
import '@index/appModules';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { claimEveryModule } from '@TenshiJS/openapi/OpenApiService';
import { routeRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { buildOpenApiDocument } from '@TenshiJS/openapi/OpenApiBuilder';
import { PostmanScenarios, postmanFromOpenApi } from './PostmanFromOpenApi';
import { clientFromOpenApi } from './TypeScriptClient';

/*
    The contract of the API, generated from the routes of the modules (never written by hand):

        npm run openapi    openapi.json                         the OpenAPI 3.1 document
        npm run postman    Tenshi.postman_collection.json       the Postman collection made from it, and
                           Tenshi.postman_environment.json      its environment (+ automation/postman-scenarios.json)
        npm run client     client/tenshi-client.ts              the typed TypeScript client for a front end
        npm run contract   the four

    Add --check to write nothing and fail when a file is out of date (a CI step, and a test of the suite).
    Run it after you add or change a route (or generate a module: it does it for you).
*/

export const CONTRACT_COMMANDS = ['openapi', 'postman', 'client', 'contract'];

/** The file of the scenarios Postman needs and the routes cannot tell (scripts, requests that run at once...). */
export const SCENARIOS_FILE = 'automation/postman-scenarios.json';

/** A generated file: its path from the root of the project and its text. */
export interface ContractFile {
    file: string;
    content: string;
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The OpenAPI document of the whole application (also what `npm run tenshi map` reads the routes from). */
export async function fullOpenApiDocument() {
    // The whole application: with every module on, so the routes a module adds only when another one is on (the RAG routes) are there
    const config = ConfigManager.getInstance().getConfig();
    const switches = { ...config.MODULES };
    moduleRegistry.list().forEach(definition => { config.MODULES[definition.name] = true; });
    try {
        // In the order the modules are registered, whatever claimed first (a test app mounts health before the rest)
        const claimed = claimEveryModule();
        const others = routeRegistry.claimedModules().filter(name => !claimed.includes(name));
        return await buildOpenApiDocument({ modules: [...claimed, ...others] });
    } finally {
        config.MODULES = switches;
    }
}

/** The generated files the command asks for ("contract" = all of them). */
export async function contractFiles(root: string, what: string = 'contract'): Promise<ContractFile[]> {
    const document = await fullOpenApiDocument();
    const wants = (name: string) => what === 'contract' || what === name;
    const files: ContractFile[] = [];
    if (wants('openapi')) {
        files.push({ file: 'openapi.json', content: json(document) });
    }
    if (wants('postman')) {
        const scenariosPath = path.join(root, SCENARIOS_FILE);
        const scenarios: PostmanScenarios = fs.existsSync(scenariosPath) ? JSON.parse(fs.readFileSync(scenariosPath, 'utf8')) : {};
        const { collection, environment } = postmanFromOpenApi(document, scenarios);
        files.push({ file: 'Tenshi.postman_collection.json', content: json(collection) });
        files.push({ file: 'Tenshi.postman_environment.json', content: json(environment) });
    }
    if (wants('client')) {
        files.push({ file: 'client/tenshi-client.ts', content: clientFromOpenApi(document) });
    }
    return files;
}

/** The lines to print and whether it went well: writes the files, or with [check] only compares them. */
export async function runContractCommand(root: string, what: string, check: boolean): Promise<{ ok: boolean; lines: string[] }> {
    const lines: string[] = [];
    let ok = true;
    for (const { file, content } of await contractFiles(root, what)) {
        const target = path.join(root, file);
        const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
        if (check) {
            if (current !== content) {
                ok = false;
                lines.push(`${file} is out of date: run npm run ${what}`);
            } else {
                lines.push(`${file} is up to date`);
            }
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

async function main() {
    const [what = 'contract', ...flags] = process.argv.slice(2);
    if (!CONTRACT_COMMANDS.includes(what)) {
        throw new Error(`Usage: contract <${CONTRACT_COMMANDS.join('|')}> [--check]`);
    }
    const outcome = await runContractCommand(path.resolve(__dirname, '..'), what, flags.includes('--check'));
    outcome.lines.forEach(line => console.log(line));
    process.exit(outcome.ok ? 0 : 1);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
}

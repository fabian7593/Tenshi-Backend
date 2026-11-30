import path from 'path';
import { spawnSync } from 'child_process';
import ConfigManager from '../tenshi/config/ConfigManager';
import { moduleRegistry } from '../tenshi/modules/ModuleRegistry';
import { loadAppModules } from '../tenshi/app/Composition';
import { moduleFolders, testsOfModule } from './ModuleTests';

/*
    npm run test:modules: the tests of the core and of the modules that are on in the active configuration (TENSHI_CONFIG,
    TENSHI_ENV or tenshi-config.json), and nothing else. A project that turned most modules off runs a fraction of the suite.
    npm test still runs everything.

    The active configuration only decides WHICH tests run. The tests themselves run as they always do, with the test
    configuration of the repository (tenshi-config.json and the overrides of the test setup): several of them exercise more
    than one module (ModulesReview, AuthAndCrud...), so they could not run against a configuration that turned those off.

        npm run test:modules                 run them
        npm run test:modules -- --list       only print which tests it would run
        npm run test:modules -- --coverage   every other option goes to jest

    The tests that need the database read its credentials the way the whole suite does (see docs/en/TESTING.md).
    The tests of a module of your own application (src/) are not in this list: they run with npm test.
*/

/** What to run: the modules that are on, the ones that are off, and the test files of the first. */
export interface ModuleTestPlan {
    core: string[];
    on: string[];
    off: string[];
    files: string[];
}

/** The plan for [config]: every module of the framework that is core or on, with its unit and its database test. */
export function planModuleTests(root: string, enabled: (name: string) => boolean, modules: Array<{ name: string; core?: boolean }>): ModuleTestPlan {
    const folders = moduleFolders(root);
    const plan: ModuleTestPlan = { core: [], on: [], off: [], files: [] };
    for (const definition of modules) {
        if (!(definition.name in folders)) continue; // a module of the application, not of the framework
        if (definition.core === true) plan.core.push(definition.name);
        else if (enabled(definition.name)) plan.on.push(definition.name);
        else plan.off.push(definition.name);
    }
    const files = new Set<string>();
    [...plan.core, ...plan.on].forEach(name => testsOfModule(name, folders).forEach(file => files.add(file)));
    plan.files = [...files].sort();
    return plan;
}

/** The lines that say what will run. */
export function describePlan(plan: ModuleTestPlan): string[] {
    return [
        `Core:    ${plan.core.join(', ')}`,
        `Modules: ${plan.on.join(', ') || '(none)'}`,
        `Off:     ${plan.off.join(', ') || '(none)'}`,
        `${plan.files.length} test file(s):`,
        ...plan.files.map(file => `  ${file}`),
    ];
}

function main(): number {
    const args = process.argv.slice(2);
    const root = path.resolve(__dirname, '..');
    const modules = loadAppModules();
    const config = ConfigManager.getInstance().getConfig();
    const plan = planModuleTests(root, name => moduleRegistry.enabledIn(config, name), [...modules]);
    describePlan(plan).forEach(line => console.log(line));
    // npm keeps the flags it knows for itself (PowerShell also drops the first "--"): --list may arrive as npm_config_list
    if (args.includes('--list') || process.env.npm_config_list === 'true') return 0;
    console.log('');
    const jestArgs = [require.resolve('jest/bin/jest'), '--runInBand', '--runTestsByPath', ...plan.files, ...args.filter(arg => arg !== '--list')];
    // The tests do not read the active configuration (see the top of this file)
    const env = { ...process.env };
    delete env.TENSHI_CONFIG;
    delete env.TENSHI_ENV;
    return spawnSync(process.execPath, jestArgs, { cwd: root, stdio: 'inherit', env }).status ?? 1;
}

if (require.main === module) {
    process.exit(main());
}

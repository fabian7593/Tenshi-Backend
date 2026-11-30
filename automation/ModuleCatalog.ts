import fs from 'fs';

/*
    The modules of the application as the installer and `npm run tenshi module enable|disable` see them: their name,
    what they need (dependsOn) and whether they are core (always on). The catalog is read from the registry of
    the application (src/appModules.ts), so a module you add shows up here without changing anything.
*/

export interface ModuleInfo {
    name: string;
    description: string;
    core: boolean;
    dependsOn: string[];
    enabledByDefault: boolean;
}

/** The modules of src/appModules.ts (it loads the application, so it is read only when a command needs it). */
export async function loadModuleCatalog(): Promise<ModuleInfo[]> {
    const { moduleRegistry } = await import('@TenshiJS/modules/ModuleRegistry');
    await import('@index/appModules');
    return moduleRegistry.list().map(definition => ({
        name: definition.name,
        description: definition.description,
        core: definition.core === true,
        dependsOn: [...(definition.dependsOn ?? [])],
        enabledByDefault: definition.enabledByDefault === true,
    }));
}

/** What turning modules on pulled in: [added] are the ones nobody asked for, with the module that needs each. */
export interface ModuleSelection {
    modules: string[];
    added: Array<{ name: string; because: string }>;
}

/** [wanted] and everything they need (dependencies first). Throws for a module that does not exist. */
export function withDependencies(wanted: string[], catalog: ModuleInfo[]): ModuleSelection {
    const byName = new Map(catalog.map(info => [info.name, info]));
    const modules: string[] = [];
    const added: Array<{ name: string; because: string }> = [];
    const visit = (name: string, because: string | null) => {
        const info = byName.get(name);
        if (!info) throw new Error(`There is no module "${name}" (modules: ${catalog.map(item => item.name).join(', ')})`);
        if (info.core || modules.includes(name)) return;
        for (const dependency of info.dependsOn) visit(dependency, name);
        if (because !== null && !wanted.includes(name)) added.push({ name, because });
        modules.push(name);
    };
    wanted.forEach(name => visit(name, null));
    return { modules, added };
}

/** The enabled modules that need [name] (it cannot be turned off while there is one). */
export function dependentsOf(name: string, enabled: string[], catalog: ModuleInfo[]): string[] {
    return catalog.filter(info => enabled.includes(info.name) && info.dependsOn.includes(name)).map(info => info.name);
}

/** Whether [name] is on in the MODULES of [config] (core: always; a module the file does not name: its default). */
export function isEnabled(name: string, modulesConfig: Record<string, unknown>, catalog: ModuleInfo[]): boolean {
    const info = catalog.find(item => item.name === name);
    if (info?.core) return true;
    const written = Object.entries(modulesConfig).find(([key]) => key.toLowerCase() === name);
    return written ? written[1] === true : info?.enabledByDefault === true;
}

/** The result of `module enable|disable`: what changed and what to do next. */
export interface SwitchResult {
    lines: string[];
    changed: boolean;
}

/**
 * Turns [name] on (and what it needs) or off in the MODULES of the config file. Off is refused for a core module and for a
 * module another enabled module needs. The data of a module that is turned off stays (module purge deletes it).
 */
export function switchModule(configFile: string, name: string, on: boolean, catalog: ModuleInfo[]): SwitchResult {
    const info = catalog.find(item => item.name === name);
    if (!info) throw new Error(`There is no module "${name}" (modules: ${catalog.map(item => item.name).join(', ')})`);
    if (info.core) throw new Error(`The module "${name}" is core: it is always on`);
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const modules: Record<string, unknown> = { ...(config.MODULES ?? {}) };
    const enabledNow = () => catalog.filter(item => item.core || isEnabled(item.name, modules, catalog)).map(item => item.name);
    const lines: string[] = [];

    if (on) {
        const selection = withDependencies([name], catalog);
        const turned = selection.modules.filter(module => !isEnabled(module, modules, catalog));
        turned.forEach(module => { modules[module] = true; });
        selection.added.filter(item => turned.includes(item.name)).forEach(item => lines.push(`${item.name} is turned on too: ${item.because} needs it`));
        lines.push(turned.length === 0 ? `${name} is already on` : `Turned on: ${turned.join(', ')}`);
        if (turned.length > 0) lines.push('Restart the app, and run npm run setup (or npm run migration:run) so its tables are created. A running app that is not restarted answers 404 for it.');
        if (turned.length === 0) return { lines, changed: false };
        config.MODULES = modules;
    } else {
        if (!isEnabled(name, modules, catalog)) return { lines: [`${name} is already off`], changed: false };
        const needed = dependentsOf(name, enabledNow(), catalog);
        if (needed.length > 0) throw new Error(`Cannot turn off "${name}": ${needed.join(', ')} need${needed.length === 1 ? 's' : ''} it (turn ${needed.length === 1 ? 'that one' : 'those'} off first)`);
        modules[name] = false;
        config.MODULES = modules;
        lines.push(`Turned off: ${name}`);
        lines.push(`Its routes answer 404 and its jobs stop; its data stays. npm run module:purge -- ${name} deletes it (with a backup).`);
    }
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 4)}\n`);
    return { lines, changed: true };
}

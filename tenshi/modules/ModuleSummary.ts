import { AppConfig } from "tenshi/config/ConfigManager";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import type { ModuleStateRow } from "tenshi/modules/ModuleStateRepository";

/*
    What GET /app/modules answers: every module of the application and whether it works now, for the
    read-only Modules screen of the super admin (spec 130 of the web, step 1). The configuration of the
    project (MODULES of tenshi-config.json) is the only place that turns a module on or off: this list
    only shows it.
*/

/**
 * The state of a module now:
 *   on             it works
 *   off            MODULES turns it off (or it is off by default and MODULES does not name it)
 *   needs_restart  MODULES turns it on, but its tables and entities were not loaded at the start
 *   not_in_mode    it is on, but this kind of SaaS does not use it (organizations in single mode)
 */
export type ModuleState = "on" | "off" | "needs_restart" | "not_in_mode";

export interface ModuleSummary {
    /** The key in MODULES and in tenshi_modules ("webhooks") */
    name: string;
    /** What it is for, as the module declares it (in English; a front end may show its own texts) */
    description: string;
    /** Always on: MODULES cannot turn it off */
    core: boolean;
    state: ModuleState;
    /** The modules it needs while it is on */
    depends_on: string[];
    /** One of its tables has rows (the last time it was checked); false when the database never had it */
    has_data: boolean;
    /** When it was turned on (on) or off (off), as the database recorded it; null when unknown */
    since: string | null;
}

/** The summary of every module of [registry] under [config], with the rows of tenshi_modules in [states]. */
export function moduleSummaries(registry: ModuleRegistry, config: AppConfig, states: ReadonlyArray<ModuleStateRow>): ModuleSummary[] {
    const rows = new Map(states.map(row => [row.name, row]));
    return registry.list().map(definition => {
        const row = rows.get(definition.name);
        const state = stateOf(registry, config, definition.name, definition.core === true, definition.activeWhen);
        return {
            name: definition.name,
            description: definition.description,
            core: definition.core === true,
            state,
            depends_on: [...(definition.dependsOn ?? [])],
            has_data: row?.has_data === true,
            since: sinceOf(row, state),
        };
    });
}

function stateOf(registry: ModuleRegistry, config: AppConfig, name: string, core: boolean,
                 activeWhen: ((config: AppConfig) => boolean) | undefined): ModuleState {
    if (!core && !registry.enabledIn(config, name)) return "off";
    if (activeWhen && !activeWhen(config)) return "not_in_mode";
    if (!registry.isLoaded(name)) return "needs_restart";
    return "on";
}

function sinceOf(row: ModuleStateRow | undefined, state: ModuleState): string | null {
    if (row === undefined) return null;
    const date = state === "off" ? row.disabled_date : (row.enabled_date ?? row.installed_date);
    if (date === null || date === undefined) return null;
    const parsed = date instanceof Date ? date : new Date(date);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

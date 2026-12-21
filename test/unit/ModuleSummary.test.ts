import ConfigManager from '@TenshiJS/config/ConfigManager';
import { defineModule, TenshiModuleDefinition } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { moduleSummaries } from '@TenshiJS/modules/ModuleSummary';
import type { ModuleStateRow } from '@TenshiJS/modules/ModuleStateRepository';
import { configModule } from '@TenshiJS/builtin/config/ConfigModule';

/*
    GET /app/modules without a database: the state of each module (on, off, needs a restart, not in
    this kind of SaaS), core modules always on, and the dates of tenshi_modules (spec 130 of the web,
    step 1).
*/

const config = ConfigManager.getInstance().getConfig();
const withModules = (modules: Record<string, boolean>) => ({ ...config, MODULES: { ...modules } }) as any;

function sample(name: string, extra: Partial<TenshiModuleDefinition> = {}) {
    return defineModule({ name, version: '1.0.0', description: `the ${name} module`, ...extra });
}

function row(name: string, extra: Partial<ModuleStateRow> = {}): ModuleStateRow {
    return {
        name, version: '1.0.0', is_installed: true, is_enabled: true, has_data: false,
        installed_date: null, enabled_date: null, disabled_date: null, data_deleted_date: null, ...extra,
    };
}

describe('moduleSummaries', () => {
    const registry = new ModuleRegistry();
    registry.register(
        sample('base', { core: true }),
        sample('shop', { dependsOn: ['base'] }),
        sample('mail', { enabledByDefault: true }),
        sample('teams', { activeWhen: () => false }),
        sample('late'),
    );
    // The start loaded every module but "late", which MODULES turned on afterwards
    registry.markLoaded(['base', 'shop', 'mail', 'teams'], ['base', 'shop', 'mail', 'teams']);

    it('says on, off, needs_restart and not_in_mode', () => {
        const summaries = moduleSummaries(registry, withModules({ shop: true, mail: false, teams: true, late: true }), []);
        expect(Object.fromEntries(summaries.map(summary => [summary.name, summary.state]))).toEqual({
            base: 'on', shop: 'on', mail: 'off', teams: 'not_in_mode', late: 'needs_restart',
        });
    });

    it('keeps a core module on even when MODULES names it off, and lists what each one needs', () => {
        const summaries = moduleSummaries(registry, withModules({ base: false }), []);
        const base = summaries.find(summary => summary.name === 'base')!;
        expect(base).toMatchObject({ core: true, state: 'on', depends_on: [] });
        expect(summaries.find(summary => summary.name === 'shop')).toMatchObject({ core: false, state: 'off', depends_on: ['base'] });
        // Off by default and not named in MODULES
        expect(summaries.find(summary => summary.name === 'late')?.state).toBe('off');
    });

    it('takes since and has_data from tenshi_modules', () => {
        const on = new Date('2026-12-01T15:00:00.000Z');
        const off = new Date('2026-12-10T09:30:00.000Z');
        const summaries = moduleSummaries(registry, withModules({ shop: true, mail: false }), [
            row('shop', { enabled_date: on, has_data: true }),
            row('mail', { enabled_date: on, disabled_date: off }),
            row('base', { installed_date: on }),
        ]);
        expect(summaries.find(summary => summary.name === 'shop')).toMatchObject({ has_data: true, since: on.toISOString() });
        expect(summaries.find(summary => summary.name === 'mail')).toMatchObject({ has_data: false, since: off.toISOString() });
        // Never switched: the date it was installed
        expect(summaries.find(summary => summary.name === 'base')?.since).toBe(on.toISOString());
        expect(summaries.find(summary => summary.name === 'late')?.since).toBeNull();
    });

    it('is offered by the core module config, behind module.read', () => {
        expect(configModule.permissions?.map(permission => permission.key)).toContain('module.read');
        expect(configModule.routes?.()).toHaveLength(1);
    });
});

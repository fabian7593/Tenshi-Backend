import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import type { EventBus } from "tenshi/events/EventBus";
import type { TenshiEventMap } from "tenshi/events/TenshiEvents";
import type { JobQueue } from "tenshi/queue/JobQueue";
import type { PrivacyRegistry } from "tenshi/privacy/PrivacyRegistry";
import {
    ModuleEntity, ModuleEventBus, ModuleJobQueue, ModuleMcpPrompt, ModuleMcpTool, ModulePermission, TenancyMove, TenantRowOwner, TenshiModuleDefinition, tenantEntityOf,
} from "tenshi/modules/defineModule";
import type { DatasetDefinition } from "tenshi/reports/DatasetDefinition";
import type { UdcListDeclaration } from "tenshi/modules/UdcListDefinition";
import { tenancyProblems } from "tenshi/tenancy/Tenancy";
import { uploadsProblems } from "tenshi/uploads/UploadSettings";
import { embeddingsProblems } from "tenshi/embeddings/EmbeddingsSettings";
import { aiConfigProblems, paidModelProblems } from "tenshi/ai/AIConfig";
import { requiredConsentProblems } from "tenshi/privacy/RequiredConsents";
import { newsletterProblems } from "tenshi/privacy/NewsConsent";
import { personalPrivacyHandler } from "tenshi/privacy/PersonalRows";
import { languageProblems } from "tenshi/i18n/Languages";
import { receiptFontProblems } from "tenshi/payments/ReceiptFonts";

/*
    The modules of the application and their rules (see defineModule.ts for what a module declares).

      Desired state   MODULES of tenshi-config.json ("payments": true). A module it does not name
                      uses its enabledByDefault. The core modules are always on.
      Real state      the table tenshi_modules (ModuleStateRepository.ts): installed, version, dates
                      and whether it has data.

    Rules:
      - the app does not start when an enabled module needs one that is off or unknown (dependsOn);
      - a new configuration that turns off a module another enabled module needs is NOT applied
        (the hot reload keeps the configuration in use and says why);
      - turned off while running: its routes answer 404, its jobs skip their runs, its queue handlers
        stop taking jobs and its subscribers stop hearing events. Its data is never touched;
      - the entities and migrations of a module are loaded only when it is on or installed: the
        tables of a module that was never installed are never created. Turning one on for the first
        time needs `npm run setup` (or migration:run) and a restart; the start says so;
      - deleting the data of a module is a separate command (npm run module:purge, see ModuleData.ts).

    A module is "loaded" in this process when the connection of the start registered its entities
    and migrations; it is "active" while it is loaded and on.
*/

/** The start refuses a configuration of the modules that cannot work (the text says what to change). */
export class ModuleConfigurationError extends Error {
    constructor(public readonly problems: string[]) {
        super(`The modules cannot start: ${problems.join("; ")}.`);
        this.name = "ModuleConfigurationError";
    }
}

type Definition = Readonly<TenshiModuleDefinition>;

// The bus, the queue, the scheduler and the privacy registry of the application, loaded when they are
// first needed: this file is read by the configuration checks, before the database layer exists
function defaultEventBus(): EventBus<TenshiEventMap> {
    return require("tenshi/events/EventBus").eventBus;
}
function defaultJobQueue(): JobQueue {
    return require("tenshi/queue/JobQueue").jobQueue;
}
function defaultPrivacyRegistry(): PrivacyRegistry {
    return require("tenshi/privacy/PrivacyRegistry").privacyRegistry;
}

/** The value of MODULES.<name> in [config] (true / false), or undefined when it is not there. */
function switchIn(config: AppConfig | null | undefined, name: string): boolean | undefined {
    const value = (config as any)?.MODULES?.[name];
    return typeof value === "boolean" ? value : undefined;
}

export class ModuleRegistry {
    private readonly modules = new Map<string, Definition>();
    /** Set when the connection of the start loaded the modules (null before: nothing is filtered yet) */
    private loaded: Set<string> | null = null;
    private installed = new Set<string>();

    /** Adds the modules (one with the same name is replaced: registering twice is harmless). */
    register(...definitions: Definition[]): void {
        for (const definition of definitions) {
            if (!definition || typeof definition.name !== "string") {
                throw new Error("register() takes the modules made with defineModule()");
            }
            this.modules.set(definition.name, definition);
        }
    }

    /** Forgets every module and the state of the start (tests). */
    clear(): void {
        this.modules.clear();
        this.loaded = null;
        this.installed = new Set();
    }

    size(): number {
        return this.modules.size;
    }

    has(name: string): boolean {
        return this.modules.has(name);
    }

    get(name: string): Definition | null {
        return this.modules.get(name) ?? null;
    }

    /** Every module, in the order they were registered. */
    list(): Definition[] {
        return [...this.modules.values()];
    }

    //*************************************** */
    //   On, loaded, active
    //*************************************** */

    /** Whether [name] is on in [config]: core = always; else MODULES.<name>; else its enabledByDefault. */
    enabledIn(config: AppConfig | null | undefined, name: string): boolean {
        const definition = this.modules.get(name);
        if (definition?.core) return true;
        const value = switchIn(config, name);
        if (value !== undefined) return value;
        return definition?.enabledByDefault === true;
    }

    /** Whether [name] is on now (the configuration in use, read on every call). */
    isEnabled(name: string): boolean {
        return this.enabledIn(ConfigManager.getInstance().getConfig(), name);
    }

    /** Whether the connection of the start loaded the entities and migrations of [name]. */
    isLoaded(name: string): boolean {
        return this.loaded === null ? this.isEnabled(name) : this.loaded.has(name);
    }

    /**
     * Whether [name] works now: on, and loaded at start. A name the registry does not know (an app
     * that does not register its modules, a unit test) only follows MODULES.
     */
    isActive(name: string): boolean {
        if (!this.isEnabled(name)) return false;
        // A module that one setting turns on (the module organizations follows TENANCY.MODE)
        const activeWhen = this.modules.get(name)?.activeWhen;
        if (activeWhen && !activeWhen(ConfigManager.getInstance().getConfig())) return false;
        if (!this.modules.has(name) || this.loaded === null) return true;
        return this.loaded.has(name);
    }

    /** The modules installed in the database, as the start read them from tenshi_modules. */
    installedAtStart(): string[] {
        return [...this.installed];
    }

    /** The names loaded by the connection of the start (empty before the start). */
    loadedNames(): string[] {
        return this.loaded === null ? [] : [...this.loaded];
    }

    /** The connection of the start says what it loaded (TypeORMConnection calls it). */
    markLoaded(loaded: string[], installed: Iterable<string>): void {
        this.loaded = new Set(loaded);
        this.installed = new Set(installed);
    }

    /** Back to "not started" (the connection closed; tests). */
    resetLoaded(): void {
        this.loaded = null;
        this.installed = new Set();
    }

    //*************************************** */
    //   Rules of the configuration
    //*************************************** */

    /** What makes [config] impossible (empty = it can start). */
    problems(config: AppConfig): string[] {
        const problems: string[] = [];
        for (const definition of this.modules.values()) {
            if (!this.enabledIn(config, definition.name)) continue;
            for (const dependency of definition.dependsOn ?? []) {
                if (!this.modules.has(dependency)) {
                    problems.push(`the module "${definition.name}" needs "${dependency}", which the application does not register`);
                } else if (!this.enabledIn(config, dependency)) {
                    problems.push(`the module "${definition.name}" needs "${dependency}": set MODULES.${dependency} to true, or MODULES.${definition.name} to false`);
                }
            }
        }
        // Settings of the core that need a module
        if ((config as any)?.EMAIL?.USE_QUEUE === true && this.modules.has("queue") && !this.enabledIn(config, "queue")) {
            problems.push("EMAIL.USE_QUEUE needs the module \"queue\": set MODULES.queue to true, or EMAIL.USE_QUEUE to false");
        }
        // Two modules that are on cannot offer two MCP tools, or two datasets of the reports, with the same name
        const toolOwners = new Map<string, string>();
        const datasetOwners = new Map<string, string>();
        for (const definition of this.modules.values()) {
            if (!this.enabledIn(config, definition.name)) continue;
            for (const tool of definition.mcpTools ?? []) {
                const owner = toolOwners.get(tool.name);
                if (owner !== undefined) problems.push(`the modules "${owner}" and "${definition.name}" both offer the MCP tool "${tool.name}"`);
                toolOwners.set(tool.name, definition.name);
            }
            for (const dataset of definition.datasets ?? []) {
                const owner = datasetOwners.get(dataset.name);
                if (owner !== undefined) problems.push(`the modules "${owner}" and "${definition.name}" both open the dataset "${dataset.name}" to the reports`);
                datasetOwners.set(dataset.name, definition.name);
            }
        }
        // Single or multi-tenant (a typo never runs as single)
        problems.push(...tenancyProblems(config));
        // The languages of the people: only the ones Tenshi has texts for, and the default one among them
        problems.push(...languageProblems(config));
        // The fonts of the receipt PDF (Chinese and Japanese) must be readable files
        if (this.modules.has("payments") && this.enabledIn(config, "payments")) {
            problems.push(...receiptFontProblems(config));
        }
        // The consents every account must accept (the core module privacy is always on)
        problems.push(...requiredConsentProblems(config));
        // The news only for who says yes: their consent must exist and can never be one of those
        if (this.modules.has("email") && this.enabledIn(config, "email")) {
            problems.push(...newsletterProblems(config));
        }
        // The parts of a resumable upload with S3 are 5 MB at least
        if (this.modules.has("uploads") && this.enabledIn(config, "uploads")) {
            problems.push(...uploadsProblems(config));
        }
        // Every choice of the AI section is one of its values
        if (this.modules.has("ai") && this.enabledIn(config, "ai")) {
            problems.push(...aiConfigProblems(config.AI));
            // 3.1.2: a paid model sold with credits needs its price (never at a loss)
            if (this.modules.has("credits") && this.enabledIn(config, "credits")) problems.push(...paidModelProblems(config.AI));
        }
        // The provider of the embeddings must be able to work (the local model and its packages, or the module ai)
        if (this.modules.has("embeddings") && this.enabledIn(config, "embeddings")) {
            problems.push(...embeddingsProblems(config, name => this.enabledIn(config, name)));
        }
        return problems;
    }

    /** What is odd in [config] but does not stop the start (names only). */
    warnings(config: AppConfig): string[] {
        const warnings: string[] = [];
        const modules = (config as any)?.MODULES ?? {};
        for (const name of Object.keys(modules)) {
            const definition = this.modules.get(name);
            if (!definition) {
                warnings.push(`MODULES.${name} is not a module of this application (it is ignored)`);
            } else if (definition.core && modules[name] === false) {
                warnings.push(`MODULES.${name} is a core module: it is always on (false is ignored)`);
            }
        }
        // Payment providers ask for the terms and the privacy policy of the seller
        if (this.modules.has("billing") && this.enabledIn(config, "billing") && (config.PRIVACY?.REQUIRED_CONSENTS ?? []).length === 0) {
            warnings.push("MODULES.billing is on but PRIVACY.REQUIRED_CONSENTS is empty: payment providers ask for terms and a privacy policy, so list them (for example terms and privacy with the version of each text) and the registration will ask for them");
        }
        return warnings;
    }

    /** Throws ModuleConfigurationError when [config] cannot start. */
    assertConfiguration(config: AppConfig): void {
        const problems = this.problems(config);
        if (problems.length > 0) {
            throw new ModuleConfigurationError(problems);
        }
    }

    /**
     * The changed keys of a reload that need a restart: a module turned on that this process did
     * not load at start ("MODULES.payments"). Its routes, entities and tables do not exist here yet.
     */
    restartNeeded(changedKeys: string[], next: AppConfig): string[] {
        if (this.loaded === null) return [];
        return changedKeys.filter(key => {
            const match = /^MODULES\.([^.]+)$/.exec(key);
            return match !== null && this.modules.has(match[1]) && this.enabledIn(next, match[1]) && !this.loaded!.has(match[1]);
        });
    }

    //*************************************** */
    //   What the connection loads
    //*************************************** */

    /**
     * The modules whose entities and migrations are loaded: the core ones, the enabled ones and the
     * installed ones (an installed module that is off keeps its entities: its data still exists and
     * the privacy export and erasure still reach it). Dependencies come first.
     */
    modulesToLoad(config: AppConfig, installed: Iterable<string> = []): Definition[] {
        const wanted = new Set<string>(installed);
        for (const definition of this.modules.values()) {
            if (this.enabledIn(config, definition.name)) wanted.add(definition.name);
        }
        const ordered: Definition[] = [];
        const visiting = new Set<string>();
        const visit = (name: string) => {
            const definition = this.modules.get(name);
            if (!definition || ordered.includes(definition) || visiting.has(name)) return;
            visiting.add(name);
            for (const dependency of definition.dependsOn ?? []) {
                if (wanted.has(dependency)) visit(dependency);
            }
            ordered.push(definition);
        };
        for (const definition of this.modules.values()) {
            if (wanted.has(definition.name)) visit(definition.name);
        }
        return ordered;
    }

    entitiesOf(definitions: Definition[]): ModuleEntity[] {
        return [...new Set(definitions.flatMap(definition => definition.entities ?? []))];
    }

    migrationDirectoriesOf(definitions: Definition[]): string[] {
        return [...new Set(definitions.flatMap(definition => definition.migrations ?? []))];
    }

    //*************************************** */
    //   What the modules declare (phase A2 seeds the roles from here)
    //*************************************** */

    /** The permissions of every module, with the module that declares them. */
    permissions(): Array<ModulePermission & { declaredBy: string; tenant: boolean }> {
        return this.list().flatMap(definition => (definition.permissions ?? []).map(permission =>
            ({ ...permission, declaredBy: definition.name, tenant: (definition.tenantEntities ?? []).length > 0 })));
    }

    /** The audited actions of every module (sorted, without repeats). */
    auditedActions(): string[] {
        return [...new Set(this.list().flatMap(definition => definition.auditedActions ?? []))].sort();
    }

    /**
     * The tenant entities of every registered module, with their tenant column (multi-tenant, see
     * tenshi/tenancy/TenantEntities.ts). A declaration counts whether the module is on or not: it says
     * where the rows of that table belong.
     */
    tenantEntities(): Array<{ entity: ModuleEntity; column: string; ownedBy?: TenantRowOwner; declaredBy: string }> {
        return this.list().flatMap(definition => (definition.tenantEntities ?? [])
            .map(item => ({ ...tenantEntityOf(item), declaredBy: definition.name })));
    }

    /** The entities of every registered module whose rows belong to a person (their user_id), on or off: it says whose the rows are. */
    personalEntities(): ModuleEntity[] {
        return this.list().flatMap(definition => definition.personalEntities ?? []);
    }

    /** What each module rewrites itself when the data moves between single and multi-tenant mode (defineModule tenancyMoved). */
    tenancyMoves(): Array<{ module: string; run: (move: TenancyMove) => Promise<number> }> {
        return this.list().flatMap(definition => definition.tenancyMoved ? [{ module: definition.name, run: definition.tenancyMoved }] : []);
    }

    /**
     * The MCP tools of the modules that are active now (a tool of a module that is off is not
     * offered: its route answers 404), with the module that declares each one.
     */
    mcpTools(): Array<ModuleMcpTool & { declaredBy: string }> {
        return this.list().filter(definition => this.isActive(definition.name))
            .flatMap(definition => (definition.mcpTools ?? []).map(tool => ({ ...tool, declaredBy: definition.name })));
    }

    /** The MCP prompts of the modules that are active now, with the module that declares each one. */
    mcpPrompts(): Array<ModuleMcpPrompt & { declaredBy: string }> {
        return this.list().filter(definition => this.isActive(definition.name))
            .flatMap(definition => (definition.mcpPrompts ?? []).map(prompt => ({ ...prompt, declaredBy: definition.name })));
    }

    /** 3.1.25: the data the modules that are active now open to the reports (see tenshi/reports). */
    datasets(): DatasetDefinition[] {
        return this.list().filter(definition => this.isActive(definition.name)).flatMap(definition => definition.datasets ?? []);
    }

    /** The UDC types of the modules that are active now (sorted, without repeats). */
    udcTypes(): string[] {
        return [...new Set(this.list().filter(definition => this.isActive(definition.name))
            .flatMap(definition => definition.udcTypes ?? []))].sort();
    }

    /** The lists with a name and options that the modules that are active now declare. */
    udcLists(): UdcListDeclaration[] {
        return this.list().filter(definition => this.isActive(definition.name)).flatMap(definition => definition.udcLists ?? []);
    }

    //*************************************** */
    //   Jobs, queue handlers, subscribers and privacy handlers (only while the module is on)
    //*************************************** */

    /** The event bus as a module sees it: every subscriber only runs while the module is active. */
    busFor(name: string, bus: EventBus<TenshiEventMap> = defaultEventBus()): ModuleEventBus {
        const isActive = () => this.isActive(name);
        return {
            on: ((event: any, handler: any, options: any = {}) => bus.on(event, handler, { ...options, isActive })) as ModuleEventBus["on"],
            onDurable: ((event: any, handler: any, options: any) => bus.onDurable(event, handler, { ...options, isActive })) as ModuleEventBus["onDurable"],
            off: ((event: any, subscriberName: string) => bus.off(event, subscriberName)) as ModuleEventBus["off"],
        };
    }

    /** The durable queue as a module sees it: its job types are only taken while the module is active. */
    queueFor(name: string, queue: JobQueue = defaultJobQueue()): ModuleJobQueue {
        const isActive = () => this.isActive(name);
        return {
            register: ((type: string, handler: any, options: any = {}) => queue.register(type, handler, { ...options, isActive })) as ModuleJobQueue["register"],
        };
    }

    /**
     * Registers the subscribers, the queue handlers and the privacy handlers of the loaded modules.
     * Safe to call more than once (every subscriber and handler has a fixed name). The privacy
     * handlers of an installed module that is off stay: its data still belongs to the users.
     */
    registerReactions(bus: EventBus<TenshiEventMap> = defaultEventBus(), queue: JobQueue = defaultJobQueue(),
                      privacy: PrivacyRegistry = defaultPrivacyRegistry()): void {
        for (const definition of this.list()) {
            if (!this.isLoaded(definition.name)) continue;
            definition.onLoad?.();
            definition.subscribers?.(this.busFor(definition.name, bus));
            definition.queueHandlers?.(this.queueFor(definition.name, queue));
            // Before the ones the module wrote: one of them with the name of the module takes its place
            if ((definition.personalEntities ?? []).length > 0) {
                privacy.register(personalPrivacyHandler(definition.name, definition.personalEntities!));
            }
            for (const handler of definition.privacy ?? []) {
                privacy.register(handler);
            }
        }
    }

    /** Registers the scheduled jobs of the loaded modules; each run is skipped while its module is off. */
    registerJobs(): void {
        const { registerJob, listJobs } = require("tenshi/jobs/JobScheduler");
        const registered = new Set<string>(listJobs().map((job: { name: string }) => job.name));
        for (const definition of this.list()) {
            if (!this.isLoaded(definition.name)) continue;
            for (const job of definition.jobs ?? []) {
                if (registered.has(job.name)) continue;
                registerJob({
                    name: job.name,
                    cron: job.cron,
                    handler: async () => {
                        if (!this.isActive(definition.name)) return;
                        await job.handler();
                    },
                });
                registered.add(job.name);
            }
        }
    }
}

/** The modules of the application (src/appModules.ts registers the built-in ones). */
export const moduleRegistry = new ModuleRegistry();

/** Whether the module [name] is on in the configuration in use (core modules: always). */
export function isModuleEnabled(name: string): boolean {
    return moduleRegistry.isEnabled(name);
}

/** Whether the module [name] works now: on, and loaded at start (see ModuleRegistry.isActive). */
export function isModuleActive(name: string): boolean {
    return moduleRegistry.isActive(name);
}

/** Whether the connection of the start loaded the entities and tables of the module [name]. */
export function isModuleLoaded(name: string): boolean {
    return moduleRegistry.isLoaded(name);
}

/** Whether the module [name] is on in [config] (StartupGuard and the reload check a new configuration). */
export function isModuleEnabledIn(config: AppConfig, name: string): boolean {
    return moduleRegistry.enabledIn(config, name);
}

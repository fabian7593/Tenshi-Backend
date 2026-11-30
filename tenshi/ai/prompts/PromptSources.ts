import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { cacheNamespace, NamespaceOptions } from "tenshi/cache/CacheFactory";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { systemContext } from "tenshi/events/EventContext";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import { loadPromptSeeds, PromptSeed } from "tenshi/ai/prompts/PromptFiles";
import { isIntact, PromptRepository, StoredPromptVersion, storedVersionOf } from "tenshi/ai/prompts/PromptRepository";
import { PromptError } from "tenshi/ai/prompts/PromptTemplate";

/*
    Where the registry of prompts reads a prompt (Adapter + Factory, like the providers of the AI):

      DatabasePromptSource   the tables of the module prompts (when it is on and the database is
                             connected): the active version, the A/B experiment, any version by number;
      FilePromptSource       the seed files of the project in memory (no module prompts, no database:
                             unit tests, scripts, a CI without database): one version, number 0.

    promptSource() picks one per call. A key the database does not have yet (a new file before the
    next start seeds it) is read from the files.

    The database source keeps what it read in the cache namespace "prompts" for AI.PROMPTS.CACHE_SECONDS
    (a change of the admin clears it in every process: invalidatePromptCache). It checks the hash of
    every version it gives (OWASP LLM04): a row changed by hand outside Tenshi is refused, audited as a
    security event, and the call fails instead of using a poisoned prompt.
*/

/** A prompt as the registry decides which version answers. */
export interface PromptState {
    key: string;
    description: string | null;
    active: StoredPromptVersion | null;
    experiment: { version: StoredPromptVersion; percent: number; flag: string | null } | null;
    origin: "database" | "file";
}

export interface IPromptSource {
    readonly name: "database" | "file";
    /** The prompt [key] with its active version and its experiment (null: this source does not have it) */
    state(key: string): Promise<PromptState | null>;
    /** The version [version] of [key], whatever its state (null: there is none) */
    version(key: string, version: number): Promise<StoredPromptVersion | null>;
}

/** The namespace of the cache of the prompts (a stamp: every process of a cluster forgets together). */
export const PROMPTS_CACHE_STAMP = "cache:prompts" as const;
export const PROMPTS_CACHE_OPTIONS: NamespaceOptions = { stamp: PROMPTS_CACHE_STAMP };

/** What [loader] reads, kept AI.PROMPTS.CACHE_SECONDS (0: read every time). */
function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const seconds = ConfigManager.getInstance().getConfig().AI.PROMPTS.CACHE_SECONDS;
    return seconds > 0 ? cacheNamespace("prompts", PROMPTS_CACHE_OPTIONS).wrap(key, seconds, loader) : loader();
}

/** The versions already reported as changed outside Tenshi (one audit row per version and process). */
const reportedTampering = new Set<number>();

/** The version when its row is intact; PromptError "integrity" (and a security audit) when it is not. */
async function intact(key: string, version: StoredPromptVersion): Promise<StoredPromptVersion> {
    if (isIntact(version)) return version;
    if (version.id !== null && !reportedTampering.has(version.id)) {
        reportedTampering.add(version.id);
        await recordAudit({
            action: "ai_prompt.integrity_failed", entity: "ai_prompt_version", entityId: version.id, security: true, context: systemContext(),
            changes: { key, version: version.version, reason: "the content does not match its hash: the row was changed outside Tenshi" },
        });
        debuggingMessage(`The prompt ${key} v${version.version} was changed outside Tenshi: it is refused (OWASP LLM04)`);
    }
    throw new PromptError("integrity", `The version ${version.version} of the prompt "${key}" was changed outside Tenshi and is refused: publish a new version`);
}

export class DatabasePromptSource implements IPromptSource {
    readonly name = "database" as const;

    private repository(): PromptRepository {
        return new PromptRepository(Database.current()!.manager);
    }

    async state(key: string): Promise<PromptState | null> {
        const state = await cached<PromptState | { missing: true }>(`state:${key}`, async () => {
            const repository = this.repository();
            const prompt = await repository.findPrompt(key);
            if (prompt === null) return { missing: true };
            const [active, experiment] = await Promise.all([
                repository.findVersionById(prompt.active_version_id), repository.findVersionById(prompt.experiment_version_id),
            ]);
            return {
                key, description: prompt.description, origin: "database",
                active: active ? storedVersionOf(active) : null,
                experiment: experiment ? { version: storedVersionOf(experiment), percent: Number(prompt.experiment_percent ?? 0), flag: prompt.experiment_flag ?? null } : null,
            };
        });
        if ("missing" in state) return null;
        if (state.active) await intact(key, state.active);
        if (state.experiment) await intact(key, state.experiment.version);
        return state;
    }

    async version(key: string, version: number): Promise<StoredPromptVersion | null> {
        const found = await cached<StoredPromptVersion | { missing: true }>(`version:${key}:${version}`, async () => {
            const repository = this.repository();
            const prompt = await repository.findPrompt(key);
            const row = prompt === null ? null : await repository.findVersion(prompt.id, version);
            return row === null ? { missing: true } : storedVersionOf(row);
        });
        return "missing" in found ? null : intact(key, found);
    }
}

/** A seed file as a version of the registry without the database (number 0, always active). */
function fileVersion(seed: PromptSeed): StoredPromptVersion {
    return {
        id: null, version: 0, template: seed.template, variables: seed.variables, model: seed.model, temperature: seed.temperature,
        outputSchema: seed.outputSchema, status: "published", contentHash: seed.contentHash,
    };
}

export class FilePromptSource implements IPromptSource {
    readonly name = "file" as const;
    private seeds: Map<string, PromptSeed> | null = null;

    /** The seed files (read on first use; resetPromptRegistry() reads them again). */
    private all(): Map<string, PromptSeed> {
        if (this.seeds === null) {
            this.seeds = new Map(loadPromptSeeds().map(seed => [seed.key, seed]));
        }
        return this.seeds;
    }

    async state(key: string): Promise<PromptState | null> {
        const seed = this.all().get(key);
        return seed ? { key, description: seed.description, active: fileVersion(seed), experiment: null, origin: "file" } : null;
    }

    async version(key: string, version: number): Promise<StoredPromptVersion | null> {
        const seed = this.all().get(key);
        return seed && version === 0 ? fileVersion(seed) : null;
    }
}

let files = new FilePromptSource();
const database = new DatabasePromptSource();

/** Whether the registry reads the database now (the module prompts on and the database connected). */
export function promptsInDatabase(): boolean {
    return isModuleActive("prompts") && Database.current() !== null;
}

/** The sources to read, in order: the database (when it is used) and the seed files. */
export function promptSources(): IPromptSource[] {
    return promptsInDatabase() ? [database, files] : [files];
}

/** Forgets what the processes of the cluster keep of the prompts (after a change of the admin or a seed). */
export async function invalidatePromptCache(): Promise<void> {
    try {
        await cacheNamespace("prompts", PROMPTS_CACHE_OPTIONS).clear();
    } catch (error: any) {
        debuggingMessage(`The cache of the prompts was not cleared: ${String(error?.message ?? error)}`);
    }
}

/** Reads the seed files again and forgets the reported versions (tests, and a change of AI.PROMPTS.SEED_DIRS). */
export function resetPromptSources(): void {
    files = new FilePromptSource();
    reportedTampering.clear();
}

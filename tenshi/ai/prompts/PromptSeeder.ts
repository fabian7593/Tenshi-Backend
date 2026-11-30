import { DataSource, EntityManager } from "typeorm";
import { AiPrompt } from "tenshi/entity/AiPrompt";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { loadPromptSeeds, PromptSeed } from "tenshi/ai/prompts/PromptFiles";
import { PromptRepository } from "tenshi/ai/prompts/PromptRepository";
import { PROMPTS_CACHE_OPTIONS, PROMPTS_CACHE_STAMP } from "tenshi/ai/prompts/PromptSources";
import { cacheNamespace } from "tenshi/cache/CacheFactory";
import { bumpStamp } from "tenshi/cache/VersionStamps";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    The seed files of the project in the database (module prompts). It runs at every start
    (and in npm run setup), maybe in several processes at once, so it only ADDS:

      - a key the database does not have: the prompt and its version 1, published and active;
      - a file whose content (template, model, temperature, schema) is already a version: nothing;
      - a file with a new content: a new version. It is published and activated only while the prompt
        is managed by its file (its active version came from a file and it has no A/B experiment);
        when an admin published a version of their own, the file becomes a draft for them to review.

    A published version is never changed: a new file is always a new version, and a rollback
    (POST /prompts/:key/rollback) goes back to the one before it. A seeded version says so (source
    "seed", no author): its history is the one of the file in the repository, so it is not audited.
*/

/** What one seeding did. */
export interface PromptSeedResult {
    /** "<key> v<version> (published|draft)" of every version written */
    created: string[];
    unchanged: number;
}

/** The prompt of [seed] with its row locked, created when it is missing (another process may create it at the same moment). */
async function promptFor(repository: PromptRepository, seed: PromptSeed): Promise<AiPrompt> {
    const existing = await repository.findPrompt(seed.key, true);
    if (existing !== null) return existing;
    try {
        return await repository.insertPrompt({ key: seed.key, description: seed.description, user_id: null });
    } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        // Another process created it first: lock its row and go on
        return (await repository.findPrompt(seed.key, true))!;
    }
}

/** Writes what [seed] adds (see the top), in the transaction of [manager]. Returns the line of the version written, or null. */
export async function seedOnePrompt(manager: EntityManager, seed: PromptSeed): Promise<string | null> {
    const repository = new PromptRepository(manager);
    const prompt = await promptFor(repository, seed);
    const versions = await repository.versionsOf(prompt.id);
    if (versions.some(version => version.content_hash === seed.contentHash)) return null;

    const active = versions.find(version => version.id === prompt.active_version_id) ?? null;
    const managedByFile = (active === null || active.source === "seed") && prompt.experiment_version_id === null;
    const version = await repository.insertVersion(prompt.id, {
        template: seed.template, variables: JSON.stringify(seed.variables), model: seed.model, temperature: seed.temperature,
        output_schema: seed.outputSchema === null ? null : JSON.stringify(seed.outputSchema), notes: seed.notes,
        status: managedByFile ? "published" : "draft", source: "seed", content_hash: seed.contentHash,
        created_by: null, published_by: null, published_date: managedByFile ? new Date() : null,
    });
    if (managedByFile) {
        await repository.updatePrompt(prompt.id, { active_version_id: version.id, previous_version_id: active?.id ?? null });
    }
    if (prompt.description === null && seed.description !== null) {
        await repository.updatePrompt(prompt.id, { description: seed.description });
    }
    return `${seed.key} v${version.version} (${version.status})`;
}

/** Writes the seed files of [seeds] (default: every prompt file of the project) in the database. */
export async function seedPrompts(dataSource: DataSource, seeds: PromptSeed[] = loadPromptSeeds()): Promise<PromptSeedResult> {
    const result: PromptSeedResult = { created: [], unchanged: 0 };
    for (const seed of seeds) {
        // One transaction per prompt: its row stays locked while its versions are compared and written
        const line = await dataSource.transaction(manager => seedOnePrompt(manager, seed));
        if (line === null) result.unchanged++;
        else result.created.push(line);
    }
    if (result.created.length > 0) {
        // It runs while the connection starts: the stamp is moved with this data source (the other
        // processes of a cluster forget their copy), and this process empties its own
        try {
            await bumpStamp(PROMPTS_CACHE_STAMP, dataSource.manager);
            await cacheNamespace("prompts", PROMPTS_CACHE_OPTIONS).invalidateLocal();
        } catch (error: any) {
            debuggingMessage(`The cache of the prompts was not cleared after the seeds: ${String(error?.message ?? error)}`);
        }
    }
    return result;
}

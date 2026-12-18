import { EntityManager } from "typeorm";
import { config } from "@TenshiJS/index";
import { AiPrompt } from "@TenshiJS/entity/AiPrompt";
import { AiPromptVersion } from "@TenshiJS/entity/AiPromptVersion";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { isDuplicateKeyError } from "@TenshiJS/queue/JobRepository";
import { checkPromptContent, parseJsonColumn, promptContentHash } from "@TenshiJS/ai/prompts/PromptContent";
import { PromptRepository } from "@TenshiJS/ai/prompts/PromptRepository";
import { prompts, RenderedPrompt } from "@TenshiJS/ai/prompts/PromptRegistry";
import { invalidatePromptCache } from "@TenshiJS/ai/prompts/PromptSources";
import { PromptError, PromptValues } from "@TenshiJS/ai/prompts/PromptTemplate";
import { ExperimentInput, VersionInput } from "@TenshiJS/builtin/prompts/validations/PromptValidations";

/*
    The admin side of the registry of prompts (module prompts). The rules:

      - a prompt is a key; its versions are numbered 1, 2, 3... in the order they are created;
      - a draft is edited as often as needed; a PUBLISHED VERSION IS NEVER EDITED (409): to change it,
        create a new version and publish it;
      - publishing makes the version the active one (unless activate is false); the one before is kept
        as the previous version, and POST /rollback goes back to it in one step (and stops an A/B test);
      - an A/B test sends a part of the calls to a published version B: a percent of the users, or the
        users a feature flag of FEATURE_FLAGS is on for. Activating, rolling back or stopping ends it;
      - the active version and the version B cannot be archived.

    Every change is one transaction with the row of the prompt locked (two admins never cross) and one
    row of the audit trail (always written: the module declares them); after the commit the cache of the
    prompts is cleared in every process.
*/

export class PromptAdminService {

    /** The prompt [key] with its row locked (PromptError "not_found" when it does not exist). */
    private async locked(repository: PromptRepository, key: string): Promise<AiPrompt> {
        const prompt = await repository.findPrompt(key, true);
        if (prompt === null) throw new PromptError("not_found", `The prompt "${key}" does not exist`);
        return prompt;
    }

    /** Version [number] of [prompt] (PromptError "not_found" when it does not exist). */
    private async versionOf(repository: PromptRepository, prompt: AiPrompt, number: number): Promise<AiPromptVersion> {
        const version = await repository.findVersion(prompt.id, number);
        if (version === null) throw new PromptError("not_found", `The prompt "${prompt.key}" has no version ${number}`);
        return version;
    }

    /** Runs [work] on the locked prompt [key] in one transaction, audits it, and clears the cache after the commit. */
    private async change<T>(key: string, work: (repository: PromptRepository, prompt: AiPrompt, manager: EntityManager) => Promise<T>): Promise<T> {
        const result = await withTransaction(async (manager) => {
            const repository = new PromptRepository(manager);
            return work(repository, await this.locked(repository, key), manager);
        });
        await invalidatePromptCache();
        return result;
    }

    private audit(manager: EntityManager, action: string, prompt: AiPrompt, changes: Record<string, unknown>, context: EventContext): Promise<void> {
        return recordAudit({ action, entity: "ai_prompt", entityId: prompt.id, changes: { key: prompt.key, ...changes }, context }, manager);
    }

    //*************************************** */
    //   Reading
    //*************************************** */

    async list(page: number, size: number): Promise<{ rows: AiPrompt[]; versions: Map<number, AiPromptVersion>; total: number }> {
        return withTransaction(async (manager) => {
            const repository = new PromptRepository(manager);
            const { rows, total } = await repository.page(page, size);
            const ids = rows.flatMap(row => [row.active_version_id, row.previous_version_id, row.experiment_version_id]).filter((id): id is number => id !== null);
            return { rows, versions: await repository.versionsByIds(ids), total };
        });
    }

    /** 3.2.3: names says who wrote and published each version (the accounts that have a name). */
    async get(key: string): Promise<{ prompt: AiPrompt; versions: AiPromptVersion[]; names: Map<string, string> }> {
        return withTransaction(async (manager) => {
            const repository = new PromptRepository(manager);
            const prompt = await repository.findPrompt(key);
            if (prompt === null) throw new PromptError("not_found", `The prompt "${key}" does not exist`);
            const versions = await repository.versionsOf(prompt.id);
            return { prompt, versions, names: await this.namesOf(manager, versions.flatMap(version => [version.created_by, version.published_by])) };
        });
    }

    private async namesOf(manager: EntityManager, userIds: Array<string | null>): Promise<Map<string, string>> {
        const ids = [...new Set(userIds.filter((id): id is string => id !== null && id !== ""))];
        if (ids.length === 0) return new Map();
        const rows: Array<{ id: string; name: string }> = await manager.query("SELECT id, TRIM(CONCAT_WS(' ', first_name, last_name)) AS name FROM users WHERE id IN (?)", [ids]);
        return new Map(rows.filter(row => row.name !== "").map(row => [String(row.id), row.name]));
    }

    /** The prompt rendered with [values] (the active version, or [version]); no model is called. */
    render(key: string, values: PromptValues, version: number | null, userId: string): Promise<RenderedPrompt> {
        return prompts.get(key).render(values, { userId, version });
    }

    //*************************************** */
    //   Prompts
    //*************************************** */

    async create(input: { key: string; description: string | null }, context: EventContext): Promise<AiPrompt> {
        try {
            return await withTransaction(async (manager) => {
                const repository = new PromptRepository(manager);
                if (await repository.findPrompt(input.key) !== null) {
                    throw new PromptError("conflict", `The prompt "${input.key}" already exists: add a version with POST /prompts/${input.key}/versions`);
                }
                const prompt = await repository.insertPrompt({ key: input.key, description: input.description, user_id: context.actorId });
                await this.audit(manager, "ai_prompt.created", prompt, { description: input.description }, context);
                return prompt;
            });
        } catch (error) {
            if (isDuplicateKeyError(error)) throw new PromptError("conflict", `The prompt "${input.key}" already exists`);
            throw error;
        }
    }

    async update(key: string, description: string | null, context: EventContext): Promise<void> {
        await this.change(key, async (repository, prompt, manager) => {
            await repository.updatePrompt(prompt.id, { description });
            await this.audit(manager, "ai_prompt.updated", prompt, { description }, context);
        });
    }

    //*************************************** */
    //   Versions
    //*************************************** */

    /** A new draft of [key]. */
    async addVersion(key: string, input: VersionInput, context: EventContext): Promise<AiPromptVersion> {
        const content = checkPromptContent(input);
        return this.change(key, async (repository, prompt, manager) => {
            const version = await repository.insertVersion(prompt.id, {
                template: content.template, variables: JSON.stringify(content.variables), model: content.model, temperature: content.temperature,
                output_schema: content.outputSchema === null ? null : JSON.stringify(content.outputSchema), notes: input.notes ?? null,
                status: "draft", source: "admin", content_hash: promptContentHash(content), created_by: context.actorId,
            });
            await this.audit(manager, "ai_prompt_version.created", prompt, { version: version.version, variables: content.variables.map(v => v.name) }, context);
            return version;
        });
    }

    /** Changes a draft; a published or archived version is never edited (409). */
    async editDraft(key: string, number: number, input: VersionInput, context: EventContext): Promise<AiPromptVersion> {
        return this.change(key, async (repository, prompt, manager) => {
            const version = await this.versionOf(repository, prompt, number);
            if (version.status !== "draft") {
                throw new PromptError("conflict", `The version ${number} of "${key}" is ${version.status}: a published version is never edited, create a new version`);
            }
            const content = checkPromptContent({
                template: input.template ?? version.template,
                model: input.model !== undefined ? input.model : version.model,
                temperature: input.temperature !== undefined ? input.temperature : version.temperature,
                outputSchema: input.outputSchema !== undefined ? input.outputSchema : parseJsonColumn(version.output_schema),
            });
            const changes: Partial<AiPromptVersion> = {
                template: content.template, variables: JSON.stringify(content.variables), model: content.model, temperature: content.temperature,
                output_schema: content.outputSchema === null ? null : JSON.stringify(content.outputSchema), content_hash: promptContentHash(content),
                ...(input.notes !== undefined ? { notes: input.notes } : {}),
            };
            await repository.updateVersion(version.id, changes);
            await this.audit(manager, "ai_prompt_version.updated", prompt, { version: number, fields: Object.keys(input) }, context);
            return Object.assign(version, changes);
        });
    }

    /** A draft becomes published (and, by default, the active version). */
    async publish(key: string, number: number, activate: boolean, context: EventContext): Promise<void> {
        await this.change(key, async (repository, prompt, manager) => {
            const version = await this.versionOf(repository, prompt, number);
            if (version.status !== "draft") {
                throw new PromptError("conflict", `The version ${number} of "${key}" is already ${version.status}`);
            }
            await repository.updateVersion(version.id, { status: "published", published_by: context.actorId, published_date: new Date() });
            if (activate) await this.makeActive(repository, prompt, version);
            await this.audit(manager, "ai_prompt_version.published", prompt, { version: number, activated: activate }, context);
        });
    }

    /** A published version that is not in use leaves the lists of candidates. */
    async archive(key: string, number: number, context: EventContext): Promise<void> {
        await this.change(key, async (repository, prompt, manager) => {
            const version = await this.versionOf(repository, prompt, number);
            if (version.status !== "published") {
                throw new PromptError("conflict", `Only a published version can be archived (the version ${number} is ${version.status})`);
            }
            if (version.id === prompt.active_version_id || version.id === prompt.experiment_version_id) {
                throw new PromptError("conflict", `The version ${number} of "${key}" is in use (active or in the A/B test): activate another one first`);
            }
            await repository.updateVersion(version.id, { status: "archived" });
            if (prompt.previous_version_id === version.id) await repository.updatePrompt(prompt.id, { previous_version_id: null });
            await this.audit(manager, "ai_prompt_version.archived", prompt, { version: number }, context);
        });
    }

    //*************************************** */
    //   Which version answers
    //*************************************** */

    /** [version] becomes the active one; the active one becomes the previous one; an A/B test ends. */
    private async makeActive(repository: PromptRepository, prompt: AiPrompt, version: AiPromptVersion): Promise<void> {
        if (prompt.active_version_id === version.id) return;
        await repository.updatePrompt(prompt.id, {
            active_version_id: version.id, previous_version_id: prompt.active_version_id,
            experiment_version_id: null, experiment_percent: 0, experiment_flag: null,
        });
    }

    async activate(key: string, number: number, context: EventContext): Promise<void> {
        await this.change(key, async (repository, prompt, manager) => {
            const version = await this.versionOf(repository, prompt, number);
            if (version.status !== "published") {
                throw new PromptError("conflict", `Only a published version can be active (the version ${number} is ${version.status})`);
            }
            const from = (await repository.findVersionById(prompt.active_version_id))?.version ?? null;
            await this.makeActive(repository, prompt, version);
            await this.audit(manager, "ai_prompt.activated", prompt, { from, to: number }, context);
        });
    }

    /** One step back: the previous version is the active one again (and an A/B test ends). */
    async rollback(key: string, context: EventContext): Promise<number> {
        return this.change(key, async (repository, prompt, manager) => {
            const previous = await repository.findVersionById(prompt.previous_version_id);
            if (previous === null) {
                throw new PromptError("conflict", `The prompt "${key}" has no previous version to go back to`);
            }
            const from = (await repository.findVersionById(prompt.active_version_id))?.version ?? null;
            await repository.updatePrompt(prompt.id, {
                active_version_id: previous.id, previous_version_id: null,
                experiment_version_id: null, experiment_percent: 0, experiment_flag: null,
            });
            await this.audit(manager, "ai_prompt.rolled_back", prompt, { from, to: previous.version }, context);
            return previous.version;
        });
    }

    /** An A/B test: [input.version] (published, not the active one) for a percent of the users or a feature flag. */
    async startExperiment(key: string, input: ExperimentInput, context: EventContext): Promise<void> {
        if (input.flag !== null && config.FEATURE_FLAGS[input.flag] === undefined) {
            throw new PromptError("invalid", `There is no feature flag "${input.flag}" in FEATURE_FLAGS`);
        }
        await this.change(key, async (repository, prompt, manager) => {
            const version = await this.versionOf(repository, prompt, input.version);
            if (version.status !== "published") {
                throw new PromptError("conflict", `The version B of an A/B test must be published (the version ${input.version} is ${version.status})`);
            }
            if (version.id === prompt.active_version_id) {
                throw new PromptError("conflict", `The version ${input.version} is already the active one`);
            }
            await repository.updatePrompt(prompt.id, { experiment_version_id: version.id, experiment_percent: input.flag === null ? input.percent : 0, experiment_flag: input.flag });
            await this.audit(manager, "ai_prompt.experiment_started", prompt, { version: input.version, percent: input.flag === null ? input.percent : null, flag: input.flag }, context);
        });
    }

    async stopExperiment(key: string, context: EventContext): Promise<void> {
        await this.change(key, async (repository, prompt, manager) => {
            if (prompt.experiment_version_id === null) {
                throw new PromptError("conflict", `The prompt "${key}" has no A/B test running`);
            }
            await repository.updatePrompt(prompt.id, { experiment_version_id: null, experiment_percent: 0, experiment_flag: null });
            await this.audit(manager, "ai_prompt.experiment_stopped", prompt, {}, context);
        });
    }
}

import { EntityManager } from "typeorm";
import { AiPrompt } from "tenshi/entity/AiPrompt";
import { AiPromptVersion } from "tenshi/entity/AiPromptVersion";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { parseJsonColumn, promptContentHash } from "tenshi/ai/prompts/PromptContent";
import { TemplateVariable } from "tenshi/ai/prompts/PromptTemplate";

/*
    The reads and writes of the tables of the registry of prompts (ai_prompts, ai_prompt_versions), with
    the EntityManager of the caller: the admin service and the seeder run them inside their transaction
    (the row of the prompt locked, so two changes of one prompt never cross), the registry reads them.
*/

/** A version as the registry uses it (from the database or from a seed file). */
export interface StoredPromptVersion {
    /** ai_prompt_versions.id (null: a seed file read without the database) */
    id: number | null;
    /** 1, 2, 3... (0: a seed file read without the database) */
    version: number;
    template: string;
    variables: TemplateVariable[];
    model: string | null;
    temperature: number | null;
    outputSchema: JsonSchema | null;
    status: string;
    contentHash: string;
}

/** A row of ai_prompt_versions as the registry uses it. */
export function storedVersionOf(row: AiPromptVersion): StoredPromptVersion {
    return {
        id: row.id, version: Number(row.version), template: row.template,
        variables: parseJsonColumn<TemplateVariable[]>(row.variables) ?? [],
        model: row.model ?? null, temperature: row.temperature === null || row.temperature === undefined ? null : Number(row.temperature),
        outputSchema: parseJsonColumn<JsonSchema>(row.output_schema), status: row.status, contentHash: row.content_hash,
    };
}

/** Whether the row of a version still has the content its hash says (false: it was changed outside Tenshi). */
export function isIntact(version: StoredPromptVersion): boolean {
    return promptContentHash(version) === version.contentHash;
}

export class PromptRepository {

    constructor(private readonly manager: EntityManager) {}

    /** The prompt [key] (not deleted); with [lock], its row stays locked until the transaction ends. */
    findPrompt(key: string, lock: boolean = false): Promise<AiPrompt | null> {
        return this.manager.findOne(AiPrompt, { where: { key, is_deleted: false }, ...(lock ? { lock: { mode: "pessimistic_write" as const } } : {}) });
    }

    findVersionById(id: number | null): Promise<AiPromptVersion | null> {
        if (id === null || id === undefined) return Promise.resolve(null);
        return this.manager.findOne(AiPromptVersion, { where: { id, is_deleted: false } });
    }

    findVersion(promptId: number, version: number): Promise<AiPromptVersion | null> {
        return this.manager.findOne(AiPromptVersion, { where: { prompt_id: promptId, version, is_deleted: false } });
    }

    /** Every version of a prompt, the newest first. */
    versionsOf(promptId: number): Promise<AiPromptVersion[]> {
        return this.manager.find(AiPromptVersion, { where: { prompt_id: promptId, is_deleted: false }, order: { version: "DESC" } });
    }

    /** A page of the prompts, by key. */
    async page(page: number, size: number): Promise<{ rows: AiPrompt[]; total: number }> {
        const [rows, total] = await this.manager.findAndCount(AiPrompt, {
            where: { is_deleted: false }, order: { key: "ASC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /** The versions with these ids (the active and the experiment of a page of prompts). */
    async versionsByIds(ids: number[]): Promise<Map<number, AiPromptVersion>> {
        const wanted = [...new Set(ids.filter(id => id !== null && id !== undefined))];
        if (wanted.length === 0) return new Map();
        const rows = await this.manager.createQueryBuilder(AiPromptVersion, "v").where("v.id IN (:...ids)", { ids: wanted }).getMany();
        return new Map(rows.map(row => [row.id, row]));
    }

    insertPrompt(values: Partial<AiPrompt>): Promise<AiPrompt> {
        return this.manager.save(AiPrompt, Object.assign(new AiPrompt(), { experiment_percent: 0, is_deleted: false, ...values }));
    }

    async updatePrompt(id: number, changes: Partial<AiPrompt>): Promise<void> {
        await this.manager.update(AiPrompt, { id }, { ...changes, updated_date: new Date() });
    }

    /** A new version of [promptId] with the next number (the caller holds the lock of the prompt). */
    async insertVersion(promptId: number, values: Partial<AiPromptVersion>): Promise<AiPromptVersion> {
        const [row] = await this.manager.query("SELECT COALESCE(MAX(version), 0) AS last FROM ai_prompt_versions WHERE prompt_id = ?", [promptId]);
        return this.manager.save(AiPromptVersion, Object.assign(new AiPromptVersion(), {
            status: "draft", source: "admin", is_deleted: false, ...values, prompt_id: promptId, version: Number(row?.last ?? 0) + 1,
        }));
    }

    async updateVersion(id: number, changes: Partial<AiPromptVersion>): Promise<void> {
        await this.manager.update(AiPromptVersion, { id }, { ...changes, updated_date: new Date() });
    }
}

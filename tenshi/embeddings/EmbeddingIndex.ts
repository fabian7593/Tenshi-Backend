import { In, Not } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { EmbeddingModel } from "tenshi/entity/EmbeddingModel";
import { jobQueue, JobContext, JobQueue } from "tenshi/queue/JobQueue";
import { errorText, isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { EmbeddingsError, IEmbedder } from "tenshi/embeddings/EmbeddingTypes";
import { EmbeddingVectorRepository } from "tenshi/embeddings/EmbeddingVectorRepository";
import { EmbeddingSourceItem, embeddingSources } from "tenshi/embeddings/EmbeddingSources";

/*
    The models of the embeddings and their re-indexing.

    The active model is the one of EMBEDDINGS (provider + model = its key). When it is new, or it comes
    back after another one, syncActiveModel() gives it the state "indexing" and queues the job
    embeddings.reindex, which walks every source (EmbeddingSources.ts) and embeds what has no vector
    of that model yet. Meanwhile the searches already use only the active model (the items it did not
    reach yet are found by their keywords). At the end the vectors of the other models are deleted:
    they cannot be compared with the new ones, and they come from texts that are still there.

    The job is idempotent and keeps a cursor (source + last id): after a crash, or a retry of the queue,
    it goes on where it stopped and never embeds an item twice.
*/

export const EMBEDDINGS_REINDEX_JOB = "embeddings.reindex";

/** Items read per page of a source while re-indexing. */
const PAGE_SIZE = 200;

/** Old vectors deleted per statement at the end of a re-indexing. */
const CLEANUP_BATCH = 1000;

export interface ReindexPayload {
    modelId: number;
    generation: number;
}

/** What GET /embeddings/status answers. */
export interface EmbeddingsStatus {
    provider: string;
    model: string;
    sendsTextOutside: boolean;
    /** The row of the active model (null until the first sync) */
    active: EmbeddingModel | null;
    /** 0 to 100 */
    percent: number;
    /** Vectors of the active model (in the organization of the request) */
    vectors: number;
    models: EmbeddingModel[];
}

/** The progress of a row, 0 to 100 (an active model with nothing to embed is 100). */
export function progressOf(row: EmbeddingModel | null): number {
    if (row === null) return 0;
    if (row.status === "active") return 100;
    return row.total === 0 ? 0 : Math.min(100, Math.floor((row.done * 100) / row.total));
}

/** Runs [work] in the organization of an item (an item of no organization: outside every organization). */
function inOrganizationOf<T>(tenantId: string | null, work: () => Promise<T>): Promise<T> {
    return tenantId === null ? withoutTenant("embeddings: an item without an organization", work) : runWithTenant(tenantId, work);
}

export class EmbeddingIndex {
    constructor(private readonly models: GenericRepository = new GenericRepository(EmbeddingModel),
                private readonly vectors: EmbeddingVectorRepository = new EmbeddingVectorRepository(),
                private readonly queue: Pick<JobQueue, "enqueue"> = jobQueue) {}

    /**
     * The row of the active model. A new model (or one that comes back) gets the state "indexing" and a
     * job; the others become "superseded". Safe to call from every process at the same time.
     */
    async syncActiveModel(): Promise<EmbeddingModel | null> {
        if (!isEmbeddingsActive()) return null;
        const embedder = activeEmbedder();
        let row = await this.find(embedder.modelKey);
        if (row === null) {
            row = await this.create(embedder);
        } else if (row.status === "superseded") {
            row = await this.restart(row, ["superseded"]);
        } else {
            return row;
        }
        await this.supersedeOthers(row.model);
        await this.enqueue(row);
        return row;
    }

    /** POST /embeddings/reindex: a new re-indexing of the active model. null when one is already running. */
    async startReindex(): Promise<EmbeddingModel | null> {
        const row = await this.syncActiveModel();
        if (row === null) throw new EmbeddingsError("DISABLED", "The module embeddings is off");
        if (row.status === "indexing") return null;
        const restarted = await this.restart(row, ["active", "failed"]);
        await this.enqueue(restarted);
        return restarted;
    }

    /** The state of the embeddings for GET /embeddings/status. */
    async status(): Promise<EmbeddingsStatus> {
        const embedder = activeEmbedder();
        await this.models.ready();
        const active = await this.find(embedder.modelKey);
        const models = await this.models.getRepository().find({ order: { id: "DESC" }, take: 20 });
        return {
            provider: embedder.provider, model: embedder.modelKey, sendsTextOutside: embedder.sendsTextOutside,
            active, percent: progressOf(active), models,
            // 3.2.3: the index is of the whole platform, also for who has a company open
            vectors: await withoutTenant("embeddings: count the vectors of every organization", () => this.vectors.countOf(embedder.modelKey)),
        };
    }

    /** The job embeddings.reindex (see the top). A failure is retried by the queue from the cursor. */
    async runReindex(payload: ReindexPayload, context: Pick<JobContext, "isLastAttempt"> | null = null): Promise<void> {
        await this.models.ready();
        const row = await this.models.getRepository().findOne({ where: { id: payload.modelId } }) as EmbeddingModel | null;
        if (row === null || row.generation !== payload.generation || row.status !== "indexing") return;
        const embedder = activeEmbedder();
        // The configuration changed since the job was queued: the next sync handles the new model
        if (embedder.modelKey !== row.model) return;

        try {
            if (row.done === 0 && row.cursor_source === null) {
                let total = 0;
                for (const source of embeddingSources()) {
                    total += await withoutTenant("embeddings: count the items of every organization", () => source.count());
                }
                row.total = total;
                await this.patch(row, { total });
            }
            for (const source of embeddingSources()) {
                if (row.cursor_source !== null && source.name < row.cursor_source) continue;
                let afterId = source.name === row.cursor_source ? row.cursor_id : 0;
                for (;;) {
                    if (!(await this.isCurrent(row))) return;
                    const items = await withoutTenant("embeddings: re-index the items of every organization", () => source.page(afterId, PAGE_SIZE));
                    if (items.length === 0) break;
                    await this.embedMissing(source.name, embedder, items, row);
                    afterId = items[items.length - 1].id;
                    row.done += items.length;
                    await this.patch(row, { done: row.done, cursor_source: source.name, cursor_id: afterId, dimensions: row.dimensions });
                    row.cursor_source = source.name;
                    row.cursor_id = afterId;
                }
            }
            if (!(await this.isCurrent(row))) return;
            // The vectors of the other models can never be compared with these: deleted
            while ((await withoutTenant("embeddings: delete the vectors of the old models", () => this.vectors.removeOtherModels(row.model, CLEANUP_BATCH))) > 0) {
                // until none is left
            }
            // Every item may have had its vector already (embedded when it was ingested): the dimensions come from them
            const dimensions = row.dimensions ?? await withoutTenant("embeddings: the dimensions of the model", () => this.vectors.dimensionsOf(row.model));
            await this.patch(row, { status: "active", dimensions, finished_date: new Date(), cursor_source: null, cursor_id: 0, error_message: null });
        } catch (error) {
            if (context?.isLastAttempt) {
                await this.patch(row, { status: "failed", finished_date: new Date(), error_message: errorText(error).slice(0, 300) });
            }
            throw error;
        }
    }

    /** Embeds the items of a page that have no vector of the model yet, each in its organization. */
    private async embedMissing(sourceName: string, embedder: IEmbedder, items: EmbeddingSourceItem[], row: EmbeddingModel): Promise<void> {
        const missing = new Set(await withoutTenant("embeddings: which items have no vector yet",
            () => this.vectors.missing(sourceName, embedder.modelKey, items.map(item => String(item.id)))));
        const groups = new Map<string, EmbeddingSourceItem[]>();
        for (const item of items.filter(candidate => missing.has(String(candidate.id)))) {
            // One group per organization and owner: its vectors go to its organization and its credits to its owner
            const key = JSON.stringify([item.tenantId, item.userId]);
            groups.set(key, [...(groups.get(key) ?? []), item]);
        }
        const batchSize = ConfigManager.getInstance().getConfig().EMBEDDINGS.BATCH_SIZE;
        for (const group of groups.values()) {
            await inOrganizationOf(group[0].tenantId, async () => {
                for (let start = 0; start < group.length; start += batchSize) {
                    const batch = group.slice(start, start + batchSize);
                    const vectors = await embedder.embed(batch.map(item => item.text), "document", { purpose: "embeddings:reindex", userId: group[0].userId });
                    await this.vectors.save(batch.map((item, index) => ({
                        source: sourceName, sourceId: String(item.id), scopeKey: item.scopeKey, model: embedder.modelKey, vector: vectors[index],
                    })));
                    row.dimensions = row.dimensions ?? vectors[0].length;
                }
            });
        }
    }

    /** Whether [row] is still the re-indexing to do (not superseded, not restarted). */
    private async isCurrent(row: EmbeddingModel): Promise<boolean> {
        const now = await this.models.getRepository().findOne({ where: { id: row.id } }) as EmbeddingModel | null;
        return now !== null && now.status === "indexing" && now.generation === row.generation;
    }

    private async find(model: string): Promise<EmbeddingModel | null> {
        await this.models.ready();
        return await this.models.getRepository().findOne({ where: { model } }) as EmbeddingModel | null;
    }

    /** The row of a new model (another process may create it at the same time: then that one is read). */
    private async create(embedder: IEmbedder): Promise<EmbeddingModel> {
        try {
            return await this.models.getRepository().save(Object.assign(new EmbeddingModel(), {
                model: embedder.modelKey, provider: embedder.provider, status: "indexing", generation: 1, started_date: new Date(),
            }));
        } catch (error) {
            if (!isDuplicateKeyError(error)) throw error;
            return (await this.find(embedder.modelKey))!;
        }
    }

    /** A new generation of [row] when it is in one of [from] (only one process wins; the others read it). */
    private async restart(row: EmbeddingModel, from: EmbeddingModel["status"][]): Promise<EmbeddingModel> {
        await this.models.getRepository().createQueryBuilder()
            .update(EmbeddingModel)
            .set({ status: "indexing", generation: () => "generation + 1", total: 0, done: 0, cursor_source: null, cursor_id: 0,
                   error_message: null, started_date: new Date(), finished_date: null })
            .where({ id: row.id, status: In(from) })
            .execute();
        return (await this.find(row.model))!;
    }

    private async supersedeOthers(model: string): Promise<void> {
        await this.models.getRepository().update({ model: Not(model), status: In(["indexing", "active"]) }, { status: "superseded" });
    }

    private async enqueue(row: EmbeddingModel): Promise<void> {
        await this.queue.enqueue(EMBEDDINGS_REINDEX_JOB, { modelId: row.id, generation: row.generation } as ReindexPayload,
                                 { idempotencyKey: `${EMBEDDINGS_REINDEX_JOB}:${row.id}:${row.generation}`, queue: "embeddings" });
    }

    private async patch(row: EmbeddingModel, fields: Partial<EmbeddingModel>): Promise<void> {
        await this.models.getRepository().update({ id: row.id }, fields);
    }
}

let applicationIndex: EmbeddingIndex | null = null;

/** The index of the application (one per process). */
export function embeddingIndex(): EmbeddingIndex {
    if (applicationIndex === null) applicationIndex = new EmbeddingIndex();
    return applicationIndex;
}

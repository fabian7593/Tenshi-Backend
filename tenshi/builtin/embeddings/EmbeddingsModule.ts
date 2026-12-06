import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { EmbeddingVector } from "@TenshiJS/entity/EmbeddingVector";
import { EmbeddingModel } from "@TenshiJS/entity/EmbeddingModel";
import { RagChunk } from "@TenshiJS/entity/RagChunk";
import { EMBEDDINGS_REINDEX_JOB, embeddingIndex, ReindexPayload } from "@TenshiJS/embeddings/EmbeddingIndex";
import EmbeddingsRoutes, { EMBEDDINGS_READ_PERMISSION, EMBEDDINGS_REINDEX_PERMISSION } from "@TenshiJS/builtin/embeddings/routers/EmbeddingsRoutes";

/** A change of these keys may change the active model (provider, model, AI profile) or turn the module on. */
const MODEL_KEYS = /^(EMBEDDINGS|AI|MODULES\.embeddings)(\.|$)/;

/**
 * Module embeddings: the vectors of the RAG and of the semantic matcher (tenshi/embeddings).
 *
 * EMBEDDINGS.PROVIDER "local" (default) runs an ONNX model inside Node: free and private, its files must
 * be in EMBEDDINGS.LOCAL.PATH (the start says how to get them). "ai" goes through the AI layer: it sends
 * the texts out and spends tokens and credits (the start warns). The searches use MariaDB 11.7+ vector
 * functions (module vector); a change of model is re-indexed by a job of the queue (module queue).
 * Off: the RAG searches by keywords only, and the vectors stay.
 */
export const embeddingsModule = defineModule({
    name: "embeddings",
    version: "2.0.0",
    description: "Vectors of the RAG and of the semantic matcher (a local ONNX model by default), re-indexed by the queue when the model changes",
    dependsOn: ["vector", "queue"],
    routes: () => [new EmbeddingsRoutes()],
    disabledMessage: ConstMessagesJson.EMBEDDINGS_DISABLED,
    entities: [EmbeddingVector, EmbeddingModel],
    // The vector of a chunk of the RAG is its chunk's (the vectors of another source need the owner of that source)
    tenantEntities: [
        { entity: EmbeddingVector, ownedBy: { parent: RagChunk, column: "source_id", onlyWhen: { column: "source", equals: "rag_chunk" } } },
    ],
    migrations: [coreModuleMigrationsDir("embeddings")],
    // Every process of a cluster takes the jobs of the re-indexing
    queueHandlers: (queue) => queue.register(EMBEDDINGS_REINDEX_JOB,
        (payload: ReindexPayload, context) => embeddingIndex().runReindex(payload, context), { queue: "embeddings" }),
    // A new model by a hot reload starts its re-indexing at once
    subscribers: (bus) => bus.on("config.changed", async (event) => {
        if (event.changed.some(key => MODEL_KEYS.test(key))) await embeddingIndex().syncActiveModel();
    }, { name: "embeddings:model-changed" }),
    jobs: [
        // A new model written before a restart (no process heard the change) starts its re-indexing within a minute
        { name: "tenshi:embeddings", cron: "* * * * *", handler: () => embeddingIndex().syncActiveModel() },
    ],
    permissions: [
        { key: EMBEDDINGS_READ_PERMISSION, description: "See the model of the embeddings and the progress of its re-indexing", scope: "platform" },
        { key: EMBEDDINGS_REINDEX_PERMISSION, description: "Start a re-indexing of the embeddings (audited)", scope: "platform" },
    ],
    auditedActions: ["embeddings.reindex_started"],
});

import { EmbeddingModel } from "@TenshiJS/entity/EmbeddingModel";
import { EmbeddingsStatus, progressOf } from "@TenshiJS/embeddings/EmbeddingIndex";

/*
    The answers of the routes of the module embeddings (snake_case, like every answer of Tenshi).
*/

/** A model of the embeddings with the progress of its re-indexing. */
export function embeddingModelToResponse(row: EmbeddingModel) {
    return {
        id: row.id,
        model: row.model,
        provider: row.provider,
        dimensions: row.dimensions,
        status: row.status,
        total: row.total,
        done: row.done,
        percent: progressOf(row),
        error_message: row.error_message,
        started_date: row.started_date,
        finished_date: row.finished_date,
    };
}

/** GET /embeddings/status: the active model, its re-indexing and whether the texts leave the server. */
export function embeddingsStatusToResponse(status: EmbeddingsStatus, warning: string | null) {
    return {
        provider: status.provider,
        model: status.model,
        sends_text_outside: status.sendsTextOutside,
        warning,
        reindex: status.active === null ? null : embeddingModelToResponse(status.active),
        percent: status.percent,
        vectors: status.vectors,
        models: status.models.map(embeddingModelToResponse),
    };
}

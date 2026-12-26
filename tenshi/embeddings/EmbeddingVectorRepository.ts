import { In, Not } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { EmbeddingVector } from "tenshi/entity/EmbeddingVector";
import { toVectorBuffer, toVectorText, vectorSql } from "tenshi/persistance/Vector/VectorSupport";

/*
    The vectors of the module embeddings (table embedding_vectors). Every query keeps to the organization
    of the request (multi-tenant: tenantWhere), and a search reads only one model and its dimensions:
    vectors of two models are never compared.

    The search is exact: MariaDB filters the rows of the source, the model, the scope and the
    organization (an index), and orders them by VEC_DISTANCE_COSINE. An HNSW index would apply those
    filters after it, so a search of one organization among many could get fewer neighbours than asked.
*/

/** The cosine distance of a vector of the table to the one of the search (0 = same direction, 2 = opposite). */
const DISTANCE_SQL = "VEC_DISTANCE_COSINE(vector.embedding, :queryVector)";

/** One vector to store. */
export interface VectorRow {
    source: string;
    sourceId: string;
    scopeKey: string;
    model: string;
    vector: number[];
}

/** A neighbour found by a search. */
export interface NearestVector {
    sourceId: string;
    /** 1 - cosine distance: 1 = same direction, 0 = unrelated */
    similarity: number;
}

export class EmbeddingVectorRepository extends GenericRepository {
    constructor() {
        super(EmbeddingVector);
    }

    /** Stores [rows] (a vector of the same source, id and model is replaced). In the organization of the request. */
    async save(rows: VectorRow[]): Promise<number> {
        if (rows.length === 0) return 0;
        await this.ready();
        const tenant = this.tenantWhere();
        const entities = rows.map(row => ({
            tenant_id: tenant?.tenant_id ?? null,
            source: row.source,
            source_id: row.sourceId,
            scope_key: row.scopeKey,
            model: row.model,
            dimensions: row.vector.length,
            embedding: toVectorBuffer(row.vector),
        }));
        await this.getRepository().upsert(entities, { conflictPaths: ["source", "source_id", "model"], skipUpdateIfNoValuesChanged: false });
        return entities.length;
    }

    /** The [limit] vectors of [model] nearest to [vector] in one source and scope. */
    async nearest(source: string, scopeKey: string, model: string, vector: number[], limit: number): Promise<NearestVector[]> {
        await this.ready();
        // PostgreSQL keeps these vectors in a column of pgvector, that takes the text of the vector
        const postgres = this.engine() === "postgres";
        const distance = postgres ? vectorSql("postgres").distance("vector.embedding", ":queryVector", "cosine") : DISTANCE_SQL;
        const rows = await this.getRepository().createQueryBuilder("vector")
            .select("vector.source_id", "source_id")
            .addSelect(distance, "distance")
            .where({ source, model, dimensions: vector.length, scope_key: scopeKey, ...this.tenantWhere() })
            .orderBy(distance, "ASC")
            .limit(limit)
            .setParameter("queryVector", postgres ? toVectorText(vector) : toVectorBuffer(vector))
            .getRawMany();
        return rows
            .filter(row => row.distance !== null)
            .map(row => ({ sourceId: String(row.source_id), similarity: 1 - Number(row.distance) }));
    }

    /** The ids of [sourceIds] that have no vector of [model] yet. */
    async missing(source: string, model: string, sourceIds: string[]): Promise<string[]> {
        if (sourceIds.length === 0) return [];
        await this.ready();
        const found = await this.getRepository().find({
            select: { source_id: true },
            where: { source, model, source_id: In(sourceIds), ...this.tenantWhere() },
        });
        const present = new Set(found.map(row => row.source_id));
        return sourceIds.filter(id => !present.has(id));
    }

    /** Deletes every vector (of any model) of [sourceIds]: the items were deleted or changed. */
    async removeItems(source: string, sourceIds: string[]): Promise<void> {
        if (sourceIds.length === 0) return;
        await this.ready();
        await this.getRepository().delete({ source, source_id: In(sourceIds), ...this.tenantWhere() });
    }

    /**
     * Deletes up to [limit] vectors of the models that are not [model] (the old ones, after a
     * re-indexing), in every organization. Answers how many it found: 0 = none is left.
     */
    async removeOtherModels(model: string, limit: number): Promise<number> {
        await this.ready();
        const ids = await this.getRepository().find({ select: { id: true }, where: { model: Not(model) }, take: limit });
        if (ids.length > 0) {
            await this.getRepository().delete({ id: In(ids.map(row => row.id)) });
        }
        return ids.length;
    }

    /** The dimensions of the vectors of [model] (null when it has none yet). Every organization. */
    async dimensionsOf(model: string): Promise<number | null> {
        await this.ready();
        const row = await this.getRepository().findOne({ select: { dimensions: true }, where: { model } });
        return row === null ? null : Number(row.dimensions);
    }

    /** How many vectors [model] has (in the organization of the request). */
    async countOf(model: string): Promise<number> {
        await this.ready();
        return this.getRepository().count({ where: { model, ...this.tenantWhere() } });
    }
}

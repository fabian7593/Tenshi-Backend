import { In, MoreThan } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { RagDocument, RagDocumentStatus } from "tenshi/entity/RagDocument";
import { RagChunk } from "tenshi/entity/RagChunk";
import { RagDocumentVersion } from "tenshi/entity/RagDocumentVersion";
import { RagHit } from "tenshi/ai/rag/RagTypes";
import { fulltextQuery } from "tenshi/ai/rag/Retrieval";
import { fullTextOf } from "tenshi/persistance/Dialect/SqlSchema";
import type { EmbeddingSource, EmbeddingSourceItem } from "tenshi/embeddings/EmbeddingSources";

/*
    The tables of the RAG (module rag): rag_documents, rag_document_versions and rag_chunks. Every query keeps
    to the organization of the request (multi-tenant: tenantWhere); a search also keeps to one scope (space and
    collection, the scope_key of the chunks) and skips the deleted documents. [sharedOnly] keeps to the documents
    an agency shares with its client workspaces (3.1.8: read inside the organization of the agency).

    The keyword search is the FULLTEXT index of rag_chunks.content (MATCH ... AGAINST in boolean mode, without operators):
    it ranks by relevance, it works in any MariaDB/MySQL and needs no vectors. A long word of the question is also the
    beginning of another (fulltextQuery): "pedido" finds "pedidos", that the index alone does not. PostgreSQL has its own index of
    words (tsvector) and SQL Server, without one that is always there, counts how many of the terms each chunk of the scope has.
*/

/** The FULLTEXT relevance of a chunk for the terms of the search. */
const RELEVANCE_SQL = "MATCH(chunk.content) AGAINST (:terms IN BOOLEAN MODE)";
const MATCHES_SQL = "MATCH(chunk.content) AGAINST (:terms IN BOOLEAN MODE) > 0";

/** The search of [terms] in the engine: how relevant a chunk is, when it is found, and the values of both. */
export function wordSearch(engine: string, terms: string[]): { relevance: string; matches: string; values: Record<string, string> } {
    const query = fulltextQuery(terms);
    if (engine === "postgres") {
        const words = fullTextOf(["chunk.content"]);
        const asked = "to_tsquery('simple', :terms)";
        // "pedido* 24" is pedido:* | 24
        return { relevance: `ts_rank(${words}, ${asked})`, matches: `${words} @@ ${asked}`, values: { terms: query.replace(/\*/g, ":*").split(" ").join(" | ") } };
    }
    if (engine === "mssql") {
        const words = query.split(" ");
        const values = Object.fromEntries(words.map((word, index) => [`term${index}`, `%${word.replace(/\*$/, "")}%`]));
        const found = words.map((_, index) => `CASE WHEN chunk.content LIKE :term${index} THEN 1 ELSE 0 END`).join(" + ");
        return { relevance: `(${found})`, matches: `(${found}) > 0`, values };
    }
    return { relevance: RELEVANCE_SQL, matches: MATCHES_SQL, values: { terms: query } };
}
/** The document of a chunk, when it is not deleted. */
const LIVE_DOCUMENT_SQL = "document.id = chunk.document_id AND document.is_deleted = 0";
/** ... and shared by an agency with its client workspaces. */
const SHARED_DOCUMENT_SQL = `${LIVE_DOCUMENT_SQL} AND document.shared_with_clients = 1`;

/** Rows per INSERT when storing the chunks of a document. */
const INSERT_BATCH = 100;

/** The name of the chunks in the module embeddings (embedding_vectors.source). */
export const RAG_CHUNK_SOURCE = "rag_chunk";

/** A row of a search (chunk and document), as a hit. */
function hitOf(row: any, score: number, matchedBy: RagHit["matchedBy"]): RagHit {
    return {
        chunkId: Number(row.chunk_id), documentId: Number(row.document_id), source: String(row.source), title: row.title ?? null,
        chunkIndex: Number(row.chunk_index), content: String(row.content), score, matchedBy,
    };
}

export class RagDocumentRepository extends GenericRepository {
    constructor() {
        super(RagDocument);
    }

    /** The document of [documentKey] (deleted or not), locked until the transaction in course ends. */
    async lockByKey(documentKey: string): Promise<RagDocument | null> {
        await this.ready();
        return await this.getRepository().findOne({
            where: { document_key: documentKey, ...this.tenantWhere() },
            lock: { mode: "pessimistic_write" },
        }) as RagDocument | null;
    }

    /**
     * A document the request may see: not deleted, of its organization, and of [space] unless it is null (every
     * space of the organization); with [sharedOnly], only when its agency shares it.
     */
    async findVisible(id: number, space: string | null, sharedOnly: boolean = false): Promise<RagDocument | null> {
        await this.ready();
        const where: Record<string, unknown> = { id, is_deleted: false, ...this.tenantWhere() };
        if (space !== null) where.space = space;
        if (sharedOnly) where.shared_with_clients = true;
        return await this.getRepository().findOne({ where: where as any }) as RagDocument | null;
    }

    /** A page of documents, the newest first (see findVisible for [space] and [sharedOnly]). */
    async list(space: string | null, filters: { collection: string | null; status: RagDocumentStatus | null },
               page: number, size: number, sharedOnly: boolean = false): Promise<{ rows: RagDocument[]; total: number }> {
        await this.ready();
        const where: Record<string, unknown> = { is_deleted: false, ...this.tenantWhere() };
        if (space !== null) where.space = space;
        if (sharedOnly) where.shared_with_clients = true;
        if (filters.collection !== null) where.collection = filters.collection;
        if (filters.status !== null) where.status = filters.status;
        const [rows, total] = await this.getRepository().findAndCount({ where: where as any, order: { id: "DESC" }, skip: (page - 1) * size, take: size });
        return { rows: rows as RagDocument[], total };
    }

    /** The document of a job (locked when [lock]): of the organization the job runs in. */
    async findForJob(id: number, lock: boolean = false): Promise<RagDocument | null> {
        await this.ready();
        return await this.getRepository().findOne({
            where: { id, ...this.tenantWhere() },
            ...(lock ? { lock: { mode: "pessimistic_write" as const } } : {}),
        }) as RagDocument | null;
    }

    async patch(id: number, fields: Partial<RagDocument>): Promise<void> {
        await this.ready();
        await this.getRepository().update({ id, ...this.tenantWhere() }, fields);
    }

    /** 3.1.9: the ids of every document of [space] (deleted or not) of the organization of the request. */
    async idsInSpace(space: string): Promise<number[]> {
        await this.ready();
        const rows = await this.getRepository().find({ select: { id: true } as any, where: { space, ...this.tenantWhere() } as any });
        return rows.map((row: any) => Number(row.id));
    }

    /** 3.1.9: how many documents [space] keeps (not deleted). */
    async countInSpace(space: string): Promise<number> {
        await this.ready();
        return await this.getRepository().count({ where: { space, is_deleted: false, ...this.tenantWhere() } as any });
    }

    /** 3.1.9: deletes the documents [ids] for good (their chunks, vectors and versions go first). */
    async removeIds(ids: number[]): Promise<void> {
        if (ids.length === 0) return;
        await this.ready();
        await this.getRepository().delete({ id: In(ids), ...this.tenantWhere() } as any);
    }

    /** 3.1.17: the names of [userIds] (first and last name; none when both are empty), to say who added a source. */
    async namesOf(userIds: Array<string | null>): Promise<Map<string, string>> {
        const ids = [...new Set(userIds.filter((id): id is string => id !== null && id !== ""))];
        if (ids.length === 0) return new Map();
        await this.ready();
        const rows: Array<{ id: string; first_name: string | null; last_name: string | null }> = await this.getRepository().manager.query(
            "SELECT id, first_name, last_name FROM users WHERE id IN (?)", [ids]);
        return new Map(rows.map(row => [String(row.id), `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim()]).filter(([, name]) => name !== "") as Array<[string, string]>);
    }

    /** Saves a new or changed document (the organization of the request is written in a new one). */
    async store(document: RagDocument): Promise<RagDocument> {
        await this.ready();
        if (document.id === undefined) document.tenant_id = this.tenantWhere()?.tenant_id ?? null;
        return await this.getRepository().save(document) as RagDocument;
    }
}

/** The versions of the sources (3.1.8): who added each one and when, never its text. */
export class RagDocumentVersionRepository extends GenericRepository {
    constructor() {
        super(RagDocumentVersion);
    }

    /** Keeps a new version (in the organization of the request). */
    async add(version: Pick<RagDocumentVersion, "document_id" | "revision" | "title" | "content_hash" | "char_count" | "uploaded_by">): Promise<void> {
        await this.ready();
        await this.getRepository().save(Object.assign(new RagDocumentVersion(), { ...version, tenant_id: this.tenantWhere()?.tenant_id ?? null }));
    }

    /** 3.1.9: deletes every version of the documents [documentIds]. */
    async removeOf(documentIds: number[]): Promise<void> {
        if (documentIds.length === 0) return;
        await this.ready();
        await this.getRepository().delete({ document_id: In(documentIds), ...this.tenantWhere() } as any);
    }

    /** The versions of a document, the newest first. */
    async of(documentId: number): Promise<RagDocumentVersion[]> {
        await this.ready();
        return await this.getRepository().find({ where: { document_id: documentId, ...this.tenantWhere() }, order: { revision: "DESC" } }) as RagDocumentVersion[];
    }
}

export class RagChunkRepository extends GenericRepository {
    constructor() {
        super(RagChunk);
    }

    /** The ids of the chunks of a document. */
    async idsOf(documentId: number): Promise<number[]> {
        await this.ready();
        const rows = await this.getRepository().find({ select: { id: true }, where: { document_id: documentId, ...this.tenantWhere() } });
        return rows.map(row => Number(row.id));
    }

    async removeOf(documentId: number): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ document_id: documentId, ...this.tenantWhere() });
    }

    /** Stores the chunks (in the organization of the request); answers them with their ids. */
    async insertMany(chunks: Array<Pick<RagChunk, "document_id" | "scope_key" | "chunk_index" | "content">>): Promise<RagChunk[]> {
        await this.ready();
        const tenantId = this.tenantWhere()?.tenant_id ?? null;
        const saved: RagChunk[] = [];
        for (let start = 0; start < chunks.length; start += INSERT_BATCH) {
            const rows = chunks.slice(start, start + INSERT_BATCH).map(chunk => Object.assign(new RagChunk(), { ...chunk, tenant_id: tenantId }));
            saved.push(...await this.getRepository().save(rows) as RagChunk[]);
        }
        return saved;
    }

    /** The [limit] chunks of a scope with more of [terms], by FULLTEXT relevance (the keyword half of the search). */
    async keyword(scopeKey: string, terms: string[], limit: number, sharedOnly: boolean = false): Promise<RagHit[]> {
        if (terms.length === 0) return [];
        await this.ready();
        const search = wordSearch(this.engine(), terms);
        const rows = await this.searchQuery(scopeKey, sharedOnly)
            .addSelect(search.relevance, "relevance")
            .andWhere(search.matches)
            .orderBy(search.relevance, "DESC")
            .addOrderBy("chunk.id", "ASC")
            .limit(limit)
            .setParameters(search.values)
            .getRawMany();
        return rows.map(row => hitOf(row, Number(row.relevance), ["keywords"]));
    }

    /** The chunks of [ids] that are in the scope (the vector half of the search), in the order of [ids]. */
    async inScope(scopeKey: string, ids: number[], sharedOnly: boolean = false): Promise<Map<number, RagHit>> {
        if (ids.length === 0) return new Map();
        await this.ready();
        const rows = await this.searchQuery(scopeKey, sharedOnly).andWhere({ id: In(ids) }).getRawMany();
        return new Map(rows.map(row => [Number(row.chunk_id), hitOf(row, 0, ["vectors"])]));
    }

    /** The chunks and their document, of one scope of the organization of the request. */
    private searchQuery(scopeKey: string, sharedOnly: boolean) {
        return this.getRepository().createQueryBuilder("chunk")
            .innerJoin(RagDocument, "document", sharedOnly ? SHARED_DOCUMENT_SQL : LIVE_DOCUMENT_SQL)
            .select("chunk.id", "chunk_id")
            .addSelect("chunk.document_id", "document_id")
            .addSelect("chunk.chunk_index", "chunk_index")
            .addSelect("chunk.content", "content")
            .addSelect("document.source", "source")
            .addSelect("document.title", "title")
            .where({ scope_key: scopeKey, ...this.tenantWhere() });
    }

    /** How many chunks there are (every organization: the job of the embeddings runs it inside withoutTenant). */
    async countAll(): Promise<number> {
        await this.ready();
        return this.getRepository().count();
    }

    /** A page of chunks after [afterId], with the owner of their document (for the re-indexing of the embeddings). */
    async pageAfter(afterId: number, limit: number): Promise<EmbeddingSourceItem[]> {
        await this.ready();
        const rows = await this.getRepository().createQueryBuilder("chunk")
            .innerJoin(RagDocument, "document", "document.id = chunk.document_id")
            .select("chunk.id", "id")
            .addSelect("chunk.content", "text")
            .addSelect("chunk.scope_key", "scope_key")
            .addSelect("chunk.tenant_id", "tenant_id")
            .addSelect("document.user_id", "user_id")
            .where({ id: MoreThan(afterId) })
            .orderBy("chunk.id", "ASC")
            .limit(limit)
            .getRawMany();
        return rows.map(row => ({
            id: Number(row.id), text: String(row.text), scopeKey: String(row.scope_key),
            tenantId: row.tenant_id, userId: row.user_id,
        }));
    }
}

/** The chunks of the RAG as a source of the module embeddings (registered by the module rag). */
export function ragChunkSource(chunks: RagChunkRepository = new RagChunkRepository()): EmbeddingSource {
    return {
        name: RAG_CHUNK_SOURCE,
        count: () => chunks.countAll(),
        page: (afterId, limit) => chunks.pageAfter(afterId, limit),
    };
}

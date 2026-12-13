import { documentKeyOf, documentSpaceOf, isConversationSpace } from "tenshi/ai/rag/RagSpace";

/*
    3.1.8: every document of the RAG keeps its space (RagSpace.ts), and its chunks (and their vectors) are searched
    with the scope "<space>/<collection>". This gives every document the space of a mode and puts its key and the
    scope of its chunks and vectors right: the migration of 3.1.8, and a move of the platform between single and
    multi-tenant mode (tenancy:to-multi / to-single). Raw SQL on the names of the tables (no entities), so the
    migrations can use it; what is right already is not touched.

    Two documents that end in the same space with the same source (two people of a company who had added the same
    file) keep their old key: both stay, nothing is lost, and the next ingest of that source updates the newer one.
*/

type RunSql = (sql: string, params?: unknown[]) => Promise<any>;

/** The name of the chunks in the module embeddings (the same as RAG_CHUNK_SOURCE). */
const CHUNK_SOURCE = "rag_chunk";

/** Documents read per page. */
const PAGE = 500;

export interface RagRealignment {
    documents: number;
    chunks: number;
    vectors: number;
}

async function tableExists(run: RunSql, table: string): Promise<boolean> {
    const [row] = await run("SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [table]);
    return Number(row?.total ?? 0) > 0;
}

/**
 * Gives every document the space of the mode ([multi]) and puts its key and the scopes of its chunks and vectors right.
 * [documentIds] keeps to those documents (a repair of a few, or a test that must not touch other rows).
 */
export async function realignRagSpacesWith(run: RunSql, multi: boolean, documentIds: number[] | null = null): Promise<RagRealignment> {
    if (!(await tableExists(run, "rag_documents"))) return { documents: 0, chunks: 0, vectors: 0 };
    if (documentIds !== null && documentIds.length === 0) return { documents: 0, chunks: 0, vectors: 0 };
    const only = documentIds === null ? "" : " AND d.id IN (?)";
    const onlyParams = documentIds === null ? [] : [documentIds];
    const taken = new Set<string>((await run("SELECT document_key FROM rag_documents")).map((row: any) => String(row.document_key)));
    let documents = 0;
    for (let afterId = 0; ;) {
        const rows: any[] = await run(
            `SELECT d.id, d.tenant_id, d.user_id, d.space, d.collection, d.source, d.document_key FROM rag_documents d WHERE d.id > ?${only} ORDER BY d.id LIMIT ?`,
            [afterId, ...onlyParams, PAGE]);
        if (rows.length === 0) break;
        for (const row of rows) {
            afterId = Number(row.id);
            // 3.1.9: an attachment stays in its conversation (only its key follows the organization)
            const space = isConversationSpace(String(row.space)) ? String(row.space)
                : documentSpaceOf({ tenant_id: row.tenant_id ?? null, user_id: row.user_id ?? null }, multi);
            const key = documentKeyOf(row.tenant_id ?? null, space, String(row.collection), String(row.source));
            // Another document has that key: keep the old one (see the top)
            const newKey = key === row.document_key || taken.has(key) ? String(row.document_key) : key;
            if (space === row.space && newKey === row.document_key) continue;
            await run("UPDATE rag_documents SET space = ?, document_key = ? WHERE id = ?", [space, newKey, row.id]);
            taken.add(newKey);
            documents++;
        }
    }
    const scope = "CONCAT(d.space, '/', d.collection)";
    const chunks = await run(
        `UPDATE rag_chunks c INNER JOIN rag_documents d ON d.id = c.document_id SET c.scope_key = ${scope}, c.tenant_id = d.tenant_id ` +
        `WHERE (c.scope_key <> ${scope} OR NOT (c.tenant_id <=> d.tenant_id))${only}`, onlyParams);
    // The vectors exist only with the migrations of the module embeddings
    let vectors = 0;
    if (await tableExists(run, "embedding_vectors")) {
        const updated = await run(
            "UPDATE embedding_vectors v INNER JOIN rag_chunks c ON v.source = ? AND v.source_id = CAST(c.id AS CHAR) " +
            "SET v.scope_key = c.scope_key, v.tenant_id = c.tenant_id WHERE (v.scope_key <> c.scope_key OR NOT (v.tenant_id <=> c.tenant_id))" +
            (documentIds === null ? "" : " AND c.document_id IN (?)"),
            [CHUNK_SOURCE, ...onlyParams]);
        vectors = Number(updated?.affectedRows ?? 0);
    }
    return { documents, chunks: Number(chunks?.affectedRows ?? 0), vectors };
}

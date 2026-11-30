import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { RAG_CHUNK_SOURCE } from "@TenshiJS/ai/rag/RagRepository";

/*
    What the RAG keeps about a user: the documents they ingested (rag_documents, with their text), their
    chunks (rag_chunks) and, with the module embeddings, the vectors of those chunks.

     - export: the documents with their text (not the chunks: they are pieces of the same text);
     - erase: documents, chunks and vectors are deleted.
*/
export const ragPrivacyHandler: PrivacyHandler = {
    name: "rag",

    async export({ userId, manager }) {
        const documents = await manager.query(
            "SELECT id, collection, source, title, status, char_count, content, created_date, updated_date " +
            "FROM rag_documents WHERE user_id = ? AND is_deleted = 0 ORDER BY id", [userId]);
        return { documents };
    },

    async erase({ userId, manager }) {
        if (isModuleLoaded("embeddings")) {
            // The table exists only with the migrations of the module embeddings
            await manager.query(
                "DELETE FROM embedding_vectors WHERE source = ? AND source_id IN " +
                "(SELECT CAST(chunk.id AS CHAR) FROM rag_chunks chunk JOIN rag_documents document ON document.id = chunk.document_id WHERE document.user_id = ?)",
                [RAG_CHUNK_SOURCE, userId]);
        }
        await manager.query("DELETE FROM rag_chunks WHERE document_id IN (SELECT id FROM rag_documents WHERE user_id = ?)", [userId]);
        await manager.query("DELETE FROM rag_documents WHERE user_id = ?", [userId]);
    },
};

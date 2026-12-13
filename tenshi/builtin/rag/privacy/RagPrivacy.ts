import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { RAG_CHUNK_SOURCE } from "@TenshiJS/ai/rag/RagRepository";

/*
    What the RAG keeps about a user (3.1.8: the sources belong to a space, RagSpace.ts):
      - the sources of their own space (single mode: rag_documents.space is their id), with their text,
        chunks (rag_chunks), versions and, with the module embeddings, the vectors of those chunks;
      - in a company, who added each version of its sources (rag_documents.user_id, rag_document_versions.uploaded_by).
        Those sources are the company's: they stay;
      - 3.1.9: the attachments of their conversations (space "conv:<id>", added by them), in any mode.

     - export: the sources of their space and the attachments of their conversations, with their text (not the chunks:
       pieces of the same text), and the versions they added to the sources of a company (which, when, how long; not the
       text, which is the company's);
     - erase: the sources of their space and their attachments go (documents, versions, chunks and vectors); in the
       sources of a company, who added them is forgotten (NULL).
*/
export const ragPrivacyHandler: PrivacyHandler = {
    name: "rag",

    async export({ userId, manager }) {
        const documents = await manager.query(
            "SELECT id, collection, source, title, status, revision, char_count, content, created_date, updated_date, " +
            "CASE WHEN space LIKE 'conv:%' THEN SUBSTRING(space, 6) ELSE NULL END AS conversation_id " +
            "FROM rag_documents WHERE (space = ? OR (space LIKE 'conv:%' AND user_id = ?)) AND is_deleted = 0 ORDER BY id", [userId, userId]);
        const companyVersions = await manager.query(
            "SELECT version.document_id, document.source, version.revision, version.title, version.char_count, version.created_date " +
            "FROM rag_document_versions version JOIN rag_documents document ON document.id = version.document_id " +
            "WHERE version.uploaded_by = ? AND document.space <> ? AND document.space NOT LIKE 'conv:%' ORDER BY version.id", [userId, userId]);
        return { documents, company_versions: companyVersions };
    },

    async erase({ userId, manager }) {
        if (isModuleLoaded("embeddings")) {
            // The table exists only with the migrations of the module embeddings
            await manager.query(
                "DELETE FROM embedding_vectors WHERE source = ? AND source_id IN " +
                "(SELECT CAST(chunk.id AS CHAR) FROM rag_chunks chunk JOIN rag_documents document ON document.id = chunk.document_id " +
                "WHERE document.space = ? OR (document.space LIKE 'conv:%' AND document.user_id = ?))",
                [RAG_CHUNK_SOURCE, userId, userId]);
        }
        // Their space and (3.1.9) the attachments of their conversations
        await manager.query("DELETE FROM rag_chunks WHERE document_id IN " +
            "(SELECT id FROM rag_documents WHERE space = ? OR (space LIKE 'conv:%' AND user_id = ?))", [userId, userId]);
        await manager.query("DELETE FROM rag_document_versions WHERE document_id IN " +
            "(SELECT id FROM rag_documents WHERE space = ? OR (space LIKE 'conv:%' AND user_id = ?))", [userId, userId]);
        await manager.query("DELETE FROM rag_documents WHERE space = ? OR (space LIKE 'conv:%' AND user_id = ?)", [userId, userId]);
        // The sources of a company stay: only who added them is forgotten
        await manager.query("UPDATE rag_documents SET user_id = NULL WHERE user_id = ?", [userId]);
        await manager.query("UPDATE rag_document_versions SET uploaded_by = NULL WHERE uploaded_by = ?", [userId]);
    },
};

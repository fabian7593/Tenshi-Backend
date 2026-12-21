import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { RagDocument } from "@TenshiJS/entity/RagDocument";
import { RagChunk } from "@TenshiJS/entity/RagChunk";
import { RagDocumentVersion } from "@TenshiJS/entity/RagDocumentVersion";
import { RAG_DOWNLOAD_PERMISSION, RAG_MANAGE_PERMISSION } from "@TenshiJS/builtin/rag/utils/RagPermissions";
import { RAG_DOCUMENTS_METRIC, RAG_STORAGE_MB_METRIC } from "@TenshiJS/ai/rag/RagLimits";
import { registerRagIngestJob } from "@TenshiJS/ai/rag/RagService";
import { ragChunkSource } from "@TenshiJS/ai/rag/RagRepository";
import { registerEmbeddingSource } from "@TenshiJS/embeddings/EmbeddingSources";
import RagRoutes from "@TenshiJS/builtin/rag/routers/RagRoutes";
import { ragPrivacyHandler } from "@TenshiJS/builtin/rag/privacy/RagPrivacy";

/**
 * Module rag (; made with npm run tenshi generate module RagDocument, then adapted): the
 * documents of every user, split in chunks by a job of the queue and found by keywords (FULLTEXT, any
 * MariaDB) or, with the module embeddings on, by keywords and vectors merged with RRF. The answers cite
 * the chunks they used (tenshi/ai/rag). Multi-tenant: documents and chunks belong to an organization.
 *
 * It needs only the queue: the documents and the searches work without the module ai; the answers
 * (POST /rag/ask) need it and answer 503 while it is off.
 */
export const ragModule = defineModule({
    name: "rag",
    version: "2.0.0",
    description: "Documents split in chunks by the queue, keyword or hybrid search, and answers with citations",
    dependsOn: ["queue"],
    routes: () => [new RagRoutes()],
    disabledMessage: ConstMessagesJson.RAG_DISABLED,
    entities: [RagDocument, RagDocumentVersion, RagChunk],
    // A document is its account's (3.1.8: in multi-tenant mode, the source of its organization); a chunk and a version follow their document
    tenantEntities: [
        { entity: RagDocument, ownedBy: { userColumn: "user_id" } },
        { entity: RagDocumentVersion, ownedBy: { parent: RagDocument, column: "document_id" } },
        { entity: RagChunk, ownedBy: { parent: RagDocument, column: "document_id" } },
    ],
    migrations: [coreModuleMigrationsDir("rag")],
    // The chunks are a source of the module embeddings: a new model embeds them again
    onLoad: () => registerEmbeddingSource(ragChunkSource()),
    // Every process of a cluster takes the jobs of the ingestion
    queueHandlers: (queue) => registerRagIngestJob(queue),
    privacy: [ragPrivacyHandler],
    planLimits: [{ metric: RAG_DOCUMENTS_METRIC, group: "ai" }, { metric: RAG_STORAGE_MB_METRIC, group: "ai" }],
    permissions: [
        { module: "RAG", actions: ["CREATE", "GET_ALL", "GET_BY_ID", "DELETE"], description: "Ingest documents, search them and ask questions", grantTo: ["admin", "client"] },
        {
            key: RAG_MANAGE_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Add, replace, delete and (an agency) share the sources of the company (multi-tenant)",
        },
        {
            key: RAG_DOWNLOAD_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Download the files of the sources of the company (multi-tenant); everybody who reads them sees their text",
        },
    ],
    auditedActions: ["rag_document.ingested", "rag_document.deleted", "rag_document.sharing_changed", "rag_document.downloaded"],
    // What the MCP server of Tenshi offers of this module (module mcp): the searches of my documents
    mcpTools: [
        {
            name: "rag_search", operation: "POST /rag/search", permission: "rag.get_all", readOnly: true,
            description: "Find the passages of my documents most related to a query (no model answers).",
        },
        {
            name: "rag_ask", operation: "POST /rag/ask", permission: "rag.create", readOnly: true,
            description: "Answer a question from my documents, with the citations of the passages used.",
            // 3.1.22: it calls a model: an agent searches (rag_search) and answers itself
            forAgents: false,
        },
        {
            name: "rag_documents", operation: "GET /rag/documents", permission: "rag.get_all", readOnly: true,
            description: "List the sources of my space (title, state, size), the newest first.",
        },
    ],
});

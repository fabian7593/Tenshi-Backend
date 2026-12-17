import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import RagController from "@TenshiJS/builtin/rag/controllers/RagController";
import { RAG_MANAGE_PERMISSION } from "@TenshiJS/builtin/rag/utils/RagPermissions";

/** Permission module of the routes of the RAG: rag.create, rag.get_all, rag.get_by_id, rag.delete (and rag.manage, 3.1.8). */
export const RAG_MODULE = "RAG";

/**
 * Retrieval-augmented generation (module rag,; made with the generator of automation/, then
 * adapted: the documents are indexed by a job of the queue, there is no edit nor bulk route). Every
 * route needs a JWT and the role module RAG, and shares the limit AI.RATE_LIMIT per user.
 *
 *   POST   /rag/documents       { source, text, collection?, title? } or { extraction_id, collection?, title? }   (rag.create)
 *   GET    /rag/documents       ?collection=&status=&page=&size=   the sources of my space (admin, single mode: all)  (rag.get_all)
 *   GET    /rag/documents/:id   its state: queued, indexing, indexed or failed                                    (rag.get_by_id)
 *   GET    /rag/documents/:id/versions   who added each version and when                                         (rag.get_by_id)
 *   GET    /rag/documents/:id/text   3.1.27: what the AI reads of it                                            (rag.get_by_id)
 *   GET    /rag/documents/:id/file   3.1.27: the file itself (multi-tenant: also rag.download)                  (rag.get_by_id)
 *   PATCH  /rag/documents/:id   { shared_with_clients }: an agency shares it with its client workspaces           (rag.manage)
 *   DELETE /rag/documents/:id   it leaves the searches                                                            (rag.delete)
 *   GET    /rag/shared          ?collection=&status=&page=&size=   what the agency shares with this workspace       (rag.get_all)
 *
 * 3.1.8: the space is the owner of the wallet (a person, or the active organization). Multi-tenant, adding, replacing
 * and deleting a source of the organization also needs rag.manage.
 *   POST   /rag/search          { query, collection?, k? }      the chunks found (keywords, or hybrid with embeddings)  (rag.get_all)
 *   POST   /rag/ask             { question, collection?, k? }   an answer with its citations (it calls a model)     (rag.create)
 */
class RagRoutes extends GenericRoutes {
    constructor() {
        super(new RagController(), "/rag");
    }

    /** The request handler of a route: role of the module RAG, and the required fields. */
    private handler(req: Request, res: Response, method: string, requiredFields: unknown[] | null = null, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(RAG_MODULE);
        if (permission !== null) builder.requirePermission(permission);
        if (requiredFields !== null) {
            builder.setRequiredFiles(requiredFields as string[]);
        }
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as RagController;
        // Read on every request: a change of AI.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("rag", () => config.AI.RATE_LIMIT);

        this.router.post(`${base}/documents`, limit, (req: Request, res: Response) =>
            controller().ingest(this.handler(req, res, "ingestRagDocument")));
        this.router.get(`${base}/documents`, limit, (req: Request, res: Response) =>
            controller().list(this.handler(req, res, "getRagDocuments")));
        this.router.get(`${base}/documents/:id`, limit, (req: Request, res: Response) =>
            controller().get(this.handler(req, res, "getRagDocument")));
        this.router.get(`${base}/documents/:id/versions`, limit, (req: Request, res: Response) =>
            controller().versions(this.handler(req, res, "getRagDocumentVersions")));
        this.router.get(`${base}/documents/:id/text`, limit, (req: Request, res: Response) =>
            controller().text(this.handler(req, res, "getRagDocumentText")));
        this.router.get(`${base}/documents/:id/file`, limit, (req: Request, res: Response) =>
            controller().download(this.handler(req, res, "downloadRagDocument")));
        this.router.patch(`${base}/documents/:id`, limit, (req: Request, res: Response) =>
            controller().share(this.handler(req, res, "shareRagDocument", null, RAG_MANAGE_PERMISSION)));
        this.router.get(`${base}/shared`, limit, (req: Request, res: Response) =>
            controller().listShared(this.handler(req, res, "getRagSharedDocuments")));
        this.router.get(`${base}/limits`, limit, (req: Request, res: Response) =>
            controller().limits(this.handler(req, res, "getRagLimits")));
        this.router.delete(`${base}/documents/:id`, limit, (req: Request, res: Response) =>
            controller().remove(this.handler(req, res, "deleteRagDocument")));
        this.router.post(`${base}/search`, limit, (req: Request, res: Response) =>
            controller().search(this.handler(req, res, "searchRag", [req.body?.query])));
        this.router.post(`${base}/ask`, limit, (req: Request, res: Response) =>
            controller().ask(this.handler(req, res, "askRag", [req.body?.question])));

        const collection = { type: "string", description: "A group of documents (letters, digits, . - _); default \"default\"" };
        const k = { type: "integer", minimum: 1, maximum: 20, description: "How many chunks (default AI.RAG.TOP_K)" };
        this.describe("post", `${base}/documents`, {
            summary: "Save a document of the RAG and queue its indexing",
            description: "Send source + text, or extraction_id (a finished text extraction of POST /extractions). The same text again does nothing; " +
                "a new text for the same source is indexed again. GET /rag/documents/{id} says when it is indexed.",
            body: { type: "object", properties: {
                source: { type: "string", description: "Where the text comes from (a file name, a URL): shown in the citations" },
                text: { type: "string" },
                extraction_id: { type: "integer" },
                collection, title: { type: "string" },
            } },
            example: { source: "refund-policy.md", text: "Refunds are accepted within 30 days of the purchase.", collection: "manuals" },
        });
        const listQuery = { collection: { type: "string" }, status: { type: "string", enum: ["queued", "indexing", "indexed", "failed"] } };
        this.describe("get", `${base}/documents`, {
            summary: "The sources of my space, the newest first",
            description: "The space is the owner of the wallet: my own sources (single mode), or the ones of the active company, which " +
                "every member reads. uploaded_by is who added the current version.",
            paged: true, query: listQuery,
        });
        this.describe("get", `${base}/documents/:id/versions`, {
            summary: "Who added each version of a source and when, the newest first",
            description: "Each new text for the same source is a new version; only the current one is searched and kept.",
        });
        this.describe("patch", `${base}/documents/:id`, {
            summary: "An agency shares a source, read only, with its client workspaces (or stops sharing it)",
            description: "Only an agency (TENANCY.SUB_ACCOUNTS) shares; anything else answers 409. The client workspaces it still owns " +
                "find the source in their searches and answers (from_agency), and can neither change nor delete it.",
            body: { type: "object", required: ["shared_with_clients"], properties: { shared_with_clients: { type: "boolean" } } },
            example: { shared_with_clients: true },
        });
        this.describe("get", `${base}/shared`, {
            summary: "The sources my agency shares with this client workspace (read only)",
            description: "Empty when the active company is not a client workspace an agency still owns.",
            paged: true, query: listQuery,
        });
        this.describe("get", `${base}/documents/:id/text`, {
            summary: "What the AI reads of a source, to read it on the screen",
            description: "3.1.27. kind: pdf, docx or text; text: at most 100,000 characters (cut true: the file has more); can_download: "
                + "whether this person may download the file. It uses no credits.",
        });
        this.describe("get", `${base}/documents/:id/file`, {
            summary: "The file of a source: the original PDF or Word file, or the text",
            description: "3.1.27. In a company it needs the permission rag.download (admin and owner by default; a role of the company may have "
                + "it), else 403; a source its agency shares is never downloaded. Every download is in the audit log.",
        });
        this.describe("get", `${base}/limits`, {
            summary: "Before an upload: my sources against my plan, the limits of one file, and what indexing a text costs",
            description: "3.1.9. documents (rag.documents) and storage_mb (rag.storage_mb, 1 MB = 1 048 576 characters) with what is used "
                + "now and the limit of the plan (null: no limit); max_file_mb (uploads.max_file_mb, null without the module uploads); "
                + "max_document_chars (AI.LIMITS.MAX_DOCUMENT_CHARS); index_credits: about how many credits indexing ?chars= characters "
                + "costs (0 with local embeddings; null without chars). Adding a source past a limit answers 402 with reason rag_limit.",
            query: { chars: { type: "integer", minimum: 0, description: "The characters of the text to upload, for index_credits" } },
        });
        this.describe("post", `${base}/search`, {
            summary: "The chunks of my documents most related to a query (no model answers)",
            description: "mode \"keywords\" (FULLTEXT) without the module embeddings; \"hybrid\" (vectors + keywords, Reciprocal Rank Fusion) with it.",
            body: { type: "object", required: ["query"], properties: { query: { type: "string" }, collection, k } },
            example: { query: "How many days do I have to ask for a refund?", collection: "manuals" },
        });
        this.describe("post", `${base}/ask`, {
            summary: "An answer from my documents, with its citations [n] checked by the code",
            description: "When nothing is found the model is not called. grounded is true only when the answer cites a source.",
            body: { type: "object", required: ["question"], properties: { question: { type: "string" }, collection, k } },
            example: { question: "How many days do I have to ask for a refund?", collection: "manuals" },
        });
    }
}

export default RagRoutes;
